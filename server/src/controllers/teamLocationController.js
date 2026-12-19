const TeamStorageLocation = require('../models/TeamStorageLocation');
const TeamInventory = require('../models/TeamInventory');
const StockTransaction = require('../models/StockTransaction');
const {
  INVENTORY_TEAMS,
  WIP_ROLES,
  TEAM_DISPLAY_TO_KEY,
  TRANSACTION_TYPES,
} = require('../config/constants');
const { logInfo } = require('../config/logger');

/**
 * Enforces strict team storage location authorization:
 * - WIP_PROTO / WIP_VIPRA / WIP_WARRANTY: read ONLY own active racks (`403` on cross-team query); write forbidden (`403`)
 * - FLA: read ONLY active FLA racks (`403` on cross-team query); write forbidden (`403`)
 * - ADMIN: full read & write across all 4 teams (FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
 */
const resolveLocationTeamScope = (req, requestedTeam, { isWrite = false } = {}) => {
  const role = req.user?.role;
  const normalizedReq = requestedTeam
    ? TEAM_DISPLAY_TO_KEY[String(requestedTeam).trim()] || String(requestedTeam).trim().toUpperCase()
    : null;

  if (isWrite) {
    if (role !== 'ADMIN') {
      const err = new Error(
        'Access denied. Only ADMIN can create, rename, activate, deactivate, or delete Rack configurations.'
      );
      err.statusCode = 403;
      throw err;
    }
    const targetTeam = normalizedReq || 'FLA';
    if (!INVENTORY_TEAMS.includes(targetTeam)) {
      const err = new Error(`Invalid inventory team '${targetTeam}'.`);
      err.statusCode = 400;
      throw err;
    }
    return targetTeam;
  }

  if (role === 'ADMIN') {
    const targetTeam = normalizedReq || 'FLA';
    if (!INVENTORY_TEAMS.includes(targetTeam)) {
      const err = new Error(`Invalid inventory team '${targetTeam}'.`);
      err.statusCode = 400;
      throw err;
    }
    return targetTeam;
  }

  // Non-ADMIN (FLA or WIP_*) can ONLY read their own team's active racks
  const expectedOwnTeam = WIP_ROLES.includes(role) ? role : role === 'FLA' ? 'FLA' : null;
  if (!expectedOwnTeam) {
    const err = new Error('Access denied.');
    err.statusCode = 403;
    throw err;
  }
  if (normalizedReq && normalizedReq !== expectedOwnTeam) {
    const err = new Error(
      `Access denied. ${expectedOwnTeam} can only view active ${expectedOwnTeam} storage racks.`
    );
    err.statusCode = 403;
    throw err;
  }
  return expectedOwnTeam;
};

// Helper: count active components stored per (rackUpper, pinUpper) for one team
const getOccupancyMaps = async (owningTeam) => {
  const balances = await TeamInventory.find(
    { owningTeam, active: true, availableQuantity: { $gt: 0 }, locationStatus: 'ASSIGNED' },
    'rack pin availableQuantity'
  ).lean();

  const rackCounts = new Map();
  const pinCounts = new Map();

  for (const b of balances) {
    const rKey = (b.rack || '').trim().toUpperCase();
    const pKey = (b.pin || '').trim().toUpperCase();
    if (!rKey || rKey === 'LOCATION PENDING') continue;
    rackCounts.set(rKey, (rackCounts.get(rKey) || 0) + 1);
    if (pKey && pKey !== 'LOCATION PENDING') {
      const combo = `${rKey}::${pKey}`;
      pinCounts.set(combo, (pinCounts.get(combo) || 0) + 1);
    }
  }
  return { rackCounts, pinCounts };
};

