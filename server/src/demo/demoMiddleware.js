const { USER_ROLES, ROLE_TO_TEAM } = require('../config/constants');
const {
  extractBearerToken,
  signAccessToken,
  verifyAccessToken,
} = require('../config/jwtConfig');
const { ensureDemoInitialized } = require('./demoStore');
const { setRequestActorContext, logWarn } = require('../config/logger');

const generateDemoToken = (userOrId) => {
  if (userOrId && typeof userOrId === 'object') {
    return signAccessToken(userOrId, { demo: true });
  }
  const store = ensureDemoInitialized();
  const user = store.users.find((u) => String(u._id) === String(userOrId));
  if (!user) {
    throw new Error('Cannot sign demo JWT token: user not found.');
  }
  return signAccessToken(user, { demo: true });
};

const protectDemo = (req, res, next) => {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    logWarn('AUTH', 'Demo authentication failed: Missing bearer token', {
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
    const decoded = verifyAccessToken(token, { demo: true });
    const store = ensureDemoInitialized();
    const user = store.users.find((u) => String(u._id) === String(decoded.sub));

    if (!user) {
      logWarn('AUTH', 'Demo authentication failed: Subject user not found', {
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
      logWarn('AUTH', 'Demo authentication failed: Account deactivated', {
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
      return res.status(403).json({
        success: false,
        message: 'This account is not assigned to a valid VISTEON team role.',
      });
    }

    const authoritativeTeam = user.team || ROLE_TO_TEAM[user.role];
    if (decoded.role !== user.role || (decoded.team && decoded.team !== authoritativeTeam)) {
      logWarn('AUTH', 'Demo authentication failed: Role or team claim mismatch', {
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

    const { password: _omitted, ...safeUser } = user;
    req.user = safeUser;
    req.auth = decoded;
    setRequestActorContext(safeUser);
    next();
  } catch (err) {
    logWarn('AUTH', 'Demo authentication failed: Invalid or expired JWT', {
      method: req.method,
      path: req.path,
      reason: err?.name || 'INVALID_JWT',
    });
    return res.status(401).json({
      success: false,
      message: 'Session token is invalid or has expired.',
    });
  }
};

const authorizeDemo = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    logWarn('AUTH', 'Demo authorization denied for route', {
      method: req.method,
      path: req.path,
      actorId: req.user ? String(req.user._id || '') : null,
      role: req.user?.role || 'ANONYMOUS',
      requiredRoles: roles,
    });
    return res.status(403).json({
      success: false,
      message: `User role '${req.user?.role || 'UNKNOWN'}' is not authorized to perform this action.`,
    });
  }
  next();
};

module.exports = {
  generateDemoToken,
  protectDemo,
  authorizeDemo,
};
