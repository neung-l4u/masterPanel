-- exportLogs: one row every time someone pulls data through modules/export (on-screen previews and file downloads)
-- Stores the SQL that ran, never the data itself (so the log never becomes a second copy of customer data)
-- Run on localfor_reports (local and production) before uploading the modules/export code
-- New table only, no existing table is touched
-- Rollback: export_logs.rollback.sql

CREATE TABLE IF NOT EXISTS `exportLogs` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `staffID` INT(11) NOT NULL,
  `staffName` VARCHAR(255) DEFAULT NULL,
  `sqlText` MEDIUMTEXT NOT NULL,
  `format` ENUM('preview','csv','xlsx','pdf') NOT NULL,
  `rowCount` INT(11) NOT NULL DEFAULT 0,
  `truncated` TINYINT(1) NOT NULL DEFAULT 0,           -- 1 = result was over the limit, only the first rowCount rows were sent
  `status` ENUM('ok','error') NOT NULL,
  `errorMsg` VARCHAR(1000) DEFAULT NULL,
  `ipAddress` VARCHAR(45) DEFAULT NULL,
  `createdAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_staff` (`staffID`),
  KEY `idx_created` (`createdAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
