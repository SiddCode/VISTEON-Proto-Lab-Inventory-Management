require('dotenv').config();
const fs = require('fs');
const path = require('path');
const sql = require('mssql');
const { getMssqlConfig, getPool, closeDB } = require('../config/db');
const { logInfo, logError } = require('../config/logger');

const SCHEMA_FILES = [
  path.join(__dirname, 'schema', '001_init_schema.sql'),
  path.join(__dirname, 'schema', '002_indexes.sql'),
];

/**
 * Ensures target database exists when connecting to master (safe when IT/local admin already created DB too).
 */
const ensureDatabaseExistsIfPermitted = async () => {
  const cfg = getMssqlConfig();
  const dbName = cfg.database;
  const masterCfg = { ...cfg, database: 'master' };
  const masterPool = new sql.ConnectionPool(masterCfg);

  try {
    await masterPool.connect();
    const safeLiteral = dbName.replace(/]/g, ']]');
    const checkReq = masterPool.request();
    checkReq.input('dbName', sql.NVarChar(128), dbName);
    const existsRes = await checkReq.query('SELECT database_id FROM sys.databases WHERE name = @dbName');
    if (existsRes.recordset.length === 0) {
      await masterPool.request().query(`CREATE DATABASE [${safeLiteral}]`);
      logInfo('DATABASE', `Created MSSQL database [${dbName}]`, { database: dbName });
    }
  } catch (err) {
    // Non-fatal if corporate login does not have CREATE ANY DATABASE on master (DB pre-provisioned by IT)
    logInfo('DATABASE', 'Skipped master CREATE DATABASE check (expecting pre-provisioned database)', {
      database: dbName,
      reason: err?.message || 'Permission or direct-DB scope',
    });
  } finally {
    try {
      await masterPool.close();
    } catch {
      // ignore
    }
  }
};

const initializeMssqlSchema = async ({ createDbIfMissing = false } = {}) => {
  if (createDbIfMissing) {
    await ensureDatabaseExistsIfPermitted();
  }

  const pool = await getPool();
  for (const filePath of SCHEMA_FILES) {
    const rawSql = fs.readFileSync(filePath, 'utf8');
    const batches = rawSql
      .split(/^\s*GO\s*$/gim)
      .map((b) => b.trim())
      .filter(Boolean);

    for (const batch of batches) {
      await pool.request().query(batch);
    }
  }

  logInfo('DATABASE', 'Verified and initialized idempotent MSSQL schema and indexes', {
    filesExecuted: SCHEMA_FILES.map((f) => path.basename(f)),
  });
};

if (require.main === module) {
  const createDbIfMissing = process.argv.includes('--create-db');
  initializeMssqlSchema({ createDbIfMissing })
    .then(async () => {
      console.log('[MSSQL Schema Init] Schema and indexes initialized idempotently.');
      await closeDB();
      process.exit(0);
    })
    .catch(async (err) => {
      logError('DATABASE', 'MSSQL schema initialization failed', {
        errorName: err?.name || 'SqlError',
        errorMessage: err?.message || 'Schema initialization error',
      });
      console.error('[MSSQL Schema Init] Failed:', err.message);
      try {
        await closeDB();
      } catch {
        // ignore
      }
      process.exit(1);
    });
}

module.exports = {
  initializeMssqlSchema,
  ensureDatabaseExistsIfPermitted,
};
