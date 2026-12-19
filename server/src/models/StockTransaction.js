const mongoose = require('mongoose');
const { TRANSACTION_TYPES } = require('../config/constants');

const stockTransactionSchema = new mongoose.Schema(
  {
    transactionId: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    type: {
      type: String,
      enum: Object.values(TRANSACTION_TYPES),
      required: true,
      index: true,
    },
    inventoryRecord: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryRecord',
      required: true,
      index: true,
    },
    // Immutable snapshot fields at time of transaction
    partNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    mpn: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    trackingId: {
      type: String,
      required: false,
      trim: true,
      uppercase: true,
      default: '',
      index: true,
    },
    barcode: {
      type: String,
      trim: true,
      uppercase: true,
      index: true,
    },
    program: {
      type: String,
      required: true,
      index: true,
    },
    rack: {
      type: String,
      trim: true,
      uppercase: true,
      default: 'RACK-01',
    },
    bin: {
      type: String,
      trim: true,
      uppercase: true,
      default: 'BIN-01',
    },
    storageBox: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, 'Quantity must be at least 1'],
    },
    previousQuantity: {
      type: Number,
      default: null,
    },
    newQuantity: {
      type: Number,
      default: null,
    },
    transactionDate: {
      type: Date,
      default: Date.now,
      index: true,
    },
    recipient: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    referenceNumber: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    processedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    processedByName: {
      type: String,
      default: 'System',
    },
    // Optional reference when outward transaction originates from ComponentRequest
    requestId: {
      type: String,
      trim: true,
      uppercase: true,
      index: true,
      default: '',
    },
    componentRequest: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ComponentRequest',
      index: true,
      default: null,
    },
    requestingTeam: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    // Inter-team transfer & audit fields
    transferId: {
      type: String,
      trim: true,
      uppercase: true,
      index: true,
      default: '',
    },
    sourceTeam: {
      type: String,
      trim: true,
      uppercase: true,
      index: true,
      default: '',
    },
    destinationTeam: {
      type: String,
      trim: true,
      uppercase: true,
      index: true,
      default: '',
    },
    linkedTransactionId: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },
    // Immutable team-issue stock & destination snapshots
    previousTeamStock: {
      type: Number,
      default: null,
    },
    totalStockAfterIssue: {
      type: Number,
      default: null,
    },
    purpose: {
      type: String,
      trim: true,
      default: '',
    },
    destinationBalance: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TeamInventory',
      default: null,
      index: true,
    },
    destinationRack: {
      type: String,
      trim: true,
      default: 'Location Pending',
    },
    destinationPin: {
      type: String,
      trim: true,
      default: 'Location Pending',
    },
    destinationLocationStatus: {
      type: String,
      enum: ['LOCATION_PENDING', 'ASSIGNED'],
      default: 'LOCATION_PENDING',
    },
    poNumber: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
      index: true,
    },
    supplierName: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    supplierDetails: {
      type: String,
      trim: true,
      default: '',
    },
    supplierLocation: {
      type: String,
      trim: true,
      default: '',
    },
    idempotencyKey: {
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

stockTransactionSchema.index({ type: 1, transactionDate: -1 });
stockTransactionSchema.index({ type: 1, program: 1 });
stockTransactionSchema.index({ transferId: 1, type: 1 });
stockTransactionSchema.index({ sourceTeam: 1, destinationTeam: 1, transactionDate: -1 });
stockTransactionSchema.index({ type: 1, destinationTeam: 1, transactionDate: -1 });

module.exports = mongoose.model('StockTransaction', stockTransactionSchema);
