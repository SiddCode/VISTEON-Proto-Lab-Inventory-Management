const winston = require('winston');
const { AsyncLocalStorage } = require('node:async_hooks');
const { LEVEL, MESSAGE, SPLAT } = require('triple-beam');

const EVENT_SOURCE = process.env.WINDOWS_EVENT_SOURCE || 'VisteonInventoryAPI';
const SERVICE_NAME = 'VisteonInventoryAPI';

// AsyncLocalStorage tracks per-request correlation ID and actor identity safely across async awaits
const requestContextStorage = new AsyncLocalStorage();

// Keys that must NEVER appear in logs regardless of depth or casing
const SENSITIVE_KEY_PATTERN =
  /^(password|passwordhash|newpassword|currentpassword|confirmpassword|token|accesstoken|refreshtoken|jwt|jwtsecret|demojwtsecret|secret|cookie|cookies|authorization|authheader|mongodb_uri|mongodburi|connectionstring|uri|apikey|api_key|encryptionkey|encryption_key|sessionsecret|session_secret|pass|pwd|secretkey)$/i;

const MAX_STRING_LEN = 1000;
const MAX_DEPTH = 6;

/**
 * Strips CR/LF and ASCII control characters to prevent log injection.
 * Redacts connection URIs and Bearer credentials if embedded inside arbitrary strings.
 */
const sanitizeString = (val) => {
  if (typeof val !== 'string') return val;
  let cleaned = val
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Redact embedded MongoDB URIs or Bearer tokens
  cleaned = cleaned.replace(/mongodb(?:\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_DB_URI]');
  cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]');

  if (cleaned.length > MAX_STRING_LEN) {
    cleaned = `${cleaned.slice(0, MAX_STRING_LEN)}...[truncated]`;
  }
  return cleaned;
};

/**
 * Recursively sanitizes metadata and strips sensitive credentials before logging.
 */
const sanitizeMeta = (value, depth = 0, seen = new WeakSet()) => {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();

  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    if (depth >= MAX_DEPTH) return '[MaxDepth]';
    seen.add(value);

    // Handle custom object IDs with toHexString cleanly
    if (typeof value.toHexString === 'function') {
      return value.toHexString();
    }

    if (value instanceof Error) {
      return {
        name: sanitizeString(value.name),
        message: sanitizeString(value.message),
        stack: typeof value.stack === 'string' ? sanitizeString(value.stack) : undefined,
      };
    }

    if (Array.isArray(value)) {
      return value.slice(0, 50).map((item) => sanitizeMeta(item, depth + 1, seen));
    }

    const sanitized = {};
    for (const [key, rawVal] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key) || /password|secret|cookie|token|authorization/i.test(key)) {
        sanitized[key] = '[REDACTED]';
      } else {
        sanitized[key] = sanitizeMeta(rawVal, depth + 1, seen);
      }
    }
    return sanitized;
  }

  return String(value);
};

/**
 * Attach request correlation context (requestId, actorId, actorRole) automatically when available.
 */
const attachContextFormat = winston.format((info) => {
  const ctx = requestContextStorage.getStore();
  if (ctx) {
    if (!info.requestId && ctx.requestId) info.requestId = ctx.requestId;
    if (!info.actorId && ctx.actorId) info.actorId = ctx.actorId;
    if (!info.actorRole && ctx.actorRole) info.actorRole = ctx.actorRole;
  }

  info.service = SERVICE_NAME;
  info.eventSource = EVENT_SOURCE;
  info.category = sanitizeString(info.category || 'APPLICATION').toUpperCase();
  info.message = sanitizeString(String(info.message || ''));

  // Sanitize remaining custom metadata keys on info
  const reserved = new Set(['level', 'message', 'timestamp', 'service', 'eventSource', 'category', LEVEL, MESSAGE, SPLAT]);
  for (const key of Object.keys(info)) {
    if (reserved.has(key)) continue;
    if (SENSITIVE_KEY_PATTERN.test(key) || /password|secret|cookie|token|authorization/i.test(key)) {
      info[key] = '[REDACTED]';
    } else {
      info[key] = sanitizeMeta(info[key]);
    }
  }

  return info;
});

/**
 * Structured JSON format for stdout/stderr (Console transport on Linux, Render & Windows).
 */
