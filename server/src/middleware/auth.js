const userRepo = require('../repositories/userRepository');
const { isValidUuid } = require('../config/db');
const { USER_ROLES, ROLE_TO_TEAM } = require('../config/constants');
const { extractBearerToken, verifyAccessToken } = require('../config/jwtConfig');
const { setRequestActorContext, logWarn } = require('../config/logger');

const protect = async (req, res, next) => {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    logWarn('AUTH', 'Authentication failed: Missing bearer token', {
      method: req.method,
      path: req.path,
      reason: 'MISSING_TOKEN',
    });
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route. No token provided.',
    });
  }

  try {
    const decoded = verifyAccessToken(token, { demo: false });

    if (!isValidUuid(decoded.sub)) {
      logWarn('AUTH', 'Authentication failed: Invalid subject claim', {
        method: req.method,
        path: req.path,
        reason: 'INVALID_SUB',
      });
      return res.status(401).json({
        success: false,
        message: 'Token subject is invalid.',
      });
    }

    const user = await userRepo.findById(decoded.sub, { includePassword: false });

    if (!user) {
      logWarn('AUTH', 'Authentication failed: Subject user not found', {
        method: req.method,
        path: req.path,
        reason: 'USER_NOT_FOUND',
      });
      return res.status(401).json({
        success: false,
        message: 'The user belonging to this token no longer exists.',
      });
    }

    if (!user.active) {
      logWarn('AUTH', 'Authentication failed: Deactivated user account', {
        method: req.method,
        path: req.path,
        actorId: String(user._id),
        role: user.role,
        reason: 'ACCOUNT_INACTIVE',
      });
      return res.status(403).json({
        success: false,
        message: 'This user account has been deactivated.',
      });
    }

    if (!USER_ROLES.includes(user.role)) {
      logWarn('AUTH', 'Authentication failed: Unrecognized team role', {
        method: req.method,
        path: req.path,
        actorId: String(user._id),
        reason: 'INVALID_ROLE',
      });
      return res.status(403).json({
        success: false,
        message: 'This account is not assigned to a valid VISTEON team role.',
      });
    }

    const authoritativeTeam = user.team || ROLE_TO_TEAM[user.role];
    if (decoded.role !== user.role || (decoded.team && decoded.team !== authoritativeTeam)) {
      logWarn('AUTH', 'Authentication failed: Role or team claim mismatch', {
        method: req.method,
        path: req.path,
        actorId: String(user._id),
        reason: 'CLAIM_MISMATCH',
      });
      return res.status(401).json({
        success: false,
        message: 'Token role or team claims do not match the authenticated account.',
      });
    }

    req.user = user;
    req.auth = decoded;
    setRequestActorContext(user);
    next();
  } catch (err) {
    logWarn('AUTH', 'Authentication failed: Invalid or expired JWT', {
      method: req.method,
      path: req.path,
      reason: err?.name || 'INVALID_JWT',
    });
    return res.status(401).json({
      success: false,
      message: 'Token is invalid or has expired.',
    });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      logWarn('AUTH', 'Authorization denied for route', {
        method: req.method,
        path: req.path,
        actorId: req.user ? String(req.user._id || req.user.id || '') : null,
        role: req.user?.role || 'ANONYMOUS',
        requiredRoles: roles,
      });
      return res.status(403).json({
        success: false,
        message: `User role '${req.user ? req.user.role : 'unknown'}' is not authorized to access this route`,
      });
    }
    next();
  };
};

module.exports = { protect, authorize };
