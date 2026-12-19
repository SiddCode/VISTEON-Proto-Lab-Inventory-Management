const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');
const connectDB = require('./config/db');
const errorHandler = require('./middleware/errorHandler');
const requestLogger = require('./middleware/requestLogger');
const { isDemoMode } = require('./config/runtimeMode');
const { validateJwtConfig } = require('./config/jwtConfig');
const {
  logInfo,
  logWarn,
  logError,
  flushLogger,
  getLoggerDiagnostics,
} = require('./config/logger');

// Load environment variables BEFORE checking runtime mode and security config
dotenv.config();

// Fail fast at startup if required JWT signing secret is missing or invalid
try {
  validateJwtConfig();
} catch (jwtErr) {
  logError('STARTUP', 'JWT configuration validation failed during startup', {
    errorName: jwtErr?.name || 'Error',
    errorMessage: jwtErr?.message || 'Invalid JWT configuration',
  });
  if (require.main === module) {
    flushLogger().finally(() => process.exit(1));
    return;
  }
  throw jwtErr;
}

const DEMO_ACTIVE = isDemoMode();

if (DEMO_ACTIVE) {
  try {
    const { ensureDemoInitialized } = require('./demo/demoStore');
    ensureDemoInitialized();
    logInfo('STARTUP', 'DEMO_MODE=true active — MongoDB connection and seeding disabled (ephemeral in-memory mode)', {
      mode: 'DEMO',
    });
  } catch (demoErr) {
    logError('STARTUP', 'Demo store initialization failed during startup', {
      errorName: demoErr?.name || 'Error',
      errorMessage: demoErr?.message || 'Failed demo store init',
    });
    if (require.main === module) {
      flushLogger().finally(() => process.exit(1));
      return;
    }
    throw demoErr;
  }
} else {
  // Connect to MongoDB (Production / Local DB Mode)
  connectDB().then(async () => {
    // Idempotent initial seed check: ensure default accounts exist without overwriting production data
    try {
      const seedDatabase = require('./utils/seedData');
      await seedDatabase({ forceReset: false });
    } catch (seedErr) {
      logWarn('STARTUP', 'Auto-seed check notice', {
        errorMessage: seedErr?.message || 'Seed check warning',
      });
    }
  }).catch((err) => {
    logError('DATABASE', 'Initial MongoDB connection failure at startup', {
      errorName: err?.name || 'DatabaseError',
      errorMessage: err?.message || 'Database connection failed',
    });
  });
}

const app = express();

// Trust reverse proxy for accurate IP resolution on Render, Heroku, Cloudflare
app.set('trust proxy', 1);

// Configure CORS to support cross-origin requests and preflight safely
const corsOptions = {
  origin: true, // Echo request origin to support credentials and cross-site requests
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'Origin', 'X-Requested-With'],
  exposedHeaders: ['Content-Range', 'X-Content-Range', 'Content-Length', 'Content-Type'],
  optionsSuccessStatus: 200, // Explicit 200 for legacy browser support on preflight
};

app.use(cors(corsOptions));
// Handle preflight OPTIONS requests across all routes
app.options('*', cors(corsOptions));

// Security / Rate limiting for auth routes (skip OPTIONS preflight)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // max 100 requests per window
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // Only count failed attempts to prevent lockout
  skip: (req) => req.method === 'OPTIONS', // Never rate-limit CORS preflight requests
  handler: (req, res) => {
    return res.status(429).json({
      success: false,
      message: 'Too many authentication attempts from this IP, please try again after 15 minutes',
    });
  },
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

if (DEMO_ACTIVE) {
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Visteon-Mode', 'DEMO');
    next();
  });
}

// Centralized request ID, AsyncLocalStorage correlation & HTTP request logger
app.use(requestLogger);

const clientDistPath = path.join(__dirname, '../../client/dist');
const clientIndexPath = path.join(clientDistPath, 'index.html');

// 1. Root Service Health Probe (serves React SPA to browsers when client/dist is built, JSON to API probes)
app.get('/', (req, res) => {
  const wantsHtml = Boolean(req.headers.accept && req.headers.accept.includes('text/html'));
  if (wantsHtml && fs.existsSync(clientIndexPath)) {
    return res.sendFile(clientIndexPath);
  }
  res.status(200).json({
    status: 'ok',
    service: 'Visteon Inventory API',
    mode: DEMO_ACTIVE ? 'DEMO' : 'PRODUCTION',
    ephemeral: DEMO_ACTIVE,
    version: '1.0.0',
    documentation: '/api/health',
    endpoints: {
      health: '/api/health',
      auth: '/api/auth',
      availability: '/api/availability',
      requests: '/api/requests',
      teamInventory: '/api/team-inventory',
      users: '/api/users',
      inventory: '/api/inventory',
      stock: '/api/stock',
      dashboard: '/api/dashboard',
      reports: '/api/reports',
      settings: '/api/settings',
    },
  });
});

