const mongoose = require('mongoose');
const { INVENTORY_TEAMS } = require('../config/constants');

const pinSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: [true, 'Pin code/number is required'],
      trim: true,
    },
    normalizedCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    active: {
      type: Boolean,
      default: true,
    },
  },
  {
    _id: true,
    timestamps: true,
  }
);

const teamStorageLocationSchema = new mongoose.Schema(
  {
    owningTeam: {
      type: String,
      enum: INVENTORY_TEAMS,
      required: [true, 'Owning team is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Rack name is required'],
      trim: true,
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    pins: {
      type: [pinSchema],
      default: [],
    },
    active: {
      type: Boolean,
      default: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Strictly prevent duplicate Rack names within the same team
teamStorageLocationSchema.index({ owningTeam: 1, normalizedName: 1 }, { unique: true });

teamStorageLocationSchema.pre('validate', function (next) {
  if (this.name) {
    this.name = String(this.name).trim();
    this.normalizedName = this.name.toUpperCase();
  }
  if (Array.isArray(this.pins)) {
    const seen = new Set();
    for (const p of this.pins) {
      if (p.code) {
        p.code = String(p.code).trim();
        p.normalizedCode = p.code.toUpperCase();
        if (seen.has(p.normalizedCode)) {
          return next(new Error(`Duplicate Pin '${p.code}' within Rack '${this.name}'.`));
        }
        seen.add(p.normalizedCode);
      }
    }
  }
  next();
});

module.exports = mongoose.model('TeamStorageLocation', teamStorageLocationSchema);
