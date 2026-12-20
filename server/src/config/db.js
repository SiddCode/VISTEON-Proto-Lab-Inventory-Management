const crypto = require('crypto');
const sql = require('mssql');
const { logInfo, logWarn, logError } = require('./logger');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const newUuid = () => crypto.randomUUID().toLowerCase();

const isValidUuid = (val) => typeof val === 'string' && UUID_REGEX.test(val.trim());

const parseBoolEnv = (val, defaultVal) => {
  if (val === undefined || val === null || String(val).trim() === '') return defaultVal;
  return String(val).trim().toLowerCase() === 'true';
};

const getMssqlConfig = () => {
  const rawServer = String(process.env.MSSQL_SERVER || '').trim();
  const slashIdx = rawServer.indexOf('\\');
  const server = slashIdx > 0 ? rawServer.slice(0, slashIdx).trim() : rawServer;
  const parsedInstance = slashIdx > 0 ? rawServer.slice(slashIdx + 1).trim() : '';

  const database = String(process.env.MSSQL_DATABASE || '').trim();
  const user = String(process.env.MSSQL_USER || '').trim();
  const password = process.env.MSSQL_PASSWORD !== undefined ? String(process.env.MSSQL_PASSWORD) : '';
  const hasExplicitPort = Boolean(String(process.env.MSSQL_PORT || '').trim());
  const portNum = Number.parseInt(process.env.MSSQL_PORT || '1433', 10);
  const instanceName = String(process.env.MSSQL_INSTANCE_NAME || parsedInstance || '').trim();

  const missing = [];
  if (!server) missing.push('MSSQL_SERVER');
  if (!database) missing.push('MSSQL_DATABASE');
  if (!user) missing.push('MSSQL_USER');
  if (!password) missing.push('MSSQL_PASSWORD');

  if (missing.length > 0) {
    const err = new Error(
      `Missing required Microsoft SQL Server environment configuration: ${missing.join(', ')}. Configure server/.env (see server/.env.example).`
    );
    err.name = 'MssqlConfigError';
    err.code = 'MSSQL_CONFIG_MISSING';
    err.missingKeys = missing;
    throw err;
  }

  const encrypt = parseBoolEnv(process.env.MSSQL_ENCRYPT, false);
  const trustServerCertificate = parseBoolEnv(process.env.MSSQL_TRUST_SERVER_CERTIFICATE, true);

  const config = {
    server,
    ...(instanceName && !hasExplicitPort
      ? {}
      : { port: Number.isFinite(portNum) && portNum > 0 ? portNum : 1433 }),
    database,
    user,
    password,
    connectionTimeout: Number.parseInt(process.env.MSSQL_CONNECTION_TIMEOUT || '15000', 10) || 15000,
    requestTimeout: Number.parseInt(process.env.MSSQL_REQUEST_TIMEOUT || '30000', 10) || 30000,
    pool: {
      max: Number.parseInt(process.env.MSSQL_POOL_MAX || '10', 10) || 10,
      min: Number.parseInt(process.env.MSSQL_POOL_MIN || '1', 10) || 1,
      idleTimeoutMillis: 30000,
    },
    options: {
      encrypt,
      trustServerCertificate,
      enableArithAbort: true,
      ...(instanceName ? { instanceName } : {}),
    },
  };

  return config;
};

let poolInstance = null;
let connectingPromise = null;
let lastDbError = null;
let isConnectedFlag = false;

const closeBrokenPool = async () => {
  const existing = poolInstance;
  poolInstance = null;
  isConnectedFlag = false;
  if (existing) {
    try {
      await existing.close();
    } catch {
      // Ignore close error on broken pool
    }
  }
};

