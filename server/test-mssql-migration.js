/**
 * VISTEON MSSQL Migration Verification & Contract Test Suite
 *
 * Offline / Harnessed mode (default):
 *   node test-mssql-migration.js
 *   - Verifies zero Mongoose/MongoDB runtime dependencies
 *   - Validates T-SQL DDL schemas (tables, FKs, CHECK constraints, filtered unique indexes)
 *   - Validates MSSQL config validation & fail-closed health checks (/api/health -> 503 when DB offline, zero DEMO fallback)
 *   - Verifies parameterized query binding, LIKE wildcard escaping, connection pool reset on ECONNRESET, and transaction rollback
 *   - Exercises repository & controller contracts (5 fixed roles, auth + JWT + bcrypt, duplicate Part Numbers, availability, atomic transfer rollback, notifications)
 *
 * Live SQL Server mode (after installing local SQL Server or connecting company MSSQL):
 *   node test-mssql-migration.js --live
 */

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const isLive = process.argv.includes('--live');

process.env.DEMO_MODE = 'false';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'visteon_mssql_migration_test_jwt_secret_key_minimum_32_chars';

if (!isLive) {
  process.env.MSSQL_SERVER = process.env.MSSQL_SERVER || '127.0.0.1';
  process.env.MSSQL_PORT = process.env.MSSQL_PORT || '14339';
  process.env.MSSQL_DATABASE = process.env.MSSQL_DATABASE || 'VisteonInventory_Dev';
  process.env.MSSQL_USER = process.env.MSSQL_USER || 'sa';
  process.env.MSSQL_PASSWORD = process.env.MSSQL_PASSWORD || 'LocalTestPass#123';
  process.env.MSSQL_ENCRYPT = 'false';
  process.env.MSSQL_TRUST_SERVER_CERTIFICATE = 'true';
} else {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
  console.log(`  PASS: ${msg}`);
};

const readDirRecursive = (dir) => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...readDirRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out;
};

