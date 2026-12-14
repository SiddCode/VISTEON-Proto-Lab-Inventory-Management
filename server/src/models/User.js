const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { USER_ROLES, TEAM_NAMES, ROLE_TO_TEAM } = require('../config/constants');

const userSchema = new mongoose.Schema(
  {
    accountKey: {
      type: String,
      enum: USER_ROLES,
      unique: true,
      sparse: true,
    },
    name: {
      type: String,
      required: [true, 'Please enter name'],
      trim: true,
    },
    email: {
      type: String,
      required: [true, 'Please enter email'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email address'],
    },
    password: {
      type: String,
      required: [true, 'Please enter password'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false, // Don't return password in normal queries
    },
    role: {
      type: String,
      enum: USER_ROLES,
      required: true,
    },
    team: {
      type: String,
      enum: TEAM_NAMES,
      required: true,
    },
    active: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

// Ensure team and accountKey remain synchronized with role
userSchema.pre('validate', function (next) {
  if (this.role && ROLE_TO_TEAM[this.role]) {
    this.team = ROLE_TO_TEAM[this.role];
    if (!this.accountKey) {
      this.accountKey = this.role;
    }
  }
  next();
});

// Hash password before saving if modified
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) {
    return next();
  }
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

// Compare password method
userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
