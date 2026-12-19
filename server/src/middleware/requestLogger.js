const crypto = require('node:crypto');
const { requestContextStorage, safeLog, sanitizeString } = require('../config/logger');

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9\-_.]{8,64}$/;

/**
 * Generates or validates an incoming correlation Request ID without trusting arbitrary control chars.
 */
const resolveRequestId = (req) => {
  const incoming = req.headers['x-request-id'];
  if (typeof incoming === 'string' && SAFE_REQUEST_ID_RE.test(incoming.trim())) {
    return incoming.trim();
  }
  return crypto.randomUUID();
};

/**
 * Extracts only the route path (never query parameters, tokens, search terms, bodies, or cookies).
 */
const resolveSafeRoutePath = (req) => {
  const raw = req.path || '/';
  return sanitizeString(raw.split('?')[0]);
};

/**
 * Excludes noisy health checks and static frontend asset requests from standard 2xx/3xx access logs.
 */
const isNoisySuccessRequest = (safePath, statusCode) => {
  if (statusCode >= 400) return false;
  if (safePath === '/api/health' || safePath === '/favicon.ico') return true;
  if (!safePath.startsWith('/api') && (safePath === '/' || safePath.startsWith('/assets/'))) {
    return true;
  }
  return false;
};

/**
 * Centralized Express HTTP request logging & Request ID correlation middleware.
 * - Attaches req.requestId and X-Request-Id header
 * - Propagates request context via AsyncLocalStorage
 * - Logs final status, millisecond duration, method, path, and authenticated role
 */
const requestLogger = (req, res, next) => {
  const requestId = resolveRequestId(req);
  const startNs = process.hrtime.bigint();
  const safePath = resolveSafeRoutePath(req);

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const store = {
    requestId,
    actorId: req.user ? String(req.user._id || req.user.id || '') : undefined,
    actorRole: req.user?.role || undefined,
  };

  requestContextStorage.run(store, () => {
    res.on('finish', () => {
      try {
        const statusCode = res.statusCode || 200;
        if (isNoisySuccessRequest(safePath, statusCode)) {
          return;
        }

        const durationMs = Number((process.hrtime.bigint() - startNs) / 1000000n);
        const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info';
        const role = req.user?.role || store.actorRole || 'ANONYMOUS';
        const actorId = req.user?._id || req.user?.id || store.actorId || null;

        safeLog(level, 'HTTP', `${req.method} ${safePath} ${statusCode}`, {
          requestId,
          method: req.method,
          path: safePath,
          statusCode,
          durationMs,
          role,
          actorId: actorId ? String(actorId) : null,
          contentType: res.getHeader('content-type') || 'none',
        });
      } catch {
        // Logging failures must never affect completed HTTP responses
      }
    });

    next();
  });
};

module.exports = requestLogger;