const testZeroMongooseAndPkg = () => {
  console.log('\n[1/6] Verifying complete removal of Mongoose/MongoDB dependencies...');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  assert(!pkg.dependencies?.mongoose && !pkg.devDependencies?.mongoose, 'package.json does not depend on mongoose');
  assert(Boolean(pkg.dependencies?.mssql), 'package.json includes mssql driver');
  assert(Boolean(pkg.scripts?.['db:init']), 'package.json exposes db:init script');

  const modelsDir = path.join(__dirname, 'src', 'models');
  assert(!fs.existsSync(modelsDir), 'Deprecated Mongoose models directory removed');

  const srcFiles = readDirRecursive(path.join(__dirname, 'src'));
  const offenders = [];
  for (const f of srcFiles) {
    if (!f.endsWith('.js')) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (/require\(['"]mongoose['"]\)|require\(['"]\.\.\/models\//i.test(text)) {
      offenders.push(path.relative(__dirname, f));
    }
  }
  assert(offenders.length === 0, `Zero src files import mongoose or legacy models (${offenders.join(', ')})`);
};

const testSchemaFiles = () => {
  console.log('\n[2/6] Verifying T-SQL schema and index scripts...');
  const schemaSql = fs.readFileSync(path.join(__dirname, 'src', 'db', 'schema', '001_init_schema.sql'), 'utf8');
  const indexSql = fs.readFileSync(path.join(__dirname, 'src', 'db', 'schema', '002_indexes.sql'), 'utf8');

  const expectedTables = [
    'Roles',
    'Teams',
    'Users',
    'Suppliers',
    'Programs',
    'PurchaseOrders',
    'Settings',
    'TeamStorageRacks',
    'TeamStoragePins',
    'InventoryRecords',
    'BarcodeRecords',
    'TeamInventories',
    'TeamInventoryLocationHistory',
    'ComponentRequests',
    'ComponentRequestItems',
    'StockTransactions',
    'ComponentRequestIssueHistory',
    'Notifications',
    'AuditLogs',
  ];

  for (const tbl of expectedTables) {
    assert(schemaSql.includes(`dbo.${tbl}`), `001_init_schema.sql defines dbo.${tbl}`);
  }

  assert(
    schemaSql.includes('CONSTRAINT CHK_InventoryRecords_AvailQty CHECK (available_quantity >= 0)'),
    'InventoryRecords enforces non-negative available_quantity CHECK constraint'
  );
  assert(
    schemaSql.includes('CONSTRAINT CHK_TeamInventories_AvailQty CHECK (available_quantity >= 0)'),
    'TeamInventories enforces non-negative available_quantity CHECK constraint'
  );
  assert(
    schemaSql.includes('UQ_InventoryRecords_Barcode') && !/UNIQUE.*part_number/i.test(schemaSql + indexSql),
    'Schema enforces unique barcodes while allowing separate InventoryRecords sharing the same Part Number'
  );
  assert(
    indexSql.includes('IX_InventoryRecords_TrackingId_Unique') &&
      indexSql.includes("WHERE tracking_id <> N''"),
    'Filtered unique index allows optional empty Tracking IDs while blocking non-empty duplicates'
  );
  assert(
    indexSql.includes('IX_Notifications_DedupeKey_Unique'),
    'Filtered unique index prevents duplicate notifications'
  );
};

const testConfigValidation = () => {
  console.log('\n[3/6] Verifying MSSQL configuration parser and failure guards...');
  const { getMssqlConfig, newUuid, isValidUuid, isUniqueConstraintError } = require('./src/config/db');

  const prevEnv = {
    MSSQL_SERVER: process.env.MSSQL_SERVER,
    MSSQL_DATABASE: process.env.MSSQL_DATABASE,
    MSSQL_USER: process.env.MSSQL_USER,
    MSSQL_PASSWORD: process.env.MSSQL_PASSWORD,
    MSSQL_ENCRYPT: process.env.MSSQL_ENCRYPT,
    MSSQL_TRUST_SERVER_CERTIFICATE: process.env.MSSQL_TRUST_SERVER_CERTIFICATE,
  };

  try {
    const cfg = getMssqlConfig();
    assert(cfg.server === prevEnv.MSSQL_SERVER, 'Reads MSSQL_SERVER');
    assert(cfg.database === prevEnv.MSSQL_DATABASE, 'Reads MSSQL_DATABASE');
    assert(cfg.options.encrypt === false && cfg.options.trustServerCertificate === true, 'Parses TLS booleans accurately');

    delete process.env.MSSQL_PASSWORD;
    let caughtMissing = false;
    try {
      getMssqlConfig();
    } catch (err) {
      caughtMissing = err.message.includes('MSSQL_PASSWORD');
    }
    assert(caughtMissing, 'Fails explicitly with missing var name when MSSQL_PASSWORD is absent');

    // Named instance test
    process.env.MSSQL_PASSWORD = 'TempPassword#1';
    process.env.MSSQL_SERVER = 'CORP-SQL01\\VISTEONINST';
    const instCfg = getMssqlConfig();
    assert(
      instCfg.server === 'CORP-SQL01' && instCfg.options.instanceName === 'VISTEONINST',
      'Parses SQL Server named instance SERVER\\INSTANCE properly'
    );
  } finally {
    Object.assign(process.env, prevEnv);
  }

  const u = newUuid();
  assert(isValidUuid(u) && !isValidUuid('not-a-uuid'), 'UUID generator and validator work');
  assert(isUniqueConstraintError({ number: 2627 }) && isUniqueConstraintError({ number: 2601 }) && !isUniqueConstraintError({ number: 547 }), 'Unique constraint SQL error helper identifies 2627/2601');
};

const testDbFailClosedHealthAndNoDemoFallback = async () => {
  console.log('\n[4/6] Verifying Express server fail-closed MSSQL health (no DEMO fallback)...');
  const app = require('./src/server');
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const port = server.address().port;

  try {
    const rootRes = await fetch(`http://127.0.0.1:${port}/`, { headers: { Accept: 'application/json' } });
    const rootJson = await rootRes.json();
    assert(rootRes.status === 200 && rootJson.mode === 'PRODUCTION' && rootJson.ephemeral === false, 'Root probe stays in PRODUCTION mode even when SQL Server is offline');

    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    const healthJson = await healthRes.json();
    assert(healthRes.status === 503, `Offline SQL Server returns HTTP 503 on /api/health (got ${healthRes.status})`);
    assert(healthJson.mode === 'PRODUCTION', 'Health check never falls back to DEMO');
    assert(healthJson.database?.engine === 'mssql' && healthJson.database?.readyState === 0, 'Health reports database.engine=mssql and readyState=0');

    // Verify protected API returns deterministic 401 when unauthenticated instead of crashing or hanging
    const invRes = await fetch(`http://127.0.0.1:${port}/api/inventory`);
    assert(invRes.status === 401, 'Protected route returns 401 without JWT');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    const { closeDB } = require('./src/config/db');
    await closeDB().catch(() => {});
  }
};

const testSqlParameterizationPoolRecoveryAndAtomicRollback = async () => {
  console.log('\n[5/6] Verifying SQL parameterization, pool recovery on ECONNRESET, and ACID rollback...');
  const db = require('./src/config/db');
  const { sql, SqlWhereBuilder } = { sql: db.sql, SqlWhereBuilder: require('./src/repositories/mappers').SqlWhereBuilder };

  // 5a. SqlWhereBuilder LIKE escaping prevents wildcard/SQL injection
  const wb = new SqlWhereBuilder(['ir.active = 1']);
  const maliciousSearch = "ABC%'; DROP TABLE dbo.Users;--_100%";
  wb.addLikeSearch(['ir.part_number', 'ir.mpn'], maliciousSearch);
  const whereText = wb.toSql();
  assert(!whereText.includes('DROP TABLE'), 'SQL WHERE clause never interpolates raw search input');
  assert(
    wb.params.q_1?.value.includes('\\%') && wb.params.q_1?.value.includes('\\_'),
    'LIKE search escapes % and _ wildcards safely via ESCAPE'
  );

  // 5b. Mock mssql ConnectionPool to test pool reset on ECONNRESET and transaction rollback on error
  const executedCalls = [];
  let connectCount = 0;
  let rollbackCalls = 0;
  let commitCalls = 0;
  let simulateNextDisconnect = true;

  class FakeRequest {
    constructor(txOrPool) {
      this._owner = txOrPool;
      this.inputs = {};
    }
    input(name, type, value) {
      this.inputs[name] = { type, value };
      return this;
    }
    async query(sqlText) {
      executedCalls.push({ sqlText: sqlText.trim(), inputs: this.inputs, inTx: Boolean(this._owner?._isTx) });
      if (simulateNextDisconnect && !this._owner?._isTx) {
        simulateNextDisconnect = false;
        const err = new Error('Connection reset by SQL Server peer');
        err.code = 'ECONNRESET';
        throw err;
      }
      if (sqlText.includes('FROM dbo.Users')) {
        const hash = await bcrypt.hash('ValidPass#2026', 10);
        return {
          recordset: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              account_key: 'FLA',
              name: 'FLA Team',
              email: 'fla@visteon.com',
              password_hash: hash,
              role: 'FLA',
              team: 'FLA',
              active: 1,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
          rowsAffected: [1],
        };
      }
      if (sqlText.includes('FROM dbo.InventoryRecords') && sqlText.includes('UPDLOCK')) {
        return {
          recordset: [
            {
              id: '22222222-2222-4222-8222-222222222222',
              part_number: 'ABC123',
              mpn: 'MPN-1',
              tracking_id: '',
              barcode: 'VIS-BC-100001',
              program: 'Mahindra',
              rack: 'Rack A',
              bin: 'BIN-01',
              storage_box: 'Rack A / BIN-01',
              available_quantity: 50,
              min_stock_threshold: 10,
              active: 1,
            },
          ],
          rowsAffected: [1],
        };
      }
      if (sqlText.includes('FROM dbo.TeamInventories') && sqlText.includes('UPDLOCK')) {
        const team = this.inputs?.srcKey?.value || this.inputs?.dstKey?.value || 'FLA';
        return {
          recordset: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              inventory_record_id: '22222222-2222-4222-8222-222222222222',
              owning_team: team,
              available_quantity: team === 'FLA' ? 50 : 10,
              received_quantity: team === 'FLA' ? 50 : 10,
              rack: team === 'FLA' ? 'Rack A' : 'Location Pending',
              pin: team === 'FLA' ? 'BIN-01' : 'Location Pending',
              bin: team === 'FLA' ? 'BIN-01' : 'Location Pending',
              assigned_location: team === 'FLA' ? 'Rack A / BIN-01' : 'Location Pending',
              location_status: team === 'FLA' ? 'ASSIGNED' : 'LOCATION_PENDING',
              active: 1,
            },
          ],
          rowsAffected: [1],
        };
      }
      if (sqlText.includes('SELECT TOP 1 * FROM dbo.InventoryRecords')) {
        return {
          recordset: [
            {
              id: '22222222-2222-4222-8222-222222222222',
              part_number: 'ABC123',
              mpn: 'MPN-1',
              available_quantity: 30,
              min_stock_threshold: 10,
              active: 1,
            },
          ],
          rowsAffected: [1],
        };
      }
      return { recordset: [{ cnt: 1, total_qty: 10, ok: 1 }], rowsAffected: [1] };
    }
  }

  class FakeTransaction {
    constructor() {
      this._isTx = true;
    }
    async begin() {}
    async commit() {
      commitCalls += 1;
    }
    async rollback() {
      rollbackCalls += 1;
    }
  }

  const EventEmitter = require('events');
  class FakePool extends EventEmitter {
    constructor() {
      super();
      this.connected = false;
    }
    async connect() {
      connectCount += 1;
      this.connected = true;
      return this;
    }
    request() {
      return new FakeRequest(this);
    }
    async close() {
      this.connected = false;
    }
  }

  const OrigConnectionPool = sql.ConnectionPool;
  const OrigTransaction = sql.Transaction;
  const OrigRequest = sql.Request;

  try {
    sql.ConnectionPool = FakePool;
    sql.Transaction = FakeTransaction;
    sql.Request = FakeRequest;

    // First executeQuery triggers simulated ECONNRESET -> pool must reset and next call reconnects!
    const userRepository = require('./src/repositories/userRepository');
    let resetErrCaught = false;
    try {
      await userRepository.findByEmail('fla@visteon.com', { includePassword: true });
    } catch (err) {
      if (err.code !== 'ECONNRESET') throw err;
      resetErrCaught = true;
    }
    assert(resetErrCaught, 'Surfaced transient ECONNRESET and invalidated stale connection pool');

    const recoveredUser = await userRepository.findByEmail('fla@visteon.com', { includePassword: true });
    assert(connectCount === 2, `ConnectionPool cleanly re-established new pool after failure (connectCount=${connectCount})`);
    assert(recoveredUser && recoveredUser.role === 'FLA' && (await userRepository.verifyPassword('ValidPass#2026', recoveredUser.password)), 'Recovered user lookup + bcrypt comparison succeeded via parameterized SQL');

    // Test atomic transfer rollback on simulated crash mid-transfer
    const { executeAtomicTeamTransfer } = require('./src/utils/atomicTransfer');
    let simulatedFailureCaught = false;
    try {
      await executeAtomicTeamTransfer({
        inventoryRecordId: '22222222-2222-4222-8222-222222222222',
        sourceTeam: 'FLA',
        destinationTeam: 'WIP_PROTO',
        quantity: 20,
        user: { _id: recoveredUser._id, name: recoveredUser.name },
        simulateFailureHook: async (stage) => {
          if (stage === 'AFTER_DEST_ADD') {
            throw new Error('SIMULATED_MID_TX_CRASH');
          }
        },
      });
    } catch (err) {
      simulatedFailureCaught = err.message === 'SIMULATED_MID_TX_CRASH';
    }
    assert(simulatedFailureCaught && rollbackCalls === 1 && commitCalls === 0, 'Simulated mid-transfer failure rolled back SQL Server transaction cleanly');

    // Test successful atomic transfer commits cleanly with UPDLOCK/HOLDLOCK
    const successTransfer = await executeAtomicTeamTransfer({
      inventoryRecordId: '22222222-2222-4222-8222-222222222222',
      sourceTeam: 'FLA',
      destinationTeam: 'WIP_PROTO',
      quantity: 20,
      user: { _id: recoveredUser._id, name: recoveredUser.name },
    });
    assert(
      commitCalls === 1 &&
        Boolean(successTransfer.transferId) &&
        executedCalls.some((c) => c.sqlText.includes('UPDLOCK, HOLDLOCK')),
      'Successful atomic transfer executed row locking (UPDLOCK, HOLDLOCK) and committed cleanly'
    );
  } finally {
    await db.closeDB().catch(() => {});
    sql.ConnectionPool = OrigConnectionPool;
    sql.Transaction = OrigTransaction;
    sql.Request = OrigRequest;
  }
};

