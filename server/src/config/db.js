const mongoose = require('mongoose');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { logInfo, logWarn, logError } = require('./logger');

let mongodProcess = null;
let listenersAttached = false;

const attachDatabaseLifecycleListeners = () => {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('connected', () => {
    logInfo('DATABASE', 'MongoDB connection established', {
      host: mongoose.connection.host || 'unknown',
      database: mongoose.connection.name || 'unknown',
    });
  });

  mongoose.connection.on('disconnected', () => {
    logWarn('DATABASE', 'MongoDB disconnected', {
      host: mongoose.connection.host || 'unknown',
      database: mongoose.connection.name || 'unknown',
    });
  });

  mongoose.connection.on('reconnected', () => {
    logInfo('DATABASE', 'MongoDB connection re-established', {
      host: mongoose.connection.host || 'unknown',
      database: mongoose.connection.name || 'unknown',
    });
  });

  mongoose.connection.on('error', (err) => {
    logError('DATABASE', 'MongoDB runtime connection error', {
      errorName: err?.name || 'MongoError',
      errorMessage: err?.message || 'Database error',
    });
  });
};

const startLocalMongodIfInstalled = async () => {
  const binaryPath = 'C:\\Program Files\\MongoDB\\Server\\8.3\\bin\\mongod.exe';
  const dbPath = path.resolve(__dirname, '../../data/db');

  if (fs.existsSync(binaryPath)) {
    if (!fs.existsSync(dbPath)) {
      fs.mkdirSync(dbPath, { recursive: true });
    }
    logInfo('DATABASE', 'Attempting to auto-start local mongod service', { dbPath });
    try {
      mongodProcess = spawn(binaryPath, ['--dbpath', dbPath, '--port', '27017', '--bind_ip', '127.0.0.1'], {
        detached: false,
        stdio: 'ignore',
      });
      mongodProcess.unref();
      await new Promise((res) => setTimeout(res, 2000));
      logInfo('DATABASE', 'Local mongod process started');
    } catch (err) {
      logWarn('DATABASE', 'Could not auto-start local mongod', {
        errorMessage: err?.message || 'Spawn failed',
      });
    }
  }
};

const connectDB = async () => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visteon_inventory';
  attachDatabaseLifecycleListeners();

  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
    });
    return conn;
  } catch (err) {
    logWarn('DATABASE', 'Direct MongoDB connection failed; attempting local fallback if installed', {
      errorMessage: err?.message || 'Connection failed',
    });
    await startLocalMongodIfInstalled();
    try {
      const conn = await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 5000,
      });
      return conn;
    } catch (retryErr) {
      logError('DATABASE', 'MongoDB connection failure after retry', {
        errorName: retryErr?.name || 'MongooseError',
        errorMessage: retryErr?.message || 'Connection failed',
      });
      throw retryErr;
    }
  }
};

process.on('exit', () => {
  if (mongodProcess && !mongodProcess.killed) {
    try {
      mongodProcess.kill();
    } catch {
      // ignore
    }
  }
});

module.exports = connectDB;
