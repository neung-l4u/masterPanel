<?php
/**
 * Data export gate: IT runs a SELECT, gets it on screen or as csv/xlsx/pdf, and every run is logged
 * to exportLogs (who, the SQL, how many rows) before any data leaves the server.
 *
 * Read-only is enforced three times, any one of which would be enough on its own:
 *   1. the DB user in config/export.php is checked for write grants on every run (refuse if it has any)
 *   2. the session is SET TRANSACTION READ ONLY
 *   3. the SQL must start with SELECT or WITH (mysqli::query runs one statement only, so no "; DROP")
 */

const EX_IT_TEAM = 5;
const EX_LIMITS = ['preview' => 100, 'csv' => 20000, 'xlsx' => 20000, 'pdf' => 500];
const EX_TIMEOUT_SEC = 10;
// ponytail: limit by cells, not rows; PhpSpreadsheet holds ~1KB per cell and the cPanel account has 1G total
const EX_XLSX_MAX_CELLS = 150000;

function ex_allowed(): bool
{
    return !empty($_SESSION['id']) && (int) ($_SESSION['teamID'] ?? 0) === EX_IT_TEAM;
}

/** Strip leading comments/whitespace/brackets; the first word must be SELECT or WITH. */
function ex_is_select(string $sql): bool
{
    $s = $sql;
    do {
        $prev = $s;
        $s = preg_replace('~^(\s+|\(|/\*.*?\*/|(--\s|#)[^\n]*(\n|$))~s', '', $s);
    } while ($s !== $prev);
    return (bool) preg_match('/^(SELECT|WITH)\b/i', $s);
}

/** True if any GRANT line gives more than read access (SELECT / SHOW VIEW / USAGE). */
function ex_grants_are_write(array $grantLines): bool
{
    foreach ($grantLines as $g) {
        if (!preg_match('/^GRANT\s+(.*?)\s+ON\s/i', $g, $m)) continue;
        $privs = preg_replace('/\([^)]*\)/', '', $m[1]);          // drop column lists: SELECT (`a`, `b`)
        foreach (preg_split('/\s*,\s*/', trim($privs)) as $p) {
            if (!in_array(strtoupper(trim($p)), ['SELECT', 'SHOW VIEW', 'USAGE'], true)) return true;
        }
    }
    return false;
}

/** Connection as the read-only exporter user. Throws if it is missing or can write. */
function ex_connect(): mysqli
{
    $cfgFile = __DIR__ . '/../../../config/export.php';
    if (!is_file($cfgFile)) throw new RuntimeException('config/export.php is not set up (see modules/export/README.md)');
    $c = require $cfgFile;

    mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
    $conn = new mysqli($c['host'], $c['user'], $c['pass'], $c['name']);
    $conn->set_charset('utf8mb4');

    $grants = array_column($conn->query('SHOW GRANTS FOR CURRENT_USER()')->fetch_all(), 0);
    if (ex_grants_are_write($grants)) {
        $conn->close();
        throw new RuntimeException('The DB user in config/export.php has write privileges. Use a SELECT-only user.');
    }
    $conn->query('SET SESSION TRANSACTION READ ONLY');
    try {
        $conn->query('SET SESSION max_statement_time = ' . EX_TIMEOUT_SEC);           // MariaDB
    } catch (mysqli_sql_exception) {
        $conn->query('SET SESSION max_execution_time = ' . (EX_TIMEOUT_SEC * 1000));  // MySQL
    }
    return $conn;
}

/**
 * Run the query and keep at most $limit rows.
 * Unbuffered + sql_select_limit so a huge result never lands in PHP memory.
 * @return array{cols: string[], numeric: bool[], rows: array[], truncated: bool}
 */
function ex_run(mysqli $conn, string $sql, int $limit): array
{
    $conn->query('SET SESSION sql_select_limit = ' . ($limit + 1));   // explicit LIMIT in $sql still wins
    $res = $conn->query($sql, MYSQLI_USE_RESULT);
    if (!$res instanceof mysqli_result) throw new RuntimeException('This query returned no result set');

    $numericTypes = [MYSQLI_TYPE_TINY, MYSQLI_TYPE_SHORT, MYSQLI_TYPE_LONG, MYSQLI_TYPE_LONGLONG, MYSQLI_TYPE_INT24,
        MYSQLI_TYPE_FLOAT, MYSQLI_TYPE_DOUBLE, MYSQLI_TYPE_DECIMAL, MYSQLI_TYPE_NEWDECIMAL];
    $cols = $numeric = [];
    foreach ($res->fetch_fields() as $f) {
        $cols[] = $f->name;
        $numeric[] = in_array($f->type, $numericTypes, true);
    }
    $rows = [];
    $truncated = false;
    while ($r = $res->fetch_row()) {
        if (count($rows) === $limit) { $truncated = true; break; }
        $rows[] = $r;
    }
    $res->free();   // drains what is left; bounded by max_statement_time
    return ['cols' => $cols, 'numeric' => $numeric, 'rows' => $rows, 'truncated' => $truncated];
}

/** Total row count for "100 of N". Null when the query can't be wrapped (e.g. raw SQL with duplicate column names). */
function ex_count(mysqli $conn, string $sql): ?int
{
    try {
        return (int) $conn->query("SELECT COUNT(*) FROM ($sql) AS _t")->fetch_row()[0];
    } catch (mysqli_sql_exception) {
        return null;
    }
}

