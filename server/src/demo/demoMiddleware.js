const { USER_ROLES, ROLE_TO_TEAM } = require('../config/constants');
const {
  extractBearerToken,
  signAccessToken,
  verifyAccessToken,
} = require('../config/jwtConfig');
const { ensureDemoInitialized } = require('./demoStore');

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
      return res.status(401).json({
        success: false,
        message: 'The user belonging to this token no longer exists in DEMO session.',
      });
    }

    if (!user.active) {
      return res.status(403).json({
        success: false,
        message: 'This demo user account has been deactivated.',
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
      return res.status(401).json({
        success: false,
        message: 'Token role or team claims do not match the authenticated demo account.',
      });
    }

    const { password: _omitted, ...safeUser } = user;
    req.user = safeUser;
    req.auth = decoded;
    next();
  } catch {
    return res.status(401).json({
      success: false,
      message: 'Demo session token is invalid or has expired.',
    });
  }
};

const authorizeDemo = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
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
