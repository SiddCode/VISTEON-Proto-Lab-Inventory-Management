const teamInventoryRepository = require('../repositories/teamInventoryRepository');
const teamLocationRepository = require('../repositories/teamLocationRepository');
const stockTransactionRepository = require('../repositories/stockTransactionRepository');
const {
  BALANCE_OWNING_TEAMS,
  WIP_ROLES,
  TRANSACTION_TYPES,
} = require('../config/constants');
const { executeAtomicTeamTransfer } = require('../utils/atomicTransfer');

// Compute aggregate stock totals across all team inventories from SQL Server
const getTeamInventoryTotals = async () => teamInventoryRepository.getTeamInventoryTotals();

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

    if (effectiveTeam && effectiveTeam !== 'ALL' && !BALANCE_OWNING_TEAMS.includes(effectiveTeam)) {
      return res.status(400).json({
        success: false,
        message: `Invalid inventory team '${effectiveTeam}'.`,
      });
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const [{ items, totalItems, summary, distinctRacks, distinctPins }, activeTeamLocations] = await Promise.all([
      teamInventoryRepository.findTeamInventory({
        effectiveTeam,
        isWip,
        q,
        program,
        rack,
        pin,
        locationStatus,
        includeZero: includeZero === 'true',
        page: pageNum,
        limit: limitNum,
      }),
      effectiveTeam && effectiveTeam !== 'ALL'
        ? teamLocationRepository.findRacks({ owningTeam: effectiveTeam, includeInactive: false })
        : Promise.resolve([]),
    ]);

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

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const [{ items, totalItems }, { totals, consolidatedTotalUnits }] = await Promise.all([
      teamInventoryRepository.findConsolidatedInventory({
        q,
        program,
        page: pageNum,
        limit: limitNum,
      }),
      getTeamInventoryTotals(),
    ]);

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
    if (effectiveTeam && effectiveTeam !== 'ALL' && !WIP_ROLES.includes(effectiveTeam)) {
      return res.status(400).json({ success: false, message: `Invalid destination team '${effectiveTeam}'.` });
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const { items, totalItems } = await teamInventoryRepository.findIncomingAssigned({
      effectiveTeam,
      q,
      page: pageNum,
      limit: limitNum,
    });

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

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const { transactions, totalItems } = await stockTransactionRepository.findTeamTransfers({
      isWip,
      role,
      type,
      team,
      q,
      page: pageNum,
      limit: limitNum,
    });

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
    const balance = await teamInventoryRepository.findBalanceByIdPopulated(req.params.id);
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
    const rackConfig = await teamLocationRepository.findRackByTeamAndName(
      balance.owningTeam,
      cleanRack.toUpperCase()
    );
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

    const updatedBalance = await teamInventoryRepository.assignBalanceLocationTransactional({
      balanceId: balance._id,
      rackName: rackConfig.name,
      pinCode: pinConfig.code,
      remarks,
      wasPending,
      fromRack,
      fromPin,
      inventoryRecordId: balance.inventoryRecord?._id || balance.inventoryRecord,
      owningTeam: balance.owningTeam,
      user: req.user,
    });

    res.json({
      success: true,
      message: `${wasPending ? 'Assigned' : 'Relocated'} ${balance.inventoryRecord?.partNumber || 'component'} in ${balance.owningTeam} to ${rackConfig.name} / ${pinConfig.code}.`,
      balance: updatedBalance,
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