/** Write the audit row. Uses the panel's writable $db; its error() exits, so a failed log never sends data. */
function ex_log($db, string $sql, string $format, int $rows, bool $truncated, string $status, ?string $error): void
{
    $db->query(
        'INSERT INTO `exportLogs` (`staffID`, `staffName`, `sqlText`, `format`, `rowCount`, `truncated`, `status`, `errorMsg`, `ipAddress`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        (int) $_SESSION['id'], (string) ($_SESSION['nickName'] ?? $_SESSION['name'] ?? ''), $sql, $format,
        $rows, (int) $truncated, $status, $error === null ? null : mb_substr($error, 0, 1000), $_SERVER['REMOTE_ADDR'] ?? ''
    );
    if ($db->affectedRows() !== 1) throw new RuntimeException('Could not write the export log, so no data was sent');
}

/** Excel/Sheets run cells starting with these as formulas; prefix a quote on text columns. */
function ex_csv_safe($v, bool $numeric)
{
    return (!$numeric && is_string($v) && $v !== '' && strpbrk($v[0], "=+-@\t\r") !== false) ? "'" . $v : $v;
}

function ex_send_csv(array $r, string $name): void
{
    header('Content-Type: text/csv; charset=utf-8');
    header("Content-Disposition: attachment; filename=\"$name.csv\"");
    $out = fopen('php://output', 'w');
    fwrite($out, "\xEF\xBB\xBF");   // BOM so Excel opens Thai text as UTF-8
    fputcsv($out, $r['cols'], ',', '"', '');
    foreach ($r['rows'] as $row) {
        foreach ($row as $i => $v) $row[$i] = ex_csv_safe($v, $r['numeric'][$i]);
        fputcsv($out, $row, ',', '"', '');
    }
    fclose($out);
}

function ex_send_xlsx(array $r, string $name): void
{
    require_once __DIR__ . '/../../../vendor/autoload.php';
    // Text stays text (keeps leading zeros of phone numbers, never becomes a formula); numeric columns stay numbers
    $binder = new \PhpOffice\PhpSpreadsheet\Cell\StringValueBinder();
    $binder->setNumericConversion(false);
    \PhpOffice\PhpSpreadsheet\Cell\Cell::setValueBinder($binder);

    foreach ($r['rows'] as &$row) {
        foreach ($row as $i => $v) if ($r['numeric'][$i] && $v !== null) $row[$i] = $v + 0;
    }
    unset($row);

    $book = new \PhpOffice\PhpSpreadsheet\Spreadsheet();
    $sheet = $book->getActiveSheet();
    $sheet->fromArray($r['cols'], null, 'A1', true);
    $sheet->fromArray($r['rows'], null, 'A2', true);
    $sheet->getStyle('1:1')->getFont()->setBold(true);
    $sheet->freezePane('A2');

    header('Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    header("Content-Disposition: attachment; filename=\"$name.xlsx\"");
    (new \PhpOffice\PhpSpreadsheet\Writer\Xlsx($book))->save('php://output');
}

function ex_send_pdf(array $r, string $name, string $sql): void
{
    require_once __DIR__ . '/../../../vendor/autoload.php';
    $cache = __DIR__ . '/../cache';
    if (!is_dir($cache)) mkdir($cache, 0775, true);
    $font = realpath(__DIR__ . '/../assets/font/Sarabun-Regular.ttf');

    $e = fn($s) => htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
    $html = '<html><head><meta charset="utf-8"><style>
        @font-face { font-family: Sarabun; src: url("file://' . $font . '"); }
        body { font-family: Sarabun; font-size: 9px; }
        table { border-collapse: collapse; width: 100%; }
        th, td { border: 1px solid #999; padding: 2px 4px; vertical-align: top; }
        th { background: #e9ecef; font-weight: normal; }   /* only Sarabun Regular is bundled; bold would fall back to Times (no Thai) */
        .meta { color: #555; margin-bottom: 6px; }
        </style></head><body>'
        . '<div class="meta">' . $e(date('Y-m-d H:i')) . ' · ' . $e($_SESSION['nickName'] ?? $_SESSION['name'] ?? '')
        . ' · ' . count($r['rows']) . ' rows' . ($r['truncated'] ? ' (truncated at limit)' : '') . '<br>' . $e($sql) . '</div>'
        . '<table><thead><tr>' . implode('', array_map(fn($c) => '<th>' . $e($c) . '</th>', $r['cols'])) . '</tr></thead><tbody>';
    foreach ($r['rows'] as $row) $html .= '<tr>' . implode('', array_map(fn($v) => '<td>' . $e($v) . '</td>', $row)) . '</tr>';
    $html .= '</tbody></table></body></html>';

    $opt = new \Dompdf\Options();
    $opt->set('fontDir', $cache);
    $opt->set('fontCache', $cache);
    $opt->set('chroot', [dirname($font), $cache]);
    $pdf = new \Dompdf\Dompdf($opt);
    $pdf->loadHtml($html, 'UTF-8');
    $pdf->setPaper('A4', 'landscape');
    $pdf->render();

    header('Content-Type: application/pdf');
    header("Content-Disposition: attachment; filename=\"$name.pdf\"");
    echo $pdf->output();
}
