const mysql = require('mysql2/promise');
require('dotenv').config();

// Create connection pool
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT || '3306'),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'project_utility',
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0
});

/**
 * Initializes database schemas dynamically for all configured machines (e.g. oee_d1, oee_d10, etc.).
 * @param {Array} machines List of active machine configuration objects
 */
async function initializeAllTables(machines = []) {
  if (!machines.length) return;

  try {
    const connection = await pool.getConnection();
    console.log(`[DB] Connected to database '${process.env.DB_NAME || 'project_utility'}'. Initializing tables...`);

    for (const machine of machines) {
      const { tableName, oeeField, productField, id } = machine;

      const createTableQuery = `
        CREATE TABLE IF NOT EXISTS \`${tableName}\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`${oeeField}\` INT NOT NULL COMMENT 'Jumlah menit mesin hidup per jam',
          \`${productField}\` INT NOT NULL COMMENT 'Total counter produk terkemas',
          \`jam\` VARCHAR(25) NOT NULL COMMENT 'Format jam (misal 14.00-15.00)',
          \`status\` VARCHAR(100) DEFAULT 'NORMAL' COMMENT 'Status log jam (NORMAL, MESIN OFF, TIDAK ADA DATA, GAGAL RESET, dll)',
          \`downtime\` INT DEFAULT 0 COMMENT 'Jumlah menit mesin mati dalam jam (60 - uptime)',
          \`machine_ts\` DATETIME NOT NULL COMMENT 'Timestamp jam pas (YYYY-MM-DD HH:00:00)',
          \`saved_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          \`is_stop_shift\` TINYINT DEFAULT 0 COMMENT '1 = Disimpan lebih awal karena STOP_SHIFT',
          UNIQUE KEY \`idx_unique_hour\` (\`machine_ts\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `;

      await connection.query(createTableQuery);

      try {
        await connection.query(`ALTER TABLE \`${tableName}\` ADD UNIQUE INDEX \`idx_unique_hour\` (\`machine_ts\`)`);
      } catch (idxErr) {
        // Ignore if index already exists
      }

      try {
        await connection.query(`ALTER TABLE \`${tableName}\` MODIFY COLUMN \`jam\` VARCHAR(25) NOT NULL COMMENT 'Format jam (misal 14.00-15.00)'`);
      } catch (jamErr) {
        // Ignore error
      }

      try {
        await connection.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`is_stop_shift\` TINYINT DEFAULT 0 COMMENT '1 = Disimpan lebih awal karena STOP_SHIFT'`);
      } catch (colErr) {
        // Ignore if column already exists
      }

      try {
        await connection.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`status\` VARCHAR(100) DEFAULT 'NORMAL' COMMENT 'Status log jam (NORMAL, MESIN OFF, TIDAK ADA DATA, GAGAL RESET, dll)'`);
      } catch (statusErr) {
        // Ignore if column already exists
      }

      try {
        await connection.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`downtime\` INT DEFAULT 0 COMMENT 'Jumlah menit mesin mati dalam jam (60 - uptime)'`);
      } catch (dtErr) {
        // Ignore if column already exists
      }

      console.log(`[DB] Table '${tableName}' verified/created for Machine ${id}.`);
    }

    // Initialize downtime_events table
    const createDowntimeEventsTable = `
      CREATE TABLE IF NOT EXISTS \`downtime_events\` (
        \`id\` INT AUTO_INCREMENT PRIMARY KEY,
        \`machine_id\` VARCHAR(20) NOT NULL COMMENT 'ID mesin (misal D1, D10)',
        \`start_time\` DATETIME NOT NULL COMMENT 'Waktu mulai downtime',
        \`end_time\` DATETIME NULL COMMENT 'Waktu selesai downtime',
        \`duration_minutes\` INT DEFAULT 0 COMMENT 'Durasi downtime dalam menit',
        \`jam_start\` VARCHAR(10) NOT NULL COMMENT 'Jam mulai (misal 13.06)',
        \`status\` VARCHAR(50) DEFAULT 'ONGOING' COMMENT 'Status: ONGOING / COMPLETED',
        \`created_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX \`idx_machine_date\` (\`machine_id\`, \`start_time\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `;
    await connection.query(createDowntimeEventsTable);
    console.log(`[DB] Table 'downtime_events' verified/created.`);

    connection.release();
  } catch (error) {
    console.error('[DB] Database initialization failed:', error.message);
    throw error;
  }
}

module.exports = {
  pool,
  initializeAllTables
};