// @desc    List storage Racks & Pins for an inventory team (with occupancy counts)
// @route   GET /api/team-locations
// @access  Private (All 5 accounts, strictly scoped)
const getTeamLocations = async (req, res, next) => {
  try {
    const { team, includeInactive = 'true' } = req.query;
    const owningTeam = resolveLocationTeamScope(req, team, { isWrite: false });
    const effectiveIncludeInactive = req.user.role === 'ADMIN' && includeInactive === 'true';

    const query = { owningTeam };
    if (!effectiveIncludeInactive) {
      query.active = true;
    }

    const [racksRaw, { rackCounts, pinCounts }] = await Promise.all([
      TeamStorageLocation.find(query).sort({ normalizedName: 1 }).lean(),
      getOccupancyMaps(owningTeam),
    ]);

    const racks = racksRaw.map((r) => {
      const rKey = r.normalizedName || String(r.name || '').trim().toUpperCase();
      const filteredPins = effectiveIncludeInactive
        ? r.pins || []
        : (r.pins || []).filter((p) => p.active !== false);

      return {
        ...r,
        componentCount: rackCounts.get(rKey) || 0,
        pins: filteredPins.map((p) => {
          const pKey = p.normalizedCode || String(p.code || '').trim().toUpperCase();
          return {
            ...p,
            componentCount: pinCounts.get(`${rKey}::${pKey}`) || 0,
          };
        }),
      };
    });

    res.json({
      success: true,
      owningTeam,
      canEdit: req.user.role === 'ADMIN',
      racks,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// @desc    Add a new Rack for a team
// @route   POST /api/team-locations/racks
// @access  Private (ADMIN only)
const createRack = async (req, res, next) => {
  try {
    const { team, name, description = '', pins = [], active = true } = req.body || {};
    const owningTeam = resolveLocationTeamScope(req, team, { isWrite: true });
    const isActive = active === false || active === 'false' || active === 0 || active === '0' ? false : true;

    const cleanName = name ? String(name).trim() : '';
    if (!cleanName || cleanName.toUpperCase() === 'LOCATION PENDING') {
      return res.status(400).json({
        success: false,
        message: 'A valid non-empty Rack name is required.',
      });
    }

    const existing = await TeamStorageLocation.findOne({
      owningTeam,
      normalizedName: cleanName.toUpperCase(),
    });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `Rack '${cleanName}' already exists in ${owningTeam} storage configuration.`,
      });
    }

    const cleanPins = [];
    const seenPins = new Set();
    if (Array.isArray(pins)) {
      for (const rawPin of pins) {
        const code = String(typeof rawPin === 'string' ? rawPin : rawPin?.code || '').trim();
        if (!code || code.toUpperCase() === 'LOCATION PENDING') continue;
        const norm = code.toUpperCase();
        if (seenPins.has(norm)) {
          return res.status(400).json({
            success: false,
            message: `Duplicate Pin '${code}' in rack creation payload.`,
          });
        }
        seenPins.add(norm);
        cleanPins.push({ code, normalizedCode: norm, active: true });
      }
    }

    const created = await TeamStorageLocation.create({
      owningTeam,
      name: cleanName,
      normalizedName: cleanName.toUpperCase(),
      description: String(description || '').trim(),
      pins: cleanPins,
      active: isActive,
      createdBy: req.user._id,
      updatedBy: req.user._id,
    });

    logInfo('RACK_LOCATION', 'Storage rack created', {
      operation: 'CREATE_RACK',
      team: owningTeam,
      rackName: created.name,
      active: created.active,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      message: `Rack '${created.name}' created for ${owningTeam}.`,
      rack: created,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate Rack name for this team.',
      });
    }
    next(err);
  }
};

