const jwt = require('jsonwebtoken');
const { USER_ROLES } = require('../config/constants');
const { getJwtSecret } = require('../config/jwtConfig');
const { ensureDemoInitialized } = require('./demoStore');

const getDemoJwtSecret = () => getJwtSecret({ demo: true });

const generateDemoToken = (id) =>
  jwt.sign({ id, demo: true }, getDemoJwtSecret(), {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });

const protectDemo = (req, res, next) => {
  const authHeader = req.headers.authorization;
  const token =
    authHeader && authHeader.startsWith('Bearer') ? authHeader.split(' ')[1] : null;

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route. No token provided.',
    });
  }

  try {
    const decoded = jwt.verify(token, getDemoJwtSecret());
    const store = ensureDemoInitialized();
    const user = store.users.find((u) => String(u._id) === String(decoded.id));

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

    const { password: _omitted, ...safeUser } = user;
    req.user = safeUser;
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
