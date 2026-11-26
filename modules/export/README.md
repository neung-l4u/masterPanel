# export — Data Export (audited gate for pulling data from the DB)

The IT team (teamID 5) builds Salesforce-style reports: choose a table → tick columns → add filter cards → download .xlsx / .csv / .pdf
(hand-written SQL is possible in the "SQL (advanced)" box).
**Every run** (including errors, on-screen previews and the value suggestions in filters) is written to `exportLogs` before any data
leaves the server: who, the SQL that ran, row count, format, IP. If the log write fails, no data is sent. See "Export history".

## Saved reports

The module opens on the list of saved reports (`exportReports`). Everyone in the IT team can see, open, edit and delete them.
Only the recipe is stored (table, columns, filters, sort, or hand-edited SQL) as JSON, never the data.
Opening a report re-runs the query (so relative filters like "this month" move with the calendar) and is logged as usual.
Direct link: `views/index.php?report=<id>`. Columns that no longer exist in the DB are dropped and reported when the report opens.

## Related data (automatic joins)

Columns that point at another table show up as a group "xxxID → table" whose columns can be ticked directly.
Relations come from (`controllers/index.js` → `relationsOf`):
1. real foreign keys in the DB
2. the `MANUAL` list (columns whose name doesn't say where they point, e.g. `projectOwner`, `createBy` → `staffs.sID`); add new ones there
3. column names: `countryID` → table `Countries` / `tb_country` (its primary key, or `id`)

Joins are always `LEFT JOIN`, so rows of the main table never disappear.

## JSON columns

When a table is chosen, its text columns are sampled (100 rows, logged like any read). A column whose values are mostly JSON
gets a `{ } JSON` badge and its fields are listed under it (`dataLogs.Country`, `product.quotation[0].detail[0].company`).
Related tables are sampled when their group is opened. Fields can be columns, filters (with value suggestions) and sort keys.
- SQL: `IF(JSON_VALID(col), JSON_UNQUOTE(JSON_EXTRACT(col, '$."key"')), NULL)`, so a row with broken JSON gives NULL instead of an error.
- Arrays: only the first element (`[0]`) is expanded; deeper arrays come out as raw JSON text.
- Field type (text / number / date) is guessed from the sample; number fields are compared as numbers. Dates must look like
  `YYYY-MM-DD…` to get the date filters; others (e.g. `13/01/2026`) are text.
- Keys that never appear in the 100 sampled rows are not listed (up to 150 fields per column, 6 levels deep).
- Ticking the JSON column itself adds every field as its own column, headed `dataLogs(Country)`, `product(quotation[0].date)`.
  A raw JSON column in the report is replaced by its fields once the sample arrives.

## Sensitive fields are shown

Every column and JSON key is offered, including passwords (`websiteList.wCPanelPass`, `wWordpressPass`, `L4UServers.svWHMPass` …).
Decision of the system owner (2026-11-26): the control is the audit trail in `exportLogs`, not hiding.
An earlier name-based denylist was removed on purpose; don't re-add it without asking.
Card data: production `logssignup.dataStripe` holds the last 4 digits only; a dev DB may still hold full numbers until
`docs/migrations/2026-11-05-logssignup-strip-card-data.sql` is run there.

## Write protection (3 layers, any one is enough)

1. The DB user in `config/export.php` must be SELECT-only. The module checks `SHOW GRANTS` on every run and refuses a user with write privileges.
2. The session is set `READ ONLY`.
3. The SQL must start with `SELECT` or `WITH` (and `mysqli::query` runs a single statement, so `; DROP ...` can't be appended).

## Limits (the cPanel account has 1G of memory in total)

| | Max rows |
|---|---|
| On-screen preview | 100 |
| .csv | 20,000 |
| .xlsx | 20,000 or 150,000 cells, whichever comes first |
| .pdf | 500 |

Queries time out after 10 seconds. Results over the limit are cut and flagged as incomplete (the log stores `truncated = 1`).
The numbers are constants at the top of `models/export.php`.

## Production setup

1. Run `assets/sql/export_logs.sql` and `assets/sql/export_reports.sql` on `localfor_reports`
2. cPanel → MySQL Databases: create a new user (e.g. `localfor_exporter`), then Add User To Database `localfor_reports` with **SELECT only**
   (to query another DB such as `localfor_stripe`, add the same user to it with SELECT only and write `localfor_stripe.users` in SQL)
3. Create `config/export.php` (gitignored, never commit it):
   ```php
   <?php
   return ['host' => 'localhost', 'user' => 'localfor_exporter', 'pass' => '...', 'name' => 'localfor_reports'];
   ```
4. `modules/export/cache/` (PDF font cache) is created automatically; the web server must be able to write to it
5. PDF uses dompdf from `vendor/` (same as `api/docusign/ContractPdf.php`); it needs a complete `composer install`
6. Menu: Tools → Data Export (visible to the IT team only)

## Tests

```bash
php -d zend.assertions=1 -d assert.exception=1 modules/export/tests/export_test.php
```

## Limitations

- The module only logs pulls made through this page. Anyone with the cPanel / phpMyAdmin / app DB password can still pull data
  without a log. The gate only really holds once those passwords are limited to the system owner.
- The log stores the SQL, not the data. If data changes afterwards, re-running the SQL won't return exactly what was pulled.
- PDF uses the Sarabun Regular font (OFL) so Thai data renders, but stacked Thai tone marks (ปี่, กิ่ง) may be misplaced, a dompdf
  limitation. Use .xlsx when exact text matters.