// @desc    Edit Rack name or toggle active state
// @route   PATCH /api/team-locations/racks/:rackId
// @access  Private (ADMIN only)
const updateRack = async (req, res, next) => {
  try {
    const rackDoc = await TeamStorageLocation.findById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const { name, description, active } = req.body || {};
    const oldName = rackDoc.name;

    // Deactivation is permitted even when stock exists (existing assignments & stock remain intact)
    if (active !== undefined) {
      rackDoc.active = !(active === false || active === 'false' || active === 0 || active === '0');
    }

    if (description !== undefined) {
      rackDoc.description = String(description).trim();
    }

    let renamed = false;
    if (name !== undefined && String(name).trim() !== oldName) {
      const nextName = String(name).trim();
      if (!nextName || nextName.toUpperCase() === 'LOCATION PENDING') {
        return res.status(400).json({
          success: false,
          message: 'A valid non-empty Rack name is required.',
        });
      }
      const dup = await TeamStorageLocation.findOne({
        owningTeam: rackDoc.owningTeam,
        normalizedName: nextName.toUpperCase(),
        _id: { $ne: rackDoc._id },
      });
      if (dup) {
        return res.status(409).json({
          success: false,
          message: `Another Rack named '${nextName}' already exists for ${rackDoc.owningTeam}.`,
        });
      }
      rackDoc.name = nextName;
      rackDoc.normalizedName = nextName.toUpperCase();
      renamed = true;
    }

    rackDoc.updatedBy = req.user._id;
    await rackDoc.save();

    // If Rack renamed, update TeamInventory records for this team ONLY (never InventoryRecord)
    if (renamed) {
      const affected = await TeamInventory.find({
        owningTeam: rackDoc.owningTeam,
        rack: oldName,
        locationStatus: 'ASSIGNED',
      });
      const now = new Date();
      for (const bal of affected) {
        bal.rack = rackDoc.name;
        bal.assignedLocation = `${rackDoc.name} / ${bal.pin}`;
        bal.locationHistory.push({
          action: 'RACK_RENAMED',
          fromRack: oldName,
          fromPin: bal.pin,
          toRack: rackDoc.name,
          toPin: bal.pin,
          remarks: `Rack renamed in ${rackDoc.owningTeam} configuration`,
          changedBy: req.user._id,
          changedByName: req.user.name,
          changedAt: now,
        });
        await bal.save();
      }
      await StockTransaction.updateMany(
        {
          destinationTeam: rackDoc.owningTeam,
          destinationRack: oldName,
          type: { $in: [TRANSACTION_TYPES.TRANSFER_IN, TRANSACTION_TYPES.OUTWARD] },
        },
        { $set: { destinationRack: rackDoc.name } }
      );
    }

    logInfo('RACK_LOCATION', 'Storage rack updated', {
      operation: renamed ? 'RACK_RENAMED' : 'UPDATE_RACK',
      team: rackDoc.owningTeam,
      rackName: rackDoc.name,
      active: rackDoc.active,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Rack '${rackDoc.name}' updated cleanly.`,
      rack: rackDoc,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// @desc    Delete an empty Rack location
// @route   DELETE /api/team-locations/racks/:rackId
// @access  Private (Team owner or ADMIN)
const deleteRack = async (req, res, next) => {
  try {
    const rackDoc = await TeamStorageLocation.findById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const { rackCounts } = await getOccupancyMaps(rackDoc.owningTeam);
    const count = rackCounts.get(rackDoc.normalizedName) || 0;
    if (count > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete Rack '${rackDoc.name}': ${count} component balance(s) are still assigned to this Rack. Please relocate those components first.`,
      });
    }

    await TeamStorageLocation.deleteOne({ _id: rackDoc._id });

    logInfo('RACK_LOCATION', 'Empty storage rack deleted', {
      operation: 'DELETE_RACK',
      team: rackDoc.owningTeam,
      rackName: rackDoc.name,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Rack '${rackDoc.name}' deleted from ${rackDoc.owningTeam}.`,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// @desc    Add a Pin under a Rack for a team
// @route   POST /api/team-locations/racks/:rackId/pins
// @access  Private (Team owner or ADMIN)
const addPin = async (req, res, next) => {
  try {
    const rackDoc = await TeamStorageLocation.findById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
    const cleanCode = req.body?.code ? String(req.body.code).trim() : '';
    if (!cleanCode || cleanCode.toUpperCase() === 'LOCATION PENDING') {
      return res.status(400).json({
        success: false,
        message: `A valid non-empty ${subLabel} number/code is required.`,
      });
    }

    const dup = (rackDoc.pins || []).find(
      (p) => p.normalizedCode === cleanCode.toUpperCase()
    );
    if (dup) {
      return res.status(409).json({
        success: false,
        message: `${subLabel} '${cleanCode}' already exists under Rack '${rackDoc.name}' for ${rackDoc.owningTeam}.`,
      });
    }

    rackDoc.pins.push({
      code: cleanCode,
      normalizedCode: cleanCode.toUpperCase(),
      active: true,
    });
    rackDoc.updatedBy = req.user._id;
    await rackDoc.save();

    logInfo('RACK_LOCATION', 'Storage bin/pin added', {
      operation: 'CREATE_PIN',
      team: rackDoc.owningTeam,
      rackName: rackDoc.name,
      pinCode: cleanCode,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      message: `${subLabel} '${cleanCode}' added under ${rackDoc.name}.`,
      rack: rackDoc,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// @desc    Edit Pin code or disable an unused Pin
// @route   PATCH /api/team-locations/racks/:rackId/pins/:pinId
// @access  Private (Team owner or ADMIN)
const updatePin = async (req, res, next) => {
  try {
    const rackDoc = await TeamStorageLocation.findById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
    const pinDoc = rackDoc.pins.id(req.params.pinId);
    if (!pinDoc) {
      return res.status(404).json({ success: false, message: `${subLabel} not found under this Rack.` });
    }

    const { code, active } = req.body || {};
    const oldCode = pinDoc.code;
    const oldCombo = `${rackDoc.normalizedName}::${pinDoc.normalizedCode}`;

    if (active === false && pinDoc.active !== false) {
      const { pinCounts } = await getOccupancyMaps(rackDoc.owningTeam);
      const count = pinCounts.get(oldCombo) || 0;
      if (count > 0) {
        return res.status(400).json({
          success: false,
          message: `Cannot disable ${subLabel} '${oldCode}' in ${rackDoc.name}: ${count} component balance(s) are currently assigned to this ${subLabel}. Relocate them first.`,
        });
      }
      pinDoc.active = false;
    } else if (active === true) {
      pinDoc.active = true;
    }

    let renamed = false;
    if (code !== undefined && String(code).trim() !== oldCode) {
      const nextCode = String(code).trim();
      if (!nextCode || nextCode.toUpperCase() === 'LOCATION PENDING') {
        return res.status(400).json({
          success: false,
          message: `A valid non-empty ${subLabel} number/code is required.`,
        });
      }
      const dup = rackDoc.pins.find(
        (p) => p.normalizedCode === nextCode.toUpperCase() && String(p._id) !== String(pinDoc._id)
      );
      if (dup) {
        return res.status(409).json({
          success: false,
          message: `${subLabel} '${nextCode}' already exists under Rack '${rackDoc.name}'.`,
        });
      }
      pinDoc.code = nextCode;
      pinDoc.normalizedCode = nextCode.toUpperCase();
      renamed = true;
    }

    rackDoc.updatedBy = req.user._id;
    await rackDoc.save();

    if (renamed) {
      const affected = await TeamInventory.find({
        owningTeam: rackDoc.owningTeam,
        rack: rackDoc.name,
        pin: oldCode,
        locationStatus: 'ASSIGNED',
      });
      const now = new Date();
      for (const bal of affected) {
        bal.pin = pinDoc.code;
        bal.bin = pinDoc.code;
        bal.assignedLocation = `${rackDoc.name} / ${pinDoc.code}`;
        bal.locationHistory.push({
          action: 'PIN_RENAMED',
          fromRack: rackDoc.name,
          fromPin: oldCode,
          toRack: rackDoc.name,
          toPin: pinDoc.code,
          remarks: `${subLabel} renamed under ${rackDoc.name} (${rackDoc.owningTeam})`,
          changedBy: req.user._id,
          changedByName: req.user.name,
          changedAt: now,
        });
        await bal.save();
      }
      await StockTransaction.updateMany(
        {
          destinationTeam: rackDoc.owningTeam,
          destinationRack: rackDoc.name,
          destinationPin: oldCode,
          type: { $in: [TRANSACTION_TYPES.TRANSFER_IN, TRANSACTION_TYPES.OUTWARD] },
        },
        { $set: { destinationPin: pinDoc.code } }
      );
    }

    logInfo('RACK_LOCATION', 'Storage bin/pin updated', {
      operation: renamed ? 'PIN_RENAMED' : 'UPDATE_PIN',
      team: rackDoc.owningTeam,
      rackName: rackDoc.name,
      pinCode: pinDoc.code,
      active: pinDoc.active,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `${subLabel} '${pinDoc.code}' updated under ${rackDoc.name}.`,
      rack: rackDoc,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// @desc    Delete an empty Pin under a Rack
// @route   DELETE /api/team-locations/racks/:rackId/pins/:pinId
// @access  Private (Team owner or ADMIN)
const deletePin = async (req, res, next) => {
  try {
    const rackDoc = await TeamStorageLocation.findById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
    const pinDoc = rackDoc.pins.id(req.params.pinId);
    if (!pinDoc) {
      return res.status(404).json({ success: false, message: `${subLabel} not found under this Rack.` });
    }

    const { pinCounts } = await getOccupancyMaps(rackDoc.owningTeam);
    const count = pinCounts.get(`${rackDoc.normalizedName}::${pinDoc.normalizedCode}`) || 0;
    if (count > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete ${subLabel} '${pinDoc.code}' under ${rackDoc.name}: ${count} component balance(s) still reside here. Relocate them first.`,
      });
    }

    pinDoc.deleteOne();
    rackDoc.updatedBy = req.user._id;
    await rackDoc.save();

    logInfo('RACK_LOCATION', 'Storage bin/pin deleted', {
      operation: 'DELETE_PIN',
      team: rackDoc.owningTeam,
      rackName: rackDoc.name,
      pinCode: pinDoc.code,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `${subLabel} '${pinDoc.code}' deleted from ${rackDoc.name}.`,
      rack: rackDoc,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

module.exports = {
  getTeamLocations,
  createRack,
  updateRack,
  deleteRack,
  addPin,
  updatePin,
  deletePin,
};
