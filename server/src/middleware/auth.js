const mongoose = require('mongoose');
const User = require('../models/User');
const { USER_ROLES, ROLE_TO_TEAM } = require('../config/constants');
const { extractBearerToken, verifyAccessToken } = require('../config/jwtConfig');

const protect = async (req, res, next) => {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route. No token provided.',
    });
  }

  try {
    const decoded = verifyAccessToken(token, { demo: false });

    if (!mongoose.Types.ObjectId.isValid(decoded.sub)) {
      return res.status(401).json({
        success: false,
        message: 'Token subject is invalid.',
      });
    }

    const user = await User.findById(decoded.sub).select('-password');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'The user belonging to this token no longer exists.',
      });
    }

    if (!user.active) {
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
      return res.status(401).json({
        success: false,
        message: 'Token role or team claims do not match the authenticated account.',
      });
    }

    req.user = user;
    req.auth = decoded;
    next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: 'Token is invalid or has expired.',
    });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `User role '${req.user?.role}' is not authorized to perform this action.`,
      });
    }
    next();
  };
};

module.exports = {
  protect,
  authorize,
};
