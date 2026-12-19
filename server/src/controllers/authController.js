const mongoose = require('mongoose');
const User = require('../models/User');
const { USER_ROLES, ROLE_TO_TEAM } = require('../config/constants');
const { signAccessToken } = require('../config/jwtConfig');
const { logInfo, logWarn, logError, setRequestActorContext } = require('../config/logger');

const generateToken = (user) => signAccessToken(user, { demo: false });

// @desc    Auth user & get token
// @route   POST /api/auth/login
// @access  Public
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    const cleanEmail = email ? String(email).toLowerCase().trim() : '';

    // 1. Validate required fields
    if (!cleanEmail || !password) {
      logWarn('AUTH', 'Login rejected: missing email or password', { reason: 'MISSING_CREDENTIALS' });
      return res.status(400).json({
        success: false,
        message: 'Please provide email and password',
      });
    }

    // 2. Check MongoDB connection state before querying
    if (mongoose.connection.readyState !== 1) {
      logError('DATABASE', 'Login rejected: database unavailable', {
        readyState: mongoose.connection.readyState,
      });
      return res.status(503).json({
        success: false,
        message: 'Database service is temporarily unavailable. Please try again shortly.',
      });
    }

    // 3. Query user by email
    const user = await User.findOne({ email: cleanEmail }).select('+password');

    if (!user) {
      logWarn('AUTH', 'Login failed: user not found', { email: cleanEmail, reason: 'USER_NOT_FOUND' });
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials. User not found.',
      });
    }

    // 4. Verify account active state & valid fixed team role
    if (!user.active) {
      logWarn('AUTH', 'Login failed: account deactivated', {
        actorId: String(user._id),
        role: user.role,
        email: cleanEmail,
        reason: 'ACCOUNT_DEACTIVATED',
      });
      return res.status(403).json({
        success: false,
        message: 'This account has been deactivated. Please contact administrator.',
      });
    }

    if (!USER_ROLES.includes(user.role)) {
      logWarn('AUTH', 'Login failed: invalid team role', {
        actorId: String(user._id),
        email: cleanEmail,
        reason: 'INVALID_TEAM_ROLE',
      });
      return res.status(403).json({
        success: false,
        message: 'This account does not belong to one of the 5 authorized VISTEON teams.',
      });
    }

    // 5. Verify password hash
    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      logWarn('AUTH', 'Login failed: incorrect password', {
        actorId: String(user._id),
        role: user.role,
        email: cleanEmail,
        reason: 'INVALID_PASSWORD',
      });
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    // 6. Generate standardised signed JWT token
    const token = generateToken(user);
    const resolvedTeam = user.team || ROLE_TO_TEAM[user.role];

    setRequestActorContext({ _id: user._id, role: user.role, team: resolvedTeam });
    logInfo('AUTH', 'User authenticated successfully', {
      actorId: String(user._id),
      role: user.role,
      team: resolvedTeam,
      email: cleanEmail,
    });

    // Explicitly guarantee application/json response header
    res.setHeader('Content-Type', 'application/json');

    return res.status(200).json({
      success: true,
      token,
      user: {
        id: user._id,
        accountKey: user.accountKey || user.role,
        name: user.name,
        email: user.email,
        role: user.role,
        team: resolvedTeam,
      },
    });
  } catch (err) {
    logError('AUTH', 'Unexpected exception during login', {
      errorName: err?.name || 'Error',
      errorMessage: err?.message || 'Auth exception',
      stack: err?.stack,
    });
    return res.status(500).json({
      success: false,
      message: 'An unexpected server error occurred during authentication. Please try again.',
      error: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  }
};

// @desc    Get current logged in user
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res, next) => {
  try {
    const user = req.user || (await User.findById(req.user?.id || req.user?._id));
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User session not found',
      });
    }

    res.json({
      success: true,
      user: {
        id: user._id,
        accountKey: user.accountKey || user.role,
        name: user.name,
        email: user.email,
        role: user.role,
        team: user.team || ROLE_TO_TEAM[user.role],
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Public/arbitrary registration is disabled (only 5 fixed accounts managed by ADMIN)
// @route   POST /api/auth/register
// @access  Private/Admin (blocked)
const register = async (req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Arbitrary user registration is disabled. Only the 5 fixed accounts (ADMIN, FLA, WIP PROTO, WIP VIPRA, WIP WARRANTY) are permitted.',
  });
};

// @desc    Update password / profile (never allows changing role or team)
// @route   PUT /api/auth/profile
// @access  Private
const updateProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (req.body.role || req.body.team || req.body.accountKey) {
      return res.status(403).json({
        success: false,
        message: 'Users are not permitted to change their assigned role or team.',
      });
    }

    if (req.body.name) {
      user.name = req.body.name;
    }

    if (req.body.newPassword) {
      if (!req.body.currentPassword) {
        return res.status(400).json({ success: false, message: 'Current password is required to change password' });
      }
      const isMatch = await user.matchPassword(req.body.currentPassword);
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Incorrect current password' });
      }
      user.password = req.body.newPassword;
    }

    await user.save();

    res.json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: user._id,
        accountKey: user.accountKey || user.role,
        name: user.name,
        email: user.email,
        role: user.role,
        team: user.team || ROLE_TO_TEAM[user.role],
      },
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  login,
  getMe,
  register,
  updateProfile,
};