// 2. Comprehensive Health Check (GET /api/health)
app.get('/api/health', (req, res) => {
  if (DEMO_ACTIVE) {
    const { ensureDemoInitialized } = require('./demo/demoStore');
    const demoState = ensureDemoInitialized();
    return res.status(200).json({
      status: 'healthy',
      service: 'Visteon Inventory API',
      mode: 'DEMO',
      ephemeral: true,
      persistence: 'ephemeral-in-memory',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      demoInitializedAt: demoState.initializedAt,
      demoLastResetAt: demoState.lastResetAt,
      database: {
        status: 'disabled-demo-mode',
        readyState: 0,
        name: null,
        host: null,
      },
    });
  }

  const readyState = mongoose.connection.readyState;
  const stateMap = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };
  const isConnected = readyState === 1;

  const healthData = {
    status: isConnected ? 'healthy' : 'unhealthy',
    service: 'Visteon Inventory API',
    mode: 'PRODUCTION',
    ephemeral: false,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    database: {
      status: stateMap[readyState] || 'unknown',
      readyState,
      name: mongoose.connection.name || 'visteon_inventory',
      host: mongoose.connection.host || 'unknown',
    },
  };

  res.status(isConnected ? 200 : 503).json(healthData);
});

// Mount modular API routes strictly separated by runtime mode
if (DEMO_ACTIVE) {
  const { mountDemoRoutes } = require('./demo/demoRoutes');
  mountDemoRoutes(app, authLimiter);
} else {
  app.use('/api/auth', authLimiter, require('./routes/auth'));
  app.use('/api/availability', require('./routes/availability'));
  app.use('/api/requests', require('./routes/requests'));
  app.use('/api/team-inventory', require('./routes/teamInventory'));
  app.use('/api/team-locations', require('./routes/teamLocations'));
  app.use('/api/issue-history', require('./routes/issueHistory'));
  app.use('/api/notifications', require('./routes/notifications'));
  app.use('/api/users', require('./routes/users'));
  app.use('/api/inventory', require('./routes/inventory'));
  app.use('/api/stock', require('./routes/stock'));
  app.use('/api/dashboard', require('./routes/dashboard'));
  app.use('/api/reports', require('./routes/reports'));
  app.use('/api/settings', require('./routes/settings'));
  app.use('/api/seed', require('./routes/seed'));
}

// Optional: Serve built frontend if deployed together as a full-stack container
if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
  app.get('*', (req, res, next) => {
    // If request starts with /api, pass to 404 handler
    if (req.originalUrl.startsWith('/api')) {
      return next();
    }
    res.sendFile(clientIndexPath);
  });
}

// 404 handler for unknown API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    message: `API endpoint ${req.originalUrl} not found`,
  });
});

// Centralized error handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;
let httpServer = null;
let isShuttingDown = false;

const gracefulShutdown = async (signal, exitCode = 0) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logInfo('SHUTDOWN', `Initiating graceful server shutdown on ${signal}`, {
    signal,
    exitCode,
  });

  try {
    if (httpServer) {
      await new Promise((resolve) => {
        httpServer.close(() => resolve());
      });
    }
    if (!DEMO_ACTIVE && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
      logInfo('DATABASE', 'MongoDB connection closed cleanly during shutdown');
    }
  } catch (shutdownErr) {
    logError('SHUTDOWN', 'Error encountered while closing resources during shutdown', {
      errorName: shutdownErr?.name || 'Error',
      errorMessage: shutdownErr?.message || 'Shutdown error',
      stack: shutdownErr?.stack,
    });
  } finally {
    await flushLogger();
    process.exit(exitCode);
  }
};

if (require.main === module) {
  httpServer = app.listen(PORT, () => {
    const loggerDiag = getLoggerDiagnostics();
    logInfo('STARTUP', `VisteonInventoryAPI listening on port ${PORT}`, {
      port: Number(PORT),
      mode: DEMO_ACTIVE ? 'DEMO' : 'PRODUCTION',
      nodeEnv: process.env.NODE_ENV || 'development',
      platform: loggerDiag.platform,
      eventSource: loggerDiag.eventSource,
      windowsEventViewerActive: loggerDiag.windowsEventViewerActive,
    });
  });

  process.once('SIGINT', () => gracefulShutdown('SIGINT', 0));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM', 0));
}

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason || 'Unhandled Promise Rejection'));
  logError('ERROR', 'Unhandled Promise Rejection captured', {
    errorName: err.name,
    errorMessage: err.message,
    stack: err.stack,
  });
});

process.on('uncaughtException', (err) => {
  logError('ERROR', 'Uncaught Exception captured', {
    errorName: err?.name || 'Error',
    errorMessage: err?.message || 'Uncaught exception',
    stack: err?.stack,
  });
  if (require.main === module) {
    gracefulShutdown('UNCAUGHT_EXCEPTION', 1);
  }
});

module.exports = app;