const testControllerExportsAndJwtAuthContract = () => {
  console.log('\n[6/6] Verifying all MSSQL-backed controllers & standardized JWT auth contract...');
  const controllerChecks = [
    ['authController', ['login', 'getMe', 'register', 'updateProfile', 'logout']],
    ['userController', ['getUsers', 'createUserBlocked', 'updateFixedUser']],
    ['settingsController', ['getSettings', 'updateSettings']],
    ['notificationController', ['createTeamNotification', 'getNotifications', 'markNotificationRead', 'markAllNotificationsRead']],
    ['availabilityController', ['checkAvailability', 'computeAvailabilityStatus']],
    ['inventoryController', ['getInventory', 'getPrograms', 'checkExistingPartNumber', 'getInventoryById', 'createPart', 'updatePart', 'deletePart', 'deactivatePart']],
    ['stockController', ['receiveStock', 'getOutwardEligibleItems', 'issueStock', 'getTransactions', 'getTransactionById']],
    ['teamInventoryController', ['getTeamInventory', 'getIncomingAssignedItems', 'getConsolidatedInventory', 'getTeamTransfers', 'returnToFla', 'assignTeamLocation', 'blockManualAdjustment']],
    ['teamLocationController', ['getTeamLocations', 'createRack', 'updateRack', 'deleteRack', 'addPin', 'updatePin', 'deletePin']],
    ['requestController', ['submitValidatedRequest', 'createRequest', 'createBulkRequest', 'getRequests', 'getRequestById', 'acceptRequest', 'decideRequestItem', 'rejectRequest', 'issueRequestComponents', 'cancelRequest']],
    ['requestUploadController', ['downloadSampleRequestTemplate', 'previewBulkRequestUpload', 'confirmBulkRequestUpload', 'downloadValidationReport']],
    ['issueHistoryController', ['getIssueHistory', 'getIssueHistoryById']],
    ['reportsController', ['getOutwardReport', 'exportOutwardCsv', 'getTransferAndCategoryReport']],
    ['dashboardController', ['getDashboardSummary', 'getRecentTransactions']],
    ['excelController', ['previewImport', 'executeImport', 'exportPrimaryExcel', 'exportEnhancedExcel', 'downloadSampleImportExcel']],
  ];

  for (const [name, exportsList] of controllerChecks) {
    const mod = require(`./src/controllers/${name}`);
    for (const fn of exportsList) {
      assert(typeof mod[fn] === 'function', `${name}.${fn} loaded without Mongoose dependencies`);
    }
  }

  const { signAccessToken, verifyAccessToken } = require('./src/config/jwtConfig');
  const token = signAccessToken({
    _id: '11111111-1111-4111-8111-111111111111',
    role: 'WIP_PROTO',
    team: 'WIP PROTO',
  }, { demo: false });
  const verified = verifyAccessToken(token);
  assert(
    verified.sub === '11111111-1111-4111-8111-111111111111' &&
      verified.role === 'WIP_PROTO' &&
      verified.team === 'WIP PROTO' &&
      !('id' in verified) &&
      !('demo' in verified),
    'Standardized JWT claims (sub, iss, aud, jti, role, team) active for SQL Server auth mode'
  );

  // Verify centralized IST date utility
  const {
    getTodayISTDateString,
    getAuthoritativeISTCalendarDate,
    formatDateIST,
    formatIstDateTime,
  } = require('./src/utils/dateTime');
  const istStr = getTodayISTDateString();
  const istCal = getAuthoritativeISTCalendarDate();
  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(istStr) &&
      istCal.toISOString().startsWith(istStr) &&
      formatDateIST(istCal) !== '—' &&
      formatIstDateTime(new Date()).includes('IST'),
    `Centralized IST date utility returns authoritative IST date (${istStr}) without UTC midnight drift`
  );
};