const consoleJsonFormat = winston.format.combine(
  winston.format.timestamp(),
  attachContextFormat(),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

/**
 * Filter & formatter for Windows Event Viewer transport:
 * - Excludes noisy successful 2xx/3xx HTTP access chatter to avoid flooding Event Viewer,
 *   while forwarding 4xx/5xx HTTP failures and ALL application/business/error/startup/DB/auth events.
 * - Populates `info.meta` expected by winston-winlog4 so Event Viewer captures structured metadata.
 */
const winlogFilterAndFormat = winston.format((info) => {
  const category = String(info.category || 'APPLICATION').toUpperCase();
  const level = String(info.level || 'info').toLowerCase();

  // Keep Console JSON for high-volume 2xx/3xx HTTP access logs; send WARN/ERROR HTTP + all App events to Event Viewer
  if (category === 'HTTP' && level === 'info') {
    return false;
  }

  const metaPayload = {};
  const excluded = new Set(['level', 'message', 'meta', 'service', 'eventSource', LEVEL, MESSAGE, SPLAT]);
  for (const [k, v] of Object.entries(info)) {
    if (!excluded.has(k) && v !== undefined) {
      metaPayload[k] = v;
    }
  }

  info.meta = metaPayload;
  return info;
});

let winlogTransport = null;
let winlogAvailable = false;

const isWindowsEventLogEnabled = () =>
  process.platform === 'win32' &&
  process.env.FORCE_LINUX_LOGGING !== 'true' &&
  process.env.DISABLE_WINDOWS_EVENT_LOG !== 'true' &&
  process.env.NODE_ENV !== 'test';

const createConsoleTransport = () =>
  new winston.transports.Console({
    level: process.env.LOG_LEVEL || 'info',
    stderrLevels: ['error'],
    silent: process.env.SILENT_LOGS === 'true',
    format: consoleJsonFormat,
    handleExceptions: false,
    handleRejections: false,
  });

const createWinlogTransportIfSupported = () => {
  if (!isWindowsEventLogEnabled()) {
    return null;
  }

  try {
    // Dynamically require optional Windows-only dependency so Linux/Render never fails if omitted
    const winlogModule = require('winston-winlog4');
    const WinlogTransport = winlogModule?.default || winlogModule;
    if (typeof WinlogTransport !== 'function') {
      return null;
    }

    const transport = new WinlogTransport({
      source: EVENT_SOURCE,
      level: process.env.WINDOWS_EVENT_LOG_LEVEL || 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        attachContextFormat(),
        winlogFilterAndFormat()
      ),
    });

    // Ensure synchronous startup logs can write immediately without waiting on constructor microtask
    if (!transport.logger) {
      try {
        const eventlogMod = require('@matteogheza/node-eventlog');
        const EventLogCtor = eventlogMod?.EventLog || eventlogMod?.default?.EventLog;
        if (typeof EventLogCtor === 'function') {
          transport.logger = new EventLogCtor(EVENT_SOURCE);
        }
      } catch {
        // Ignore; winston-winlog4 microtask or fallback handles unavailable native binding
      }
    }

    // Wrap transport.log safely so any Event Viewer permission/runtime error never crashes the server
    const originalLog = transport.log.bind(transport);
    transport.log = (info, callback) => {
      const done = typeof callback === 'function' ? callback : () => {};
      try {
        return originalLog(info, (err) => {
          if (err) {
            winlogAvailable = false;
          }
          // Always invoke callback without error so Winston pipeline stays healthy
          done();
        });
      } catch {
        winlogAvailable = false;
        done();
      }
    };

    transport.on('error', () => {
      winlogAvailable = false;
    });

    winlogAvailable = true;
    return transport;
  } catch {
    winlogAvailable = false;
    return null;
  }
};

winlogTransport = createWinlogTransportIfSupported();

const transports = [createConsoleTransport()];
if (winlogTransport) {
  transports.push(winlogTransport);
}

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  levels: {
    error: 0,
    warn: 1,
    info: 2,
    debug: 3,
  },
  exitOnError: false,
  transports,
});

logger.on('error', () => {
  // Guarantee logger internal errors never crash API operations
});

/**
 * Updates the active request's AsyncLocalStorage context (e.g., after JWT authentication).
 */
const setRequestActorContext = (actor) => {
  const store = requestContextStorage.getStore();
  if (!store || !actor) return;
  if (actor._id || actor.id) store.actorId = String(actor._id || actor.id);
  if (actor.role) store.actorRole = sanitizeString(String(actor.role));
  if (actor.team) store.actorTeam = sanitizeString(String(actor.team));
};

const getRequestContext = () => requestContextStorage.getStore() || {};

/**
 * Safely logs structured events without ever letting logging throw into callers.
 */
const safeLog = (level, category, message, meta = {}) => {
  try {
    const cleanMeta = sanitizeMeta(meta && typeof meta === 'object' ? meta : { detail: meta });
    logger.log({
      level,
      category: sanitizeString(category || 'APPLICATION').toUpperCase(),
      message: sanitizeString(message),
      ...cleanMeta,
    });
  } catch {
    // Non-fatal by design
  }
};

/**
 * Flush transports gracefully during shutdown (bounded timeout so shutdown never hangs).
 */
const flushLogger = (timeoutMs = 1500) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      logger.on('finish', finish);
      logger.end();
    } catch {
      finish();
    }
  });

/**
 * Diagnostic helper for tests & startup summaries (never includes secrets).
 */
const getLoggerDiagnostics = () => ({
  service: SERVICE_NAME,
  eventSource: EVENT_SOURCE,
  platform: process.platform,
  linuxConsoleOnly: !isWindowsEventLogEnabled(),
  windowsEventViewerActive: Boolean(winlogTransport && winlogAvailable),
  transportCount: logger.transports.length,
});

module.exports = {
  logger,
  EVENT_SOURCE,
  SERVICE_NAME,
  requestContextStorage,
  setRequestActorContext,
  getRequestContext,
  sanitizeString,
  sanitizeMeta,
  safeLog,
  flushLogger,
  getLoggerDiagnostics,
  logInfo: (category, message, meta) => safeLog('info', category, message, meta),
  logWarn: (category, message, meta) => safeLog('warn', category, message, meta),
  logError: (category, message, meta) => safeLog('error', category, message, meta),
};
