const TeamInventory = require('../models/TeamInventory');
const TeamStorageLocation = require('../models/TeamStorageLocation');
const InventoryRecord = require('../models/InventoryRecord');
const StockTransaction = require('../models/StockTransaction');
const {
  INVENTORY_TEAMS,
  BALANCE_OWNING_TEAMS,
  INVENTORY_TEAM_LABELS,
  WIP_ROLES,
  TRANSACTION_TYPES,
} = require('../config/constants');
const { executeAtomicTeamTransfer } = require('../utils/atomicTransfer');

// Compute aggregate stock totals across all 4 team inventories from MongoDB
const getTeamInventoryTotals = async () => {
  const agg = await TeamInventory.aggregate([
    { $match: { active: true } },
    {
      $group: {
        _id: '$owningTeam',
        totalUnits: { $sum: '$availableQuantity' },
        skuCount: {
          $sum: { $cond: [{ $gt: ['$availableQuantity', 0] }, 1, 0] },
        },
        recordCount: { $sum: 1 },
      },
    },
  ]);

  const totals = {
    FLA: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.FLA },
    WIP_PROTO: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_PROTO },
    WIP_VIPRA: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_VIPRA },
    WIP_WARRANTY: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_WARRANTY },
    FG_STORE: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.FG_STORE },
  };

  agg.forEach((row) => {
    if (totals[row._id]) {
      totals[row._id].totalUnits = row.totalUnits;
      totals[row._id].skuCount = row.skuCount;
      totals[row._id].recordCount = row.recordCount;
    }
  });

  const consolidatedTotalUnits =
    totals.FLA.totalUnits +
    totals.WIP_PROTO.totalUnits +
    totals.WIP_VIPRA.totalUnits +
    totals.WIP_WARRANTY.totalUnits +
    totals.FG_STORE.totalUnits;

  return { totals, consolidatedTotalUnits };
};