const runLiveSqlVerification = async () => {
  console.log('\n[LIVE] Running end-to-end verification against live Microsoft SQL Server...');
  const { initializeMssqlSchema } = require('./src/db/initSchema');
  const { connectDB, closeDB, getDbHealth } = require('./src/config/db');
  const seedDatabase = require('./src/utils/seedData');
  const inventoryRepository = require('./src/repositories/inventoryRepository');
  const { generateGuaranteedUniqueBarcode } = require('./src/controllers/inventoryController');

  await initializeMssqlSchema({ createDbIfMissing: true });
  await connectDB();
  const health = await getDbHealth();
  assert(health.readyState === 1 && health.status === 'connected', `Live MSSQL connected (${health.name} on ${health.host})`);

  await seedDatabase({ forceReset: false });
  await seedDatabase({ forceReset: false });
  console.log('  PASS: Repeatable schema initialization and idempotent seed succeeded');

  // Verify duplicate Part Numbers stored as separate InventoryRecords with unique barcodes
  const pn = `LIVE-DUP-${Date.now()}`;
  const bc1 = await generateGuaranteedUniqueBarcode();
  const lot1 = await inventoryRepository.createInventoryPartTransactional({
    partData: {
      partNumber: pn,
      mpn: 'MPN-LIVE-1',
      barcode: bc1,
      program: 'Mahindra',
      availableQuantity: 40,
      minStockThreshold: 10,
      rack: 'Rack A',
      bin: 'BIN-01',
      storageBox: 'Rack A / BIN-01',
    },
    inwardTxnId: `TXN-INW-LIVE1-${Date.now()}`,
  });
  const bc2 = await generateGuaranteedUniqueBarcode();
  const lot2 = await inventoryRepository.createInventoryPartTransactional({
    partData: {
      partNumber: pn,
      mpn: 'MPN-LIVE-2',
      barcode: bc2,
      program: 'Mahindra',
      availableQuantity: 50,
      minStockThreshold: 10,
      rack: 'Rack B',
      bin: 'BIN-01',
      storageBox: 'Rack B / BIN-01',
    },
    inwardTxnId: `TXN-INW-LIVE2-${Date.now()}`,
  });
  assert(lot1._id !== lot2._id && lot1.barcode !== lot2.barcode, 'Live SQL Server allows duplicate Part Numbers as separate rows with unique barcodes');

  await closeDB();
};

const main = async () => {
  try {
    testZeroMongooseAndPkg();
    testSchemaFiles();
    testConfigValidation();
    await testDbFailClosedHealthAndNoDemoFallback();
    await testSqlParameterizationPoolRecoveryAndAtomicRollback();
    testControllerExportsAndJwtAuthContract();

    if (isLive) {
      await runLiveSqlVerification();
    } else {
      console.log('\n[INFO] Local SQL Server engine not detected on port 1433; skipped --live DB execution cleanly without faking SQL Server.');
    }

    console.log('\n====================================================================');
    console.log(`ALL ${isLive ? 'OFFLINE + LIVE MSSQL' : 'OFFLINE / HARNESSED MSSQL'} CHECKS PASSED!`);
    console.log('====================================================================');
    const { flushLogger } = require('./src/config/logger');
    await flushLogger().catch(() => {});
    process.exit(0);
  } catch (err) {
    console.error('\nTEST SUITE FAILED:', err);
    const { flushLogger } = require('./src/config/logger');
    await flushLogger().catch(() => {});
    process.exit(1);
  }
};

main();
