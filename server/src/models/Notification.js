const mongoose = require('mongoose');
const { USER_ROLES, BALANCE_OWNING_TEAMS, READ_NOTIFICATION_TTL_SECONDS } = require('../config/constants');

const notificationSchema = new mongoose.Schema(
  {
    recipientTeam: {
      type: String,
      enum: BALANCE_OWNING_TEAMS ? Array.from(new Set([...USER_ROLES, ...BALANCE_OWNING_TEAMS])) : USER_ROLES,
      required: true,
      index: true,
    },
    recipientTeamLabel: {
      type: String,
      required: true,
      trim: true,
    },
    recipientUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    type: {
      type: String,
      default: 'FLA_ITEM_ASSIGNED',
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
    },
    inventoryRecord: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryRecord',
      default: null,
    },
    itemName: {
      type: String,
      trim: true,
      default: '',
    },
    partNumber: {
      type: String,
      trim: true,
      default: '',
    },
    mpn: {
      type: String,
      trim: true,
      default: '',
    },
    trackingId: {
      type: String,
      trim: true,
      default: '',
    },
    barcode: {
      type: String,
      trim: true,
      default: '',
    },
    program: {
      type: String,
      trim: true,
      default: '',
    },
    poNumber: {
      type: String,
      trim: true,
      default: '',
    },
    quantity: {
      type: Number,
      default: 0,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdByName: {
      type: String,
      trim: true,
      default: 'FLA',
    },
    createdByTeam: {
      type: String,
      trim: true,
      default: 'FLA',
    },
    createdByTeamLabel: {
      type: String,
      trim: true,
      default: 'FLA Central Inventory',
    },
    destinationTeam: {
      type: String,
      trim: true,
      default: '',
    },
    destinationTeamLabel: {
      type: String,
      trim: true,
      default: '',
    },
    supplierName: {
      type: String,
      trim: true,
      default: '',
    },
    supplierLocation: {
      type: String,
      trim: true,
      default: '',
    },
    storageBox: {
      type: String,
      trim: true,
      default: '',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    transferId: {
      type: String,
      trim: true,
      default: '',
    },
    requestId: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    cancellationReason: {
      type: String,
      trim: true,
      default: '',
    },
    transactionId: {
      type: String,
      trim: true,
      default: '',
    },
    transactionDate: {
      type: Date,
      default: null,
    },
    read: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
    readBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    dedupeKey: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
  },
  {
    timestamps: true,
  }
);

notificationSchema.index({ recipientTeam: 1, read: 1, createdAt: -1 });
notificationSchema.index(
  { readAt: 1 },
  {
    expireAfterSeconds: READ_NOTIFICATION_TTL_SECONDS,
    partialFilterExpression: { read: true, readAt: { $type: 'date' } },
  }
);

module.exports = mongoose.model('Notification', notificationSchema);