// @desc    Get team-specific inventory balances (WIP strictly locked to own team; FLA/ADMIN can view all 4)
// @route   GET /api/team-inventory
// @access  Private (All 5 accounts)
const getTeamInventory = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);

    const {
      team = isWip ? role : 'ALL',
      q = '',
      program = 'ALL',
      rack = 'ALL',
      pin = 'ALL',
      locationStatus = 'ALL',
      includeZero = 'false',
      page = 1,
      limit = 10,
    } = req.query;

    // Security enforcement: WIP teams can NEVER query another team's inventory
    const effectiveTeam = isWip ? role : team;

    const query = { active: true };
    if (effectiveTeam && effectiveTeam !== 'ALL') {
      if (!BALANCE_OWNING_TEAMS.includes(effectiveTeam)) {
        return res.status(400).json({
          success: false,
          message: `Invalid inventory team '${effectiveTeam}'.`,
        });
      }
      query.owningTeam = effectiveTeam;
    }

    if (includeZero !== 'true' && (isWip || effectiveTeam !== 'FLA')) {
      query.availableQuantity = { $gt: 0 };
    }

    if (locationStatus && locationStatus !== 'ALL') {
      query.locationStatus = locationStatus;
    }

    if (rack && rack !== 'ALL') {
      query.rack = new RegExp(`^${rack.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }

    if (pin && pin !== 'ALL') {
      query.pin = new RegExp(`^${pin.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }

    // Filter master component fields when search or program filter is applied
    if ((q && q.trim()) || (program && program !== 'ALL')) {
      const masterQuery = { active: true };
      if (program && program !== 'ALL') {
        masterQuery.program = program;
      }
      if (q && q.trim()) {
        const searchRegex = new RegExp(q.trim(), 'i');
        masterQuery.$or = [
          { partNumber: searchRegex },
          { mpn: searchRegex },
          { trackingId: searchRegex },
          { barcode: searchRegex },
          { poNumber: searchRegex },
        ];
      }
      const matchingMasterIds = await InventoryRecord.find(masterQuery, '_id').lean();
      query.inventoryRecord = { $in: matchingMasterIds.map((m) => m._id) };
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const baseTeamFilter = {
      active: true,
      availableQuantity: { $gt: 0 },
      ...(effectiveTeam && effectiveTeam !== 'ALL' ? { owningTeam: effectiveTeam } : {}),
    };
    const pinBaseFilter = {
      ...baseTeamFilter,
      ...(rack && rack !== 'ALL'
        ? { rack: new RegExp(`^${rack.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
        : {}),
    };

    const [items, totalItems, teamAgg, distinctRacks, distinctPins, activeTeamLocations] = await Promise.all([
      TeamInventory.find(query)
        .sort(
          effectiveTeam === 'FLA'
            ? { receivedDate: -1, _id: -1 }
            : { locationStatus: 1, updatedAt: -1, _id: -1 }
        )
        .skip(skip)
        .limit(limitNum)
        .populate(
          'inventoryRecord',
          'partNumber mpn trackingId barcode program poNumber trackingMode minStockThreshold rack bin storageBox'
        )
        .populate('lastTransferredBy', 'name team')
        .populate('locationAssignedBy', 'name team')
        .lean(),
      TeamInventory.countDocuments(query),
      TeamInventory.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalUnits: { $sum: '$availableQuantity' },
            activeSkus: { $sum: { $cond: [{ $gt: ['$availableQuantity', 0] }, 1, 0] } },
            pendingLocations: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$availableQuantity', 0] },
                      { $eq: ['$locationStatus', 'LOCATION_PENDING'] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      TeamInventory.distinct('rack', baseTeamFilter),
      TeamInventory.distinct('pin', pinBaseFilter),
      TeamStorageLocation.find({ owningTeam: effectiveTeam, active: true }, 'name').lean(),
    ]);

    const summary = {
      totalUnits: teamAgg.length > 0 ? teamAgg[0].totalUnits : 0,
      activeSkus: teamAgg.length > 0 ? teamAgg[0].activeSkus : 0,
      pendingLocations: teamAgg.length > 0 ? teamAgg[0].pendingLocations : 0,
    };

    const activeConfigRackNames = activeTeamLocations.map((l) => l.name).filter(Boolean);
    const mergedTeamRacksMap = new Map();
    for (const rName of [...activeConfigRackNames, ...distinctRacks.filter((r) => r && r !== 'Location Pending')]) {
      const key = String(rName).trim().toUpperCase();
      if (!mergedTeamRacksMap.has(key)) mergedTeamRacksMap.set(key, rName);
    }

    const responsePayload = {
      success: true,
      owningTeam: effectiveTeam,
      items,
      summary,
      filters: {
        availableRacks: Array.from(mergedTeamRacksMap.values()).sort(),
        availablePins: distinctPins.filter((p) => p && p !== 'Location Pending').sort(),
      },
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    };

    // Only ADMIN & FLA receive consolidated cross-team stock totals
    if (!isWip) {
      const { totals, consolidatedTotalUnits } = await getTeamInventoryTotals();
      responsePayload.teamTotals = totals;
      responsePayload.consolidatedTotalUnits = consolidatedTotalUnits;
    }

    res.json(responsePayload);
  } catch (err) {
    next(err);
  }
};

// @desc    Get consolidated cross-team inventory matrix per component (ADMIN & FLA only)
// @route   GET /api/team-inventory/consolidated
// @access  Private (ADMIN, FLA)
const getConsolidatedInventory = async (req, res, next) => {
  try {
    const { q = '', program = 'ALL', page = 1, limit = 10 } = req.query;

    const masterQuery = { active: true };
    if (program && program !== 'ALL') {
      masterQuery.program = program;
    }
    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      masterQuery.$or = [
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { trackingId: searchRegex },
        { barcode: searchRegex },
        { supplierName: searchRegex },
        { supplierLocation: searchRegex },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const [records, totalItems, { totals, consolidatedTotalUnits }] = await Promise.all([
      InventoryRecord.find(
        masterQuery,
        '_id partNumber mpn trackingId barcode program trackingMode availableQuantity minStockThreshold rack bin storageBox lastInwardDate'
      )
        .sort({ lastInwardDate: -1, _id: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryRecord.countDocuments(masterQuery),
      getTeamInventoryTotals(),
    ]);

    const recordIds = records.map((r) => r._id);
    const balances = await TeamInventory.find({
      inventoryRecord: { $in: recordIds },
      active: true,
    }).lean();

    const balanceMap = new Map();
    balances.forEach((b) => {
      const idStr = String(b.inventoryRecord);
      if (!balanceMap.has(idStr)) {
        balanceMap.set(idStr, { FLA: 0, WIP_PROTO: 0, WIP_VIPRA: 0, WIP_WARRANTY: 0, FG_STORE: 0 });
      }
      balanceMap.get(idStr)[b.owningTeam] = b.availableQuantity || 0;
    });

    const items = records.map((r) => {
      const b = balanceMap.get(String(r._id)) || {
        FLA: r.availableQuantity || 0,
        WIP_PROTO: 0,
        WIP_VIPRA: 0,
        WIP_WARRANTY: 0,
        FG_STORE: 0,
      };
      const totalConsolidated = b.FLA + b.WIP_PROTO + b.WIP_VIPRA + b.WIP_WARRANTY + (b.FG_STORE || 0);
      return {
        ...r,
        flaCentral: b.FLA,
        wipProto: b.WIP_PROTO,
        wipVipra: b.WIP_VIPRA,
        wipWarranty: b.WIP_WARRANTY,
        fgStore: b.FG_STORE || 0,
        totalConsolidated,
      };
    });

    res.json({
      success: true,
      items,
      teamTotals: totals,
      consolidatedTotalUnits,
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get incoming items registered by FLA for a WIP team (awaiting FLA Request/Issue; NOT physical team stock)
// @route   GET /api/team-inventory/incoming
// @access  Private (All 5 roles; WIP strictly locked to own team)
const getIncomingAssignedItems = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { team = isWip ? role : 'ALL', q = '', page = 1, limit = 10 } = req.query;

    const effectiveTeam = isWip ? role : team;
    const query = { active: true, availableQuantity: { $gt: 0 } };
    if (effectiveTeam && effectiveTeam !== 'ALL') {
      if (!WIP_ROLES.includes(effectiveTeam)) {
        return res.status(400).json({ success: false, message: `Invalid destination team '${effectiveTeam}'.` });
      }
      query.destinationTeam = effectiveTeam;
    } else {
      query.destinationTeam = { $in: WIP_ROLES };
    }

    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      query.$or = [
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { trackingId: searchRegex },
        { barcode: searchRegex },
        { poNumber: searchRegex },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const [items, totalItems] = await Promise.all([
      InventoryRecord.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limitNum)
        .populate('createdBy', 'name role team')
        .lean(),
      InventoryRecord.countDocuments(query),
    ]);

    res.json({
      success: true,
      owningTeam: effectiveTeam,
      items,
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get team transfer & receipt history (WIP sees only own team; FLA/ADMIN see all transfers)
// @route   GET /api/team-inventory/transfers
// @access  Private (All 5 accounts)
const getTeamTransfers = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { type = 'ALL', team = 'ALL', q = '', page = 1, limit = 10 } = req.query;

    const INWARD_TYPES = [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN];
    const OUTWARD_TYPES = [TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN];
    const query = {};

    if (isWip) {
      if (type === 'INWARD' || type === TRANSACTION_TYPES.TRANSFER_IN) {
        query.type = { $in: INWARD_TYPES };
        query.destinationTeam = role;
      } else if (type === 'OUTWARD' || type === TRANSACTION_TYPES.TEAM_RETURN) {
        query.type = { $in: OUTWARD_TYPES };
        query.sourceTeam = role;
      } else {
        query.$or = [
          { type: { $in: INWARD_TYPES }, destinationTeam: role },
          { type: { $in: OUTWARD_TYPES }, sourceTeam: role },
        ];
      }
    } else {
      if (type === 'INWARD' || type === TRANSACTION_TYPES.TRANSFER_IN) {
        query.type = { $in: INWARD_TYPES };
      } else if (type === 'OUTWARD' || type === TRANSACTION_TYPES.TEAM_RETURN) {
        query.type = { $in: OUTWARD_TYPES };
      } else if (type !== 'ALL') {
        query.type = type;
      } else {
        query.type = {
          $in: [...INWARD_TYPES, ...OUTWARD_TYPES],
        };
      }

      if (team !== 'ALL') {
        query.$or = [{ sourceTeam: team }, { destinationTeam: team }];
      }
    }

    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      const searchCond = [
        { transferId: searchRegex },
        { transactionId: searchRegex },
        { requestId: searchRegex },
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { trackingId: searchRegex },
        { barcode: searchRegex },
        { supplierName: searchRegex },
        { supplierLocation: searchRegex },
      ];
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchCond }];
        delete query.$or;
      } else {
        query.$or = searchCond;
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const [rawTransactions, totalItems] = await Promise.all([
      StockTransaction.find(query)
        .sort({ transactionDate: -1, _id: -1 })
        .skip(skip)
        .limit(limitNum)
        .populate('processedBy', 'name team')
        .lean(),
      StockTransaction.countDocuments(query),
    ]);

    const transactions = rawTransactions.map((t) => ({
      ...t,
      rawType: t.type,
      displayType: INWARD_TYPES.includes(t.type) ? 'INWARD' : 'OUTWARD',
      type: INWARD_TYPES.includes(t.type) ? 'INWARD' : 'OUTWARD',
    }));

    res.json({
      success: true,
      transactions,
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Return unused components from a WIP team's inventory back to FLA Central Inventory
// @route   POST /api/team-inventory/return
// @access  Private (WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const returnToFla = async (req, res, next) => {
  try {
    const role = req.user.role;
    if (!WIP_ROLES.includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Only WIP teams (WIP PROTO, WIP VIPRA, WIP WARRANTY) can return components to FLA.',
      });
    }

    const { inventoryRecordId, returnQuantity, remarks } = req.body || {};

    if (!inventoryRecordId || returnQuantity === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Component ID and Return Quantity are required.',
      });
    }

    const parsedQty = Number(returnQuantity);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
      return res.status(400).json({
        success: false,
        message: 'Return quantity must be a positive whole number greater than zero.',
      });
    }

    let transferResult;
    try {
      transferResult = await executeAtomicTeamTransfer({
        inventoryRecordId,
        sourceTeam: role,
        destinationTeam: 'FLA',
        quantity: parsedQty,
        user: req.user,
        remarks: remarks ? String(remarks).trim() : `Unused stock returned by ${req.user.team || role}`,
      });
    } catch (transferErr) {
      if (transferErr.statusCode) {
        return res.status(transferErr.statusCode).json({
          success: false,
          message: transferErr.message,
          availableQuantity: transferErr.availableQuantity,
        });
      }
      throw transferErr;
    }

    res.status(200).json({
      success: true,
      message: `Successfully returned ${parsedQty} units of ${transferResult.masterRecord.partNumber} back to FLA Central Inventory (${transferResult.transferId}).`,
      transferId: transferResult.transferId,
      sourceBalance: transferResult.sourceBalance,
      destinationBalance: transferResult.destinationBalance,
      returnTransaction: transferResult.sourceTransaction,
      flaInwardTransaction: transferResult.destinationTransaction,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Assign or relocate physical Rack & Pin for a team's inventory balance
// @route   PATCH /api/team-inventory/:id/assign-location
// @access  Private (Owning Team or ADMIN; NEVER overwrites FLA InventoryRecord rack/bin for WIP teams)
const assignTeamLocation = async (req, res, next) => {
  try {
    const balance = await TeamInventory.findById(req.params.id).populate(
      'inventoryRecord',
      'partNumber mpn trackingId barcode program'
    );
    if (!balance || !balance.active) {
      return res.status(404).json({
        success: false,
        message: 'Team inventory balance record not found.',
      });
    }

    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);

    // Authorization check: only owning team (or ADMIN) can assign/relocate its inventory location
    if (isWip && balance.owningTeam !== role) {
      return res.status(403).json({
        success: false,
        message: `Access denied. ${role} cannot assign or modify locations for ${balance.owningTeam}.`,
      });
    }
    if (role === 'FLA' && balance.owningTeam !== 'FLA') {
      return res.status(403).json({
        success: false,
        message: `Access denied. FLA cannot assign ${balance.owningTeam} physical Rack/Pin locations. ${balance.owningTeam} must assign its own location.`,
      });
    }

    const { rack, pin, remarks = '' } = req.body || {};
    const cleanRack = rack ? String(rack).trim() : '';
    const cleanPin = pin ? String(pin).trim() : '';
    const subUnitLabel = balance.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';

    if (
      !cleanRack ||
      !cleanPin ||
      cleanRack.toUpperCase() === 'LOCATION PENDING' ||
      cleanPin.toUpperCase() === 'LOCATION PENDING'
    ) {
      return res.status(400).json({
        success: false,
        message: `Both an active Rack and ${subUnitLabel} configured for your team are mandatory.`,
      });
    }

    // Strictly validate Rack & Pin/Bin belong to THIS balance's owningTeam and are ACTIVE
    const rackConfig = await TeamStorageLocation.findOne({
      owningTeam: balance.owningTeam,
      normalizedName: cleanRack.toUpperCase(),
    });
    if (!rackConfig) {
      return res.status(400).json({
        success: false,
        message: `Rack '${cleanRack}' does not belong to ${balance.owningTeam} storage configuration.`,
      });
    }
    if (!rackConfig.active) {
      return res.status(400).json({
        success: false,
        message: `Rack '${rackConfig.name}' is disabled in ${balance.owningTeam} storage configuration and cannot accept components.`,
      });
    }

    const pinConfig = (rackConfig.pins || []).find(
      (p) => p.normalizedCode === cleanPin.toUpperCase()
    );
    if (!pinConfig) {
      return res.status(400).json({
        success: false,
        message: `${subUnitLabel} '${cleanPin}' does not exist under Rack '${rackConfig.name}' for ${balance.owningTeam}.`,
      });
    }
    if (!pinConfig.active) {
      return res.status(400).json({
        success: false,
        message: `${subUnitLabel} '${pinConfig.code}' under '${rackConfig.name}' is disabled and cannot accept components.`,
      });
    }

    const fromRack = balance.rack || 'Location Pending';
    const fromPin = balance.pin || 'Location Pending';
    const wasPending = balance.locationStatus !== 'ASSIGNED';
    const now = new Date();

    balance.rack = rackConfig.name;
    balance.pin = pinConfig.code;
    balance.bin = pinConfig.code;
    balance.assignedLocation = `${rackConfig.name} / ${pinConfig.code}`;
    balance.locationStatus = 'ASSIGNED';
    balance.locationAssignedAt = now;
    balance.locationAssignedBy = req.user._id;
    balance.locationAssignedByName = req.user.name;

    balance.locationHistory.push({
      action: wasPending ? 'ASSIGNED' : 'RELOCATED',
      fromRack,
      fromPin,
      toRack: rackConfig.name,
      toPin: pinConfig.code,
      remarks: String(remarks || '').trim(),
      changedBy: req.user._id,
      changedByName: req.user.name,
      changedAt: now,
    });

    await balance.save();

    // Update destination Rack & Pin on existing issue records for this team balance
    // WITHOUT altering original issue timestamp, quantity, or issuer identity.
    await StockTransaction.updateMany(
      {
        inventoryRecord: balance.inventoryRecord?._id || balance.inventoryRecord,
        destinationTeam: balance.owningTeam,
        type: { $in: [TRANSACTION_TYPES.TRANSFER_IN, TRANSACTION_TYPES.OUTWARD] },
      },
      {
        $set: {
          destinationBalance: balance._id,
          destinationRack: rackConfig.name,
          destinationPin: pinConfig.code,
          destinationLocationStatus: 'ASSIGNED',
        },
      }
    );

    res.json({
      success: true,
      message: `${wasPending ? 'Assigned' : 'Relocated'} ${balance.inventoryRecord?.partNumber || 'component'} in ${balance.owningTeam} to ${rackConfig.name} / ${pinConfig.code}.`,
      balance,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Explicitly block manual modifications to team inventory quantities
// @route   PATCH/DELETE /api/team-inventory/:id
// @access  Blocked
const blockManualAdjustment = async (req, res) => {
  return res.status(403).json({
    success: false,
    message:
      'Manual adjustment of team inventory balances is prohibited. Use Request Window (FLA Issue) or Return to FLA workflows.',
  });
};

module.exports = {
  getTeamInventory,
  getIncomingAssignedItems,
  getConsolidatedInventory,
  getTeamTransfers,
  returnToFla,
  assignTeamLocation,
  blockManualAdjustment,
  getTeamInventoryTotals,
};
