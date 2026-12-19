const mongoose = require('mongoose');
const { INVENTORY_TEAMS, BALANCE_OWNING_TEAMS } = require('../config/constants');

const locationHistorySchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: ['RECEIVED_PENDING', 'ASSIGNED', 'RELOCATED', 'RACK_RENAMED', 'PIN_RENAMED'],
      required: true,
    },
    fromRack: {
      type: String,
      default: '',
    },
    fromPin: {
      type: String,
      default: '',
    },
    toRack: {
      type: String,
      default: '',
    },
    toPin: {
      type: String,
      default: '',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    changedByName: {
      type: String,
      default: 'System',
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const teamInventorySchema = new mongoose.Schema(
  {
    inventoryRecord: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryRecord',
      required: [true, 'InventoryRecord reference is required'],
      index: true,
    },
    owningTeam: {
      type: String,
      enum: BALANCE_OWNING_TEAMS || INVENTORY_TEAMS,
      required: [true, 'Owning team is required'],
      index: true,
    },
    availableQuantity: {
      type: Number,
      required: true,
      min: [0, 'Team available quantity cannot be negative'],
      default: 0,
    },
    receivedQuantity: {
      type: Number,
      required: true,
      min: [0, 'Received quantity cannot be negative'],
      default: 0,
    },
    lastRequestId: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    lastTransferId: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    assignedLocation: {
      type: String,
      trim: true,
      default: 'Location Pending',
    },
    rack: {
      type: String,
      trim: true,
      default: 'Location Pending',
      index: true,
    },
    pin: {
      type: String,
      trim: true,
      default: 'Location Pending',
      index: true,
    },
    // Legacy compatibility mirror of pin
    bin: {
      type: String,
      trim: true,
      default: 'Location Pending',
    },
    locationStatus: {
      type: String,
      enum: ['LOCATION_PENDING', 'ASSIGNED'],
      default: 'LOCATION_PENDING',
      index: true,
    },
    locationAssignedAt: {
      type: Date,
      default: null,
    },
    locationAssignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    locationAssignedByName: {
      type: String,
      default: '',
    },
    locationHistory: {
      type: [locationHistorySchema],
      default: [],
    },
    receivedDate: {
      type: Date,
      default: Date.now,
    },
    lastTransferredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    active: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate balances for the same component and team
teamInventorySchema.index({ inventoryRecord: 1, owningTeam: 1 }, { unique: true });
teamInventorySchema.index({ owningTeam: 1, availableQuantity: -1 });
teamInventorySchema.index({ owningTeam: 1, locationStatus: 1, rack: 1, pin: 1 });

module.exports = mongoose.model('TeamInventory', teamInventorySchema);