const connectDB = async () => {
  if (poolInstance && poolInstance.connected) {
    isConnectedFlag = true;
    return poolInstance;
  }

  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    const config = getMssqlConfig();
    const pool = new sql.ConnectionPool(config);

    pool.on('error', (err) => {
      lastDbError = err;
      isConnectedFlag = false;
      logError('DATABASE', 'MSSQL connection pool runtime error', {
        errorName: err?.name || 'SqlError',
        errorMessage: err?.message || 'Pool error',
        server: config.server,
        database: config.database,
      });
    });

    try {
      await pool.connect();
      poolInstance = pool;
      isConnectedFlag = true;
      lastDbError = null;
      logInfo('DATABASE', 'MSSQL connection pool established', {
        server: config.server,
        port: config.port,
        database: config.database,
        encrypt: Boolean(config.options.encrypt),
      });
      return pool;
    } catch (err) {
      lastDbError = err;
      isConnectedFlag = false;
      try {
        await pool.close();
      } catch {
        // ignore cleanup error
      }
      logError('DATABASE', 'MSSQL connection failure', {
        errorName: err?.name || 'ConnectionError',
        errorMessage: err?.message || 'Unable to connect to Microsoft SQL Server',
        code: err?.code || null,
        server: config.server,
        port: config.port,
        database: config.database,
      });
      throw err;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
};

const getPool = async () => {
  if (poolInstance && poolInstance.connected) {
    isConnectedFlag = true;
    return poolInstance;
  }
  await closeBrokenPool();
  return connectDB();
};

const isDbConnected = () => Boolean(poolInstance && poolInstance.connected && isConnectedFlag);

const closeDB = async () => {
  const existing = poolInstance;
  poolInstance = null;
  connectingPromise = null;
  isConnectedFlag = false;
  if (existing) {
    await existing.close();
    logInfo('DATABASE', 'MSSQL connection pool closed cleanly');
  }
};

const getDbHealth = async () => {
  let meta = { server: null, port: null, database: null };
  try {
    const cfg = getMssqlConfig();
    meta = { server: cfg.server, port: cfg.port, database: cfg.database };
  } catch (cfgErr) {
    return {
      status: 'misconfigured',
      readyState: 0,
      name: process.env.MSSQL_DATABASE || null,
      host: process.env.MSSQL_SERVER || null,
      error: cfgErr.message,
    };
  }

  try {
    const pool = await getPool();
    await pool.request().query('SELECT 1 AS ok');
    return {
      status: 'connected',
      readyState: 1,
      name: meta.database,
      host: `${meta.server}:${meta.port}`,
    };
  } catch (err) {
    lastDbError = err;
    isConnectedFlag = false;
    return {
      status: 'disconnected',
      readyState: 0,
      name: meta.database,
      host: `${meta.server}:${meta.port}`,
      error: err?.message || 'SQL Server unreachable',
    };
  }
};

const bindParams = (request, params = {}) => {
  if (!params || typeof params !== 'object') return request;
  for (const [key, entry] of Object.entries(params)) {
    if (entry && typeof entry === 'object' && !(entry instanceof Date) && !Buffer.isBuffer(entry) && 'type' in entry) {
      request.input(key, entry.type, entry.value === undefined ? null : entry.value);
    } else if (entry instanceof Date) {
      request.input(key, sql.DateTime2(3), Number.isNaN(entry.getTime()) ? null : entry);
    } else if (typeof entry === 'boolean') {
      request.input(key, sql.Bit, entry ? 1 : 0);
    } else if (typeof entry === 'number') {
      if (Number.isInteger(entry)) {
        request.input(key, sql.Int, entry);
      } else {
        request.input(key, sql.Float, entry);
      }
    } else if (entry === undefined || entry === null) {
      request.input(key, sql.NVarChar(sql.MAX), null);
    } else {
      request.input(key, sql.NVarChar(sql.MAX), String(entry));
    }
  }
  return request;
};

const executeQuery = async (sqlText, params = {}, transaction = null) => {
  try {
    if (transaction) {
      const req = new sql.Request(transaction);
      bindParams(req, params);
      return await req.query(sqlText);
    }
    const pool = await getPool();
    const req = pool.request();
    bindParams(req, params);
    return await req.query(sqlText);
  } catch (err) {
    // Recover broken pool state cleanly when SQL Server resets/restarts
    if (
      err?.code === 'ECONNRESET' ||
      err?.code === 'ENOTOPEN' ||
      err?.code === 'ECONNCLOSED' ||
      err?.name === 'ConnectionError'
    ) {
      logWarn('DATABASE', 'MSSQL connection interrupted; resetting pool for recovery', {
        errorCode: err?.code || null,
        errorMessage: err?.message || 'Connection interrupted',
      });
      await closeBrokenPool();
    }
    throw err;
  }
};

const executeTransaction = async (fn, isolationLevel = sql.ISOLATION_LEVEL.READ_COMMITTED) => {
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  let begun = false;
  let completed = false;

  try {
    await transaction.begin(isolationLevel);
    begun = true;
    const result = await fn(transaction);
    await transaction.commit();
    completed = true;
    return result;
  } catch (err) {
    if (begun && !completed) {
      try {
        await transaction.rollback();
      } catch (rbErr) {
        logWarn('DATABASE', 'MSSQL transaction rollback warning', {
          errorMessage: rbErr?.message || 'Rollback warning',
        });
      }
    }
    throw err;
  }
};

const isUniqueConstraintError = (err) => {
  const num = err?.number ?? err?.originalError?.info?.number ?? err?.precedingErrors?.[0]?.number;
  return num === 2627 || num === 2601;
};

module.exports = {
  sql,
  newUuid,
  isValidUuid,
  getMssqlConfig,
  connectDB,
  getPool,
  closeDB,
  isDbConnected,
  getDbHealth,
  executeQuery,
  executeTransaction,
  isUniqueConstraintError,
  getLastDbError: () => lastDbError,
};
