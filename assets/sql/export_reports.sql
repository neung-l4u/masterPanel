-- exportReports: saved reports of modules/export (name + recipe: table, columns, filters, sort)
-- Stores the recipe, never the data. Opening a report re-runs the query every time (and is logged in exportLogs as usual)
-- Run on localfor_reports (local and production) before uploading the modules/export code with the "Save" button
-- New table only, no existing table is touched
-- Rollback: export_reports.rollback.sql

CREATE TABLE IF NOT EXISTS `exportReports` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(255) NOT NULL,
  `definition` MEDIUMTEXT NOT NULL,                    -- builder JSON (see modules/export/controllers/index.js → snapshot())
  `baseTable` VARCHAR(130) NOT NULL,                   -- db.table, shown in the list without parsing the JSON
  `createdBy` INT(11) NOT NULL,
  `createdByName` VARCHAR(255) DEFAULT NULL,
  `updatedBy` INT(11) NOT NULL,
  `updatedByName` VARCHAR(255) DEFAULT NULL,
  `createdAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_updated` (`updatedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
