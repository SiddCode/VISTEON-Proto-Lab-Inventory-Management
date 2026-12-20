const teamLocationRepository = require('../repositories/teamLocationRepository');
const teamInventoryRepository = require('../repositories/teamInventoryRepository');
const { isUniqueConstraintError } = require('../config/db');
const {
  INVENTORY_TEAMS,
  WIP_ROLES,
  TEAM_DISPLAY_TO_KEY,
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

// @desc    List storage Racks & Pins for an inventory team (with occupancy counts)
// @route   GET /api/team-locations
// @access  Private (All 5 accounts, strictly scoped)
const getTeamLocations = async (req, res, next) => {
  try {
    const { team, includeInactive = 'true' } = req.query;
    const owningTeam = resolveLocationTeamScope(req, team, { isWrite: false });
    const effectiveIncludeInactive = req.user.role === 'ADMIN' && includeInactive === 'true';

    const [racksRaw, { rackCounts, pinCounts }] = await Promise.all([
      teamLocationRepository.findRacks({ owningTeam, includeInactive: effectiveIncludeInactive }),
      teamInventoryRepository.getOccupancyMaps(owningTeam),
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
    const isActive = !(active === false || active === 'false' || active === 0 || active === '0');

    const cleanName = name ? String(name).trim() : '';
    if (!cleanName || cleanName.toUpperCase() === 'LOCATION PENDING') {
      return res.status(400).json({
        success: false,
        message: 'A valid non-empty Rack name is required.',
      });
    }

    const existing = await teamLocationRepository.findRackByTeamAndName(owningTeam, cleanName.toUpperCase());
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

    const created = await teamLocationRepository.createRackWithPins({
      owningTeam,
      name: cleanName,
      description: String(description || '').trim(),
      pins: cleanPins,
      active: isActive,
      userId: req.user._id,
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
    if (isUniqueConstraintError(err)) {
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
    const rackDoc = await teamLocationRepository.findRackById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const { name, description, active } = req.body || {};
    const oldName = rackDoc.name;

    let nextActive;
    if (active !== undefined) {
      nextActive = !(active === false || active === 'false' || active === 0 || active === '0');
    }

    let nextName;
    if (name !== undefined && String(name).trim() !== oldName) {
      const candidateName = String(name).trim();
      if (!candidateName || candidateName.toUpperCase() === 'LOCATION PENDING') {
        return res.status(400).json({
          success: false,
          message: 'A valid non-empty Rack name is required.',
        });
      }
      const dup = await teamLocationRepository.findRackByTeamAndName(
        rackDoc.owningTeam,
        candidateName.toUpperCase(),
        rackDoc._id
      );
      if (dup) {
        return res.status(409).json({
          success: false,
          message: `Another Rack named '${candidateName}' already exists for ${rackDoc.owningTeam}.`,
        });
      }
      nextName = candidateName;
    }

    const { rack: updated, renamed } = await teamLocationRepository.updateRackAndSyncBalances({
      rackId: rackDoc._id,
      name: nextName,
      description,
      active: nextActive,
      user: req.user,
    });

    logInfo('RACK_LOCATION', 'Storage rack updated', {
      operation: renamed ? 'RACK_RENAMED' : 'UPDATE_RACK',
      team: updated.owningTeam,
      rackName: updated.name,
      active: updated.active,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Rack '${updated.name}' updated cleanly.`,
      rack: updated,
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
// @access  Private (ADMIN only)
const deleteRack = async (req, res, next) => {
  try {
    const rackDoc = await teamLocationRepository.findRackById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const { rackCounts } = await teamInventoryRepository.getOccupancyMaps(rackDoc.owningTeam);
    const count = rackCounts.get(rackDoc.normalizedName) || 0;
    if (count > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete Rack '${rackDoc.name}': ${count} component balance(s) are still assigned to this Rack. Please relocate those components first.`,
      });
    }

    await teamLocationRepository.deleteRackById(rackDoc._id);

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
// @access  Private (ADMIN only)
const addPin = async (req, res, next) => {
  try {
    const rackDoc = await teamLocationRepository.findRackById(req.params.rackId);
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

    const updatedRack = await teamLocationRepository.addPinToRack({
      rackId: rackDoc._id,
      code: cleanCode,
      active: true,
      userId: req.user._id,
    });

    logInfo('RACK_LOCATION', 'Storage bin/pin added', {
      operation: 'CREATE_PIN',
      team: updatedRack.owningTeam,
      rackName: updatedRack.name,
      pinCode: cleanCode,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      message: `${subLabel} '${cleanCode}' added under ${updatedRack.name}.`,
      rack: updatedRack,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    if (isUniqueConstraintError(err)) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate Pin/Bin under this Rack.',
      });
    }
    next(err);
  }
};

// @desc    Edit Pin code or disable an unused Pin
// @route   PATCH /api/team-locations/racks/:rackId/pins/:pinId
// @access  Private (ADMIN only)
const updatePin = async (req, res, next) => {
  try {
    const rackDoc = await teamLocationRepository.findRackById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
    const pinDoc = (rackDoc.pins || []).find((p) => String(p._id) === String(req.params.pinId));
    if (!pinDoc) {
      return res.status(404).json({ success: false, message: `${subLabel} not found under this Rack.` });
    }

    const { code, active } = req.body || {};
    const oldCode = pinDoc.code;
    const oldCombo = `${rackDoc.normalizedName}::${pinDoc.normalizedCode}`;

    let nextActive;
    if (active === false && pinDoc.active !== false) {
      const { pinCounts } = await teamInventoryRepository.getOccupancyMaps(rackDoc.owningTeam);
      const count = pinCounts.get(oldCombo) || 0;
      if (count > 0) {
        return res.status(400).json({
          success: false,
          message: `Cannot disable ${subLabel} '${oldCode}' in ${rackDoc.name}: ${count} component balance(s) are currently assigned to this ${subLabel}. Relocate them first.`,
        });
      }
      nextActive = false;
    } else if (active === true) {
      nextActive = true;
    }

    let nextCode;
    if (code !== undefined && String(code).trim() !== oldCode) {
      const candidateCode = String(code).trim();
      if (!candidateCode || candidateCode.toUpperCase() === 'LOCATION PENDING') {
        return res.status(400).json({
          success: false,
          message: `A valid non-empty ${subLabel} number/code is required.`,
        });
      }
      const dup = (rackDoc.pins || []).find(
        (p) => p.normalizedCode === candidateCode.toUpperCase() && String(p._id) !== String(pinDoc._id)
      );
      if (dup) {
        return res.status(409).json({
          success: false,
          message: `${subLabel} '${candidateCode}' already exists under Rack '${rackDoc.name}'.`,
        });
      }
      nextCode = candidateCode;
    }

    const { rack: updatedRack, pin: updatedPin, renamed } = await teamLocationRepository.updatePinAndSyncBalances({
      rackId: rackDoc._id,
      pinId: pinDoc._id,
      code: nextCode,
      active: nextActive,
      user: req.user,
      subLabel,
    });

    logInfo('RACK_LOCATION', 'Storage bin/pin updated', {
      operation: renamed ? 'PIN_RENAMED' : 'UPDATE_PIN',
      team: updatedRack.owningTeam,
      rackName: updatedRack.name,
      pinCode: updatedPin.code,
      active: updatedPin.active,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `${subLabel} '${updatedPin.code}' updated under ${updatedRack.name}.`,
      rack: updatedRack,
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
// @access  Private (ADMIN only)
const deletePin = async (req, res, next) => {
  try {
    const rackDoc = await teamLocationRepository.findRackById(req.params.rackId);
    if (!rackDoc) {
      return res.status(404).json({ success: false, message: 'Rack location not found.' });
    }

    resolveLocationTeamScope(req, rackDoc.owningTeam, { isWrite: true });

    const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
    const pinDoc = (rackDoc.pins || []).find((p) => String(p._id) === String(req.params.pinId));
    if (!pinDoc) {
      return res.status(404).json({ success: false, message: `${subLabel} not found under this Rack.` });
    }

    const { pinCounts } = await teamInventoryRepository.getOccupancyMaps(rackDoc.owningTeam);
    const count = pinCounts.get(`${rackDoc.normalizedName}::${pinDoc.normalizedCode}`) || 0;
    if (count > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete ${subLabel} '${pinDoc.code}' under ${rackDoc.name}: ${count} component balance(s) still reside here. Relocate them first.`,
      });
    }

    const updatedRack = await teamLocationRepository.deletePinFromRack({
      rackId: rackDoc._id,
      pinId: pinDoc._id,
      userId: req.user._id,
    });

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
      rack: updatedRack,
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
