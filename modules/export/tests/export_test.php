<?php
// php modules/export/tests/export_test.php
require __DIR__ . '/../models/export.php';

$ok = ['SELECT 1', ' select * from t', "-- note\nSELECT 1", '/* x */ (SELECT 1) UNION (SELECT 2)', "# c\nWITH a AS (SELECT 1) SELECT * FROM a"];
$bad = ['DELETE FROM t', 'UPDATE t SET a=1', '-- SELECT\nDROP TABLE t', 'SELECTX 1', "/* SELECT */ INSERT INTO t VALUES (1)", 'SET @a=1', ''];
foreach ($ok as $s) assert(ex_is_select($s), "should allow: $s");
foreach ($bad as $s) assert(!ex_is_select($s), "should block: $s");

assert(!ex_grants_are_write(["GRANT USAGE ON *.* TO `exporter`@`%` IDENTIFIED BY PASSWORD '*AB'",
    'GRANT SELECT, SHOW VIEW ON `localfor\_reports`.* TO `exporter`@`%`',
    'GRANT SELECT (`id`, `update_at`) ON `localfor_reports`.`staffs` TO `exporter`@`%`']));
assert(ex_grants_are_write(['GRANT ALL PRIVILEGES ON `localfor_reports`.* TO `app`@`%`']));
assert(ex_grants_are_write(['GRANT SELECT, INSERT, UPDATE ON `localfor_reports`.* TO `app`@`%`']));

assert(ex_csv_safe('=HYPERLINK("x")', false) === '\'=HYPERLINK("x")');
assert(ex_csv_safe('-5', true) === '-5');
assert(ex_csv_safe('0812345678', false) === '0812345678');

echo "ok\n";
