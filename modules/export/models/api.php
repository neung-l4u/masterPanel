<?php
/**
 * POST ?act=run  (sql, format=preview|csv|xlsx|pdf) -> JSON for preview, a file otherwise
 * POST ?act=logs                                   -> latest export log rows
 * IT team only. Every run, including failed and on-screen ones, is written to exportLogs first.
 */
session_start();
session_write_close();   // $_SESSION stays readable; do not block the user's other tabs while a query runs
require_once __DIR__ . '/export.php';

function ex_json(int $code, array $body): never
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if (!ex_allowed()) ex_json(403, ['error' => 'IT team only']);
// Same-origin fetch only: a cross-site form cannot set this header, so another site cannot run queries as you
if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'fetch') {
    ex_json(405, ['error' => 'Method not allowed']);
}

include __DIR__ . '/../../../assets/db/db.php';
include __DIR__ . '/../../../assets/db/initDB.php';   // $db -> localfor_reports (writes exportLogs)
global $db;

$act = $_GET['act'] ?? '';

if ($act === 'logs') {
    $rows = $db->query('SELECT `id`, `staffName`, `sqlText`, `format`, `rowCount`, `truncated`, `status`, `errorMsg`, `ipAddress`, `createdAt`
                        FROM `exportLogs` ORDER BY `id` DESC LIMIT 300')->fetchAll();
    ex_json(200, ['logs' => $rows]);
}

/* ---------- saved reports: shared by the IT team, store the builder recipe (never data) ---------- */
if ($act === 'reports') {
    ex_json(200, ['reports' => $db->query('SELECT `id`, `name`, `baseTable`, `createdByName`, `updatedByName`, `updatedAt`
                                           FROM `exportReports` ORDER BY `updatedAt` DESC')->fetchAll()]);
}
if ($act === 'report') {
    $row = $db->query('SELECT `id`, `name`, `definition` FROM `exportReports` WHERE `id` = ?', (int) ($_POST['id'] ?? 0))->fetchArray();
    if (!$row) ex_json(404, ['error' => 'Report not found (it may have been deleted)']);
    ex_json(200, ['report' => ['id' => (int) $row['id'], 'name' => $row['name'], 'definition' => json_decode($row['definition'], true)]]);
}
if ($act === 'report_save') {
    $name = trim($_POST['name'] ?? '');
    $def = $_POST['definition'] ?? '';
    $parsed = json_decode($def, true);
    if ($name === '' || mb_strlen($name) > 255) ex_json(400, ['error' => 'A report name is required (max 255 characters)']);
    if (!is_array($parsed) || empty($parsed['base']['db']) || empty($parsed['base']['table']) || strlen($def) > 65535) {
        ex_json(400, ['error' => 'Invalid report definition']);
    }
    $base = $parsed['base']['db'] . '.' . $parsed['base']['table'];
    $who = (int) $_SESSION['id'];
    $whoName = (string) ($_SESSION['nickName'] ?? $_SESSION['name'] ?? '');
    $id = (int) ($_POST['id'] ?? 0);
    if ($id > 0) {
        $db->query('UPDATE `exportReports` SET `name` = ?, `definition` = ?, `baseTable` = ?, `updatedBy` = ?, `updatedByName` = ? WHERE `id` = ?',
            $name, $def, $base, $who, $whoName, $id);
        if ($db->query('SELECT 1 FROM `exportReports` WHERE `id` = ?', $id)->numRows() !== 1) ex_json(404, ['error' => 'Report not found (it may have been deleted)']);
    } else {
        $db->query('INSERT INTO `exportReports` (`name`, `definition`, `baseTable`, `createdBy`, `createdByName`, `updatedBy`, `updatedByName`)
                    VALUES (?, ?, ?, ?, ?, ?, ?)', $name, $def, $base, $who, $whoName, $who, $whoName);
        $id = (int) $db->lastInsertID();
    }
    ex_json(200, ['id' => $id]);
}
if ($act === 'report_delete') {
    $db->query('DELETE FROM `exportReports` WHERE `id` = ?', (int) ($_POST['id'] ?? 0));
    ex_json(200, ['ok' => true]);
}

if ($act === 'schema') {
    // Names only, no data, so not logged. Read through the exporter user: lists exactly what it can query.
    try {
        $conn = ex_connect();
        $rows = $conn->query("SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_KEY FROM information_schema.COLUMNS
                              WHERE TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
                              ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION")->fetch_all();
        // TABLE_ROWS is InnoDB's estimate: good enough to show "about how big", never used as a count
        $sizes = $conn->query("SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES
                               WHERE TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')")->fetch_all();
        $fks = $conn->query("SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
                             FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_NAME IS NOT NULL
                             AND TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')")->fetch_all();
        $conn->close();
    } catch (Throwable $e) {
        ex_json(400, ['error' => $e->getMessage()]);
    }
    $schema = $rowsEst = [];
    foreach ($rows as [$dbName, $table, $col, $type, $key]) $schema[$dbName][$table][] = [$col, $type, $key];
    foreach ($sizes as [$dbName, $table, $n]) $rowsEst[$dbName][$table] = (int) $n;
    ex_json(200, ['schema' => $schema, 'rows' => $rowsEst, 'fks' => $fks]);
}

if ($act !== 'run') ex_json(404, ['error' => 'Unknown action']);

$sql = trim($_POST['sql'] ?? '');
$sql = rtrim($sql, "; \t\n\r");
$format = $_POST['format'] ?? '';
if (!isset(EX_LIMITS[$format])) ex_json(400, ['error' => 'Invalid format']);
if ($sql === '') ex_json(400, ['error' => 'SQL is required']);

try {
    if (!ex_is_select($sql)) throw new RuntimeException('Only SELECT or WITH queries are allowed');
    set_time_limit(60);
    $conn = ex_connect();
    $r = ex_run($conn, $sql, EX_LIMITS[$format]);
    // preview shows "100 of N": count only when the preview was cut, otherwise N is what we already have
    $total = $format === 'preview' ? ($r['truncated'] ? ex_count($conn, $sql) : count($r['rows'])) : null;
    $conn->close();
} catch (Throwable $e) {
    ex_log($db, $sql, $format, 0, false, 'error', $e->getMessage());
    ex_json(400, ['error' => $e->getMessage()]);
}

if ($format === 'xlsx' && count($r['cols']) > 0) {
    $maxRows = intdiv(EX_XLSX_MAX_CELLS, count($r['cols']));
    if (count($r['rows']) > $maxRows) {
        $r['rows'] = array_slice($r['rows'], 0, $maxRows);
        $r['truncated'] = true;
    }
}

try {
    ex_log($db, $sql, $format, count($r['rows']), $r['truncated'], 'ok', null);
} catch (Throwable $e) {
    ex_json(500, ['error' => $e->getMessage()]);
}

if ($format === 'preview') {
    ex_json(200, ['cols' => $r['cols'], 'rows' => $r['rows'], 'truncated' => $r['truncated'], 'total' => $total,
        'limit' => EX_LIMITS['preview'], 'downloadLimit' => EX_LIMITS['xlsx']]);
}

$name = 'export_' . date('Ymd_His');
header('X-Export-Rows: ' . count($r['rows']));
header('X-Export-Truncated: ' . ($r['truncated'] ? '1' : '0'));
if ($format === 'csv') ex_send_csv($r, $name);
elseif ($format === 'xlsx') ex_send_xlsx($r, $name);
else ex_send_pdf($r, $name, $sql);
