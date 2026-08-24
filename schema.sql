-- SQL script to initialize the oee_d1 table.
-- Make sure the database 'project_utility' exists in your local Laragon MySQL.

USE `project_utility`;

CREATE TABLE IF NOT EXISTS `oee_d1` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `oee_d1` INT NOT NULL COMMENT 'Jumlah mesin hidup dalam menit',
  `ct_productd1` INT NOT NULL,
  `jam` VARCHAR(25) NOT NULL COMMENT 'Format jam (misal 14.00-15.00)',
  `status` VARCHAR(100) DEFAULT 'NORMAL' COMMENT 'Status log jam (NORMAL, MESIN OFF, TIDAK ADA DATA, GAGAL RESET, dll)',
  `downtime` INT DEFAULT 0 COMMENT 'Jumlah menit mesin mati dalam jam (60 - uptime)',
  `machine_ts` DATETIME NOT NULL COMMENT 'Timestamp jam pas dari mesin (YYYY-MM-DD HH:00:00)',
  `saved_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT 'Waktu penyimpanan data ke DB',
  `is_stop_shift` TINYINT DEFAULT 0 COMMENT '1 = Disimpan lebih awal karena STOP_SHIFT',
  UNIQUE KEY `idx_unique_hour` (`machine_ts`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
