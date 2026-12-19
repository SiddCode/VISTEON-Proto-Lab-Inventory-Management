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

  // Mongoose bad ObjectId
  if (err?.name === 'CastError') {
    return res.status(404).json({
      success: false,
      requestId,
      message: `Resource not found with id of ${sanitizeString(String(err.value || ''))}`,
    });
  }

  // Mongoose duplicate key
  if (err?.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    const value = err.keyValue?.[field] ?? '';
    return res.status(400).json({
      success: false,
      requestId,
      message: `Duplicate field value entered: ${field} '${sanitizeString(String(value))}' already exists.`,
      field,
    });
  }

  // Mongoose validation error
  if (err?.name === 'ValidationError') {
    const messages = Object.values(err.errors || {}).map((val) => val.message);
    return res.status(400).json({
      success: false,
      requestId,
      message: messages.join('. '),
      errors: messages,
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
