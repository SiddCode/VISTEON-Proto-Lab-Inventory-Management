const { logError, sanitizeString } = require('../config/logger');

const errorHandler = (err, req, res, _next) => {
  const statusCode = err?.statusCode || 500;
  const requestId = req?.requestId || null;
  const safePath = sanitizeString(String(req?.path || '/').split('?')[0]);

  logError('ERROR', 'Unhandled API request error', {
    requestId,
    method: req?.method,
    path: safePath,
    statusCode,
    actorId: req?.user ? String(req.user._id || req.user.id || '') : null,
    actorRole: req?.user?.role || 'ANONYMOUS',
    errorName: err?.name || 'Error',
    errorMessage: err?.message || 'Unknown error',
    stack: err?.stack,
  });

  // SQL Server invalid syntax / conversion failed (e.g., malformed UNIQUEIDENTIFIER)
  const sqlNumber = err?.number ?? err?.originalError?.info?.number ?? err?.precedingErrors?.[0]?.number;
  if (sqlNumber === 8169 || err?.name === 'CastError') {
    return res.status(404).json({
      success: false,
      requestId,
      message: `Resource not found with invalid identifier.`,
    });
  }

  // SQL Server unique key / unique index violation (2627, 2601)
  if (sqlNumber === 2627 || sqlNumber === 2601) {
    return res.status(409).json({
      success: false,
      requestId,
      message: 'Duplicate record violates a unique constraint.',
    });
  }

  // SQL Server connection / configuration error
  if (
    err?.name === 'ConnectionError' ||
    err?.name === 'MssqlConfigError' ||
    err?.code === 'ESOCKET' ||
    err?.code === 'ECONNRESET' ||
    err?.code === 'ELOGIN'
  ) {
    return res.status(503).json({
      success: false,
      requestId,
      message: 'Database service is temporarily unavailable. Please verify SQL Server connectivity.',
    });
  }

  // Zod validation error
  if (err?.name === 'ZodError') {
    const messages = (err.errors || []).map((e) => `${e.path.join('.')}: ${e.message}`);
    return res.status(400).json({
      success: false,
      requestId,
      message: messages.join(', '),
      errors: messages,
    });
  }

  const isProd = process.env.NODE_ENV === 'production';
  const safeClientMessage =
    statusCode >= 500 && isProd
      ? 'Internal Server Error'
      : err?.message || 'Internal Server Error';

  return res.status(statusCode).json({
    success: false,
    requestId,
    message: safeClientMessage,
  });
};

module.exports = errorHandler;
