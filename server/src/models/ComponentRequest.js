const mongoose = require('mongoose');
const { WIP_TEAMS, REQUEST_STATUSES } = require('../config/constants');

const issueHistoryEntrySchema = new mongoose.Schema(
  {
    transaction: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'StockTransaction',
      required: true,
    },
    transactionId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    issuedByName: {
      type: String,
      default: 'FLA Team',
    },
    issuedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const requestItemSchema = new mongoose.Schema(
  {
    inventoryRecord: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryRecord',
      required: true,
    },
    partNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    mpn: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    trackingId: {
      type: String,
      required: false,
      trim: true,
      uppercase: true,
      default: '',
    },
    barcode: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    program: {
      type: String,
      required: true,
      trim: true,
    },
    rack: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    bin: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    storageBox: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    requestedQuantity: {
      type: Number,
      required: true,
      min: [1, 'Requested quantity must be at least 1'],
    },
    acceptedQuantity: {
      type: Number,
      default: 0,
      min: [0, 'Accepted quantity cannot be negative'],
    },
    issuedQuantity: {
      type: Number,
      default: 0,
      min: [0, 'Issued quantity cannot be negative'],
    },
    flaAvailableAtRequest: {
      type: Number,
      default: null,
    },
    minThresholdAtRequest: {
      type: Number,
      default: null,
    },
    remainingAfterRequest: {
      type: Number,
      default: null,
    },
    thresholdWarning: {
      type: Boolean,
      default: false,
    },
    thresholdWarningMessage: {
      type: String,
      trim: true,
      default: '',
    },
    purpose: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: Object.values(REQUEST_STATUSES),
      default: REQUEST_STATUSES.PENDING,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
    flaRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedByName: {
      type: String,
      default: '',
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    issuedByName: {
      type: String,
      default: '',
    },
    issuedAt: {
      type: Date,
      default: null,
    },
    issueHistory: {
      type: [issueHistoryEntrySchema],
      default: [],
    },
  },
  { _id: true }
);

const componentRequestSchema = new mongoose.Schema(
  {
    requestId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    isBulk: {
      type: Boolean,
      default: false,
      index: true,
    },
    requestSource: {
      type: String,
      enum: ['MANUAL', 'CART', 'FILE_UPLOAD'],
      default: 'MANUAL',
    },
    uploadedFilename: {
      type: String,
      trim: true,
      default: '',
    },
    itemCount: {
      type: Number,
      default: 1,
      min: 1,
    },
    items: {
      type: [requestItemSchema],
      default: [],
    },
    inventoryRecord: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryRecord',
      default: null,
      index: true,
    },
    // Immutable component snapshot fields (for single-item or summary display)
    partNumber: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
      index: true,
    },
    mpn: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
      index: true,
    },
    trackingId: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
      index: true,
    },
    barcode: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    program: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    rack: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    bin: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    storageBox: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    requestingTeam: {
      type: String,
      required: true,
      enum: WIP_TEAMS,
      index: true,
    },
    requestedQuantity: {
      type: Number,
      required: true,
      min: [1, 'Requested quantity must be at least 1'],
    },
    acceptedQuantity: {
      type: Number,
      default: 0,
      min: [0, 'Accepted quantity cannot be negative'],
    },
    issuedQuantity: {
      type: Number,
      default: 0,
      min: [0, 'Issued quantity cannot be negative'],
    },
    requiredDate: {
      type: Date,
      required: [true, 'Required Date is mandatory'],
    },
    purpose: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: Object.values(REQUEST_STATUSES),
      default: REQUEST_STATUSES.PENDING,
      index: true,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
    flaRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    requestedByName: {
      type: String,
      default: 'WIP Team',
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedByName: {
      type: String,
      default: '',
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    issuedByName: {
      type: String,
      default: '',
    },
    issueHistory: {
      type: [issueHistoryEntrySchema],
      default: [],
    },
    requestedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    issuedAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationReason: {
      type: String,
      trim: true,
      default: '',
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    cancelledByName: {
      type: String,
      trim: true,
      default: '',
    },
    cancelledByTeam: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for fast team-filtered & status-filtered queries
componentRequestSchema.index({ requestingTeam: 1, status: 1, requestedAt: -1 });
componentRequestSchema.index({ status: 1, requestedAt: -1 });
componentRequestSchema.index({ inventoryRecord: 1, status: 1 });
componentRequestSchema.index({ 'items.inventoryRecord': 1, status: 1 });
componentRequestSchema.index({ 'items.partNumber': 1 });
componentRequestSchema.index({ 'items.mpn': 1 });

module.exports = mongoose.model('ComponentRequest', componentRequestSchema);
