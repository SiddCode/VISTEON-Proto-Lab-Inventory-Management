const express = require('express');
const {
  USER_ROLES,
  WIP_ROLES,
  INVENTORY_TEAMS,
  BALANCE_OWNING_TEAMS,
  TRANSACTION_TYPES,
  TEAM_DISPLAY_TO_KEY,
} = require('../config/constants');
const { newObjectId, ensureDemoInitialized } = require('./demoStore');
const { protectDemo, authorizeDemo } = require('./demoMiddleware');
const {
  paginateArray,
  populateUserStub,
  getDemoTeamTotals,
  serializeDemoIssueRecord,
  generateDemoTransferId,
  generateDemoTxnId,
} = require('./demoHelpers');
const { logInfo } = require('../config/logger');

const resolveTeamScope = (req, requestedTeam, { isWrite = false } = {}) => {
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

const createDemoTeamRouters = () => {
  // =========================================================================
  // 1. TEAM INVENTORY ROUTER (/api/team-inventory)
  // =========================================================================
  const teamInventoryRouter = express.Router();

  teamInventoryRouter.get('/', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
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

    // WIP strictly locked to own team (ignore or reject cross-team query parameter)
    const effectiveTeam = isWip ? role : team;
    if (effectiveTeam && effectiveTeam !== 'ALL' && !BALANCE_OWNING_TEAMS.includes(effectiveTeam)) {
      return res.status(400).json({ success: false, message: `Invalid inventory team '${effectiveTeam}'.` });
    }

    const masterMap = new Map(store.inventoryRecords.map((r) => [String(r._id), r]));

    let list = store.teamInventories.filter((b) => b.active);
    if (effectiveTeam && effectiveTeam !== 'ALL') {
      list = list.filter((b) => b.owningTeam === effectiveTeam);
    }
    if (includeZero !== 'true' && (isWip || effectiveTeam !== 'FLA')) {
      list = list.filter((b) => (b.availableQuantity || 0) > 0);
    }

    const baseForFilters = [...list];

    if (locationStatus && locationStatus !== 'ALL') {
      list = list.filter((b) => b.locationStatus === locationStatus);
    }
    if (rack && rack !== 'ALL') {
      list = list.filter((b) => String(b.rack || '').toUpperCase() === rack.trim().toUpperCase());
    }
    if (pin && pin !== 'ALL') {
      list = list.filter((b) => String(b.pin || '').toUpperCase() === pin.trim().toUpperCase());
    }
    if (program && program !== 'ALL') {
      list = list.filter((b) => masterMap.get(String(b.inventoryRecord))?.program === program);
    }
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((b) => {
        const m = masterMap.get(String(b.inventoryRecord));
        if (!m) return false;
        return [m.partNumber, m.mpn, m.trackingId, m.barcode, m.poNumber]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle));
      });
    }

    list.sort((a, b) => {
      if (effectiveTeam === 'FLA') {
        const ma = masterMap.get(String(a.inventoryRecord));
        const mb = masterMap.get(String(b.inventoryRecord));
        const ta = new Date(ma?.lastInwardDate || a.receivedDate || a.createdAt || 0).getTime();
        const tb = new Date(mb?.lastInwardDate || b.receivedDate || b.createdAt || 0).getTime();
        if (tb !== ta) return tb - ta;
        return String(b._id).localeCompare(String(a._id));
      }
      if (a.locationStatus !== b.locationStatus) {
        return String(a.locationStatus).localeCompare(String(b.locationStatus));
      }
      return new Date(b.updatedAt) - new Date(a.updatedAt);
    });

    const summary = {
      totalUnits: list.reduce((s, b) => s + (b.availableQuantity || 0), 0),
      activeSkus: list.filter((b) => (b.availableQuantity || 0) > 0).length,
      pendingLocations: list.filter(
        (b) => (b.availableQuantity || 0) > 0 && b.locationStatus === 'LOCATION_PENDING'
      ).length,
    };

    const { slice, pagination } = paginateArray(list, page, limit);
    const items = slice.map((b) => {
      const m = masterMap.get(String(b.inventoryRecord));
      return {
        ...b,
        inventoryRecord: m
          ? {
              _id: m._id,
              partNumber: m.partNumber,
              mpn: m.mpn,
              trackingId: m.trackingId,
              barcode: m.barcode,
              program: m.program,
              poNumber: m.poNumber || '',
              trackingMode: m.trackingMode,
              minStockThreshold: m.minStockThreshold,
              rack: m.rack,
              bin: m.bin,
              storageBox: m.storageBox,
            }
          : null,
        lastTransferredBy: populateUserStub(store, b.lastTransferredBy),
        locationAssignedBy: populateUserStub(store, b.locationAssignedBy),
      };
    });

    const pinPool = rack && rack !== 'ALL'
      ? baseForFilters.filter((b) => String(b.rack || '').toUpperCase() === rack.trim().toUpperCase())
      : baseForFilters;

    const activeTeamLocNames = (store.teamLocations || [])
      .filter((l) => l.owningTeam === effectiveTeam && l.active !== false)
      .map((l) => l.name)
      .filter(Boolean);
    const mergedTeamRacksMap = new Map();
    for (const rName of [
      ...activeTeamLocNames,
      ...baseForFilters.map((b) => b.rack).filter((r) => r && r !== 'Location Pending'),
    ]) {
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
        availablePins: Array.from(
          new Set(pinPool.map((b) => b.pin).filter((p) => p && p !== 'Location Pending'))
        ).sort(),
      },
      pagination,
    };

    if (!isWip) {
      const { totals, consolidatedTotalUnits } = getDemoTeamTotals(store);
      responsePayload.teamTotals = totals;
      responsePayload.consolidatedTotalUnits = consolidatedTotalUnits;
    }

    res.json(responsePayload);
  });

  // GET /api/team-inventory/incoming
  teamInventoryRouter.get('/incoming', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { team = isWip ? role : 'ALL', q = '' } = req.query;

    const effectiveTeam = isWip ? role : team;
    let list = store.inventoryRecords.filter((r) => r.active && (r.availableQuantity || 0) > 0);
    if (effectiveTeam && effectiveTeam !== 'ALL') {
      if (!WIP_ROLES.includes(effectiveTeam)) {
        return res.status(400).json({ success: false, message: `Invalid destination team '${effectiveTeam}'.` });
      }
      list = list.filter((r) => r.destinationTeam === effectiveTeam);
    } else {
      list = list.filter((r) => WIP_ROLES.includes(r.destinationTeam));
    }

    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((r) =>
        [r.partNumber, r.mpn, r.trackingId, r.barcode, r.poNumber]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }

    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const { slice, pagination } = paginateArray(list, req.query.page || 1, req.query.limit || 10);
    res.json({
      success: true,
      owningTeam: effectiveTeam,
      items: slice.map((r) => ({ ...r, createdBy: populateUserStub(store, r.createdBy) })),
      pagination,
    });
  });

  teamInventoryRouter.get('/consolidated', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const { q = '', program = 'ALL', page = 1, limit = 10 } = req.query;

    let parts = store.inventoryRecords.filter((r) => r.active);
    if (program && program !== 'ALL') parts = parts.filter((r) => r.program === program);
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      parts = parts.filter((r) =>
        [r.partNumber, r.mpn, r.trackingId, r.barcode].filter(Boolean).some((f) => String(f).toLowerCase().includes(needle))
      );
    }
    parts.sort((a, b) => {
      const ta = new Date(a.lastInwardDate || a.createdAt || 0).getTime();
      const tb = new Date(b.lastInwardDate || b.createdAt || 0).getTime();
      if (tb !== ta) return tb - ta;
      return String(b._id).localeCompare(String(a._id));
    });
    const { slice, pagination } = paginateArray(parts, page, limit);

    const items = slice.map((r) => {
      const bMap = { FLA: r.availableQuantity || 0, WIP_PROTO: 0, WIP_VIPRA: 0, WIP_WARRANTY: 0, FG_STORE: 0 };
      store.teamInventories
        .filter((b) => String(b.inventoryRecord) === String(r._id) && b.active)
        .forEach((b) => {
          bMap[b.owningTeam] = b.availableQuantity || 0;
        });
      return {
        ...r,
        flaCentral: bMap.FLA,
        wipProto: bMap.WIP_PROTO,
        wipVipra: bMap.WIP_VIPRA,
        wipWarranty: bMap.WIP_WARRANTY,
        fgStore: bMap.FG_STORE || 0,
        totalConsolidated: bMap.FLA + bMap.WIP_PROTO + bMap.WIP_VIPRA + bMap.WIP_WARRANTY + (bMap.FG_STORE || 0),
      };
    });

    const { totals, consolidatedTotalUnits } = getDemoTeamTotals(store);
    res.json({
      success: true,
      items,
      teamTotals: totals,
      consolidatedTotalUnits,
      pagination,
    });
  });

  teamInventoryRouter.get('/transfers', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { q = '', type = 'ALL', team = 'ALL', page = 1, limit = 10 } = req.query;

    const INWARD_TYPES = [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN];
    const OUTWARD_TYPES = [TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN];

    let list = store.transactions.filter((t) => [...INWARD_TYPES, ...OUTWARD_TYPES].includes(t.type));

    if (isWip) {
      list = list.filter(
        (t) =>
          (INWARD_TYPES.includes(t.type) && t.destinationTeam === role) ||
          (OUTWARD_TYPES.includes(t.type) && t.sourceTeam === role)
      );
    } else if (team && team !== 'ALL') {
      list = list.filter((t) => t.sourceTeam === team || t.destinationTeam === team);
    }

    if (type && type !== 'ALL') {
      if (type === 'INWARD' || type === TRANSACTION_TYPES.TRANSFER_IN) {
        list = list.filter((t) => INWARD_TYPES.includes(t.type));
      } else if (type === 'OUTWARD' || type === TRANSACTION_TYPES.TEAM_RETURN) {
        list = list.filter((t) => OUTWARD_TYPES.includes(t.type));
      } else {
        list = list.filter((t) => t.type === type);
      }
    }
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((t) =>
        [t.transferId, t.transactionId, t.requestId, t.partNumber, t.mpn, t.trackingId, t.barcode]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }

    list.sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate));
    const { slice, pagination } = paginateArray(list, page, limit);
    res.json({
      success: true,
      transactions: slice.map((t) => ({
        ...t,
        rawType: t.type,
        displayType: INWARD_TYPES.includes(t.type) ? 'INWARD' : 'OUTWARD',
        type: INWARD_TYPES.includes(t.type) ? 'INWARD' : 'OUTWARD',
        processedBy: populateUserStub(store, t.processedBy),
      })),
      pagination,
    });
  });

  teamInventoryRouter.post('/return', protectDemo, authorizeDemo(...WIP_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const { inventoryRecordId, returnQuantity, remarks = '' } = req.body || {};
    const parsedQty = Number(returnQuantity);
    if (!inventoryRecordId || !Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
      return res.status(400).json({ success: false, message: 'Valid Component ID and integer Return Quantity required.' });
    }

    const teamBal = store.teamInventories.find(
      (b) => String(b.inventoryRecord) === String(inventoryRecordId) && b.owningTeam === role && b.active
    );
    if (!teamBal || teamBal.availableQuantity < parsedQty) {
      return res.status(400).json({
        success: false,
        message: `Insufficient team balance to return. Available: ${teamBal?.availableQuantity || 0}.`,
      });
    }

    const inv = store.inventoryRecords.find((r) => String(r._id) === String(inventoryRecordId) && r.active);
    if (!inv) return res.status(404).json({ success: false, message: 'Master component record not found.' });

    const now = new Date();
    const transferId = generateDemoTransferId();
    const returnTxnId = generateDemoTxnId('TXN-RET');
    const flaInwardId = generateDemoTxnId('TXN-INW');

    teamBal.availableQuantity -= parsedQty;
    teamBal.updatedAt = now;

    inv.availableQuantity += parsedQty;
    inv.updatedAt = now;

    const flaBal = store.teamInventories.find(
      (b) => String(b.inventoryRecord) === String(inv._id) && b.owningTeam === 'FLA'
    );
    if (flaBal) {
      flaBal.availableQuantity = inv.availableQuantity;
      flaBal.updatedAt = now;
    }

    const returnTransaction = {
      _id: newObjectId(),
      transactionId: returnTxnId,
      transferId,
      linkedTransactionId: flaInwardId,
      type: TRANSACTION_TYPES.TEAM_RETURN,
      inventoryRecord: inv._id,
      partNumber: inv.partNumber,
      mpn: inv.mpn,
      trackingId: inv.trackingId,
      barcode: inv.barcode,
      program: inv.program,
      rack: teamBal.rack,
      bin: teamBal.pin,
      storageBox: teamBal.assignedLocation,
      quantity: parsedQty,
      transactionDate: now,
      recipient: 'FLA Central Inventory',
      referenceNumber: transferId,
      remarks: remarks || `Returned unused stock from ${role.replace('_', ' ')}`,
      processedBy: req.user._id,
      processedByName: req.user.name,
      sourceTeam: role,
      destinationTeam: 'FLA',
      createdAt: now,
      updatedAt: now,
    };

    const flaInwardTransaction = {
      _id: newObjectId(),
      transactionId: flaInwardId,
      transferId,
      linkedTransactionId: returnTxnId,
      type: TRANSACTION_TYPES.INWARD,
      inventoryRecord: inv._id,
      partNumber: inv.partNumber,
      mpn: inv.mpn,
      trackingId: inv.trackingId,
      barcode: inv.barcode,
      program: inv.program,
      rack: inv.rack,
      bin: inv.bin,
      storageBox: inv.storageBox,
      quantity: parsedQty,
      transactionDate: now,
      recipient: 'FLA Central Inventory',
      referenceNumber: transferId,
      remarks: `Team return received from ${role.replace('_', ' ')}`,
      processedBy: req.user._id,
      processedByName: req.user.name,
      sourceTeam: role,
      destinationTeam: 'FLA',
      createdAt: now,
      updatedAt: now,
    };

    store.transactions.push(returnTransaction, flaInwardTransaction);

    res.json({
      success: true,
      message: `Returned ${parsedQty} units of ${inv.partNumber} back to FLA Central Inventory.`,
      transferId,
      sourceBalance: teamBal,
      destinationBalance: flaBal,
      returnTransaction,
      flaInwardTransaction,
    });
  });

  teamInventoryRouter.patch('/:id/assign-location', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const balance = store.teamInventories.find((b) => String(b._id) === String(req.params.id) && b.active);
    if (!balance) {
      return res.status(404).json({ success: false, message: 'Team inventory balance record not found.' });
    }

    const role = req.user.role;
    if (WIP_ROLES.includes(role) && balance.owningTeam !== role) {
      return res.status(403).json({
        success: false,
        message: `Access denied. ${role} cannot assign or modify locations for ${balance.owningTeam}.`,
      });
    }
    if (role === 'FLA' && balance.owningTeam !== 'FLA') {
      return res.status(403).json({
        success: false,
        message: `Access denied. FLA cannot assign physical Rack/Pin inside ${balance.owningTeam}'s storage.`,
      });
    }

    const { rack, pin, remarks = '' } = req.body || {};
    const subUnitLabel = balance.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
    if (!rack || !pin) {
      return res.status(400).json({ success: false, message: `Both Rack and ${subUnitLabel} are required.` });
    }

    const rackNorm = String(rack).trim().toUpperCase();
    const pinNorm = String(pin).trim().toUpperCase();

    const rackDoc = store.teamLocations.find(
      (loc) => loc.owningTeam === balance.owningTeam && loc.normalizedName === rackNorm && loc.active
    );
    if (!rackDoc) {
      return res.status(400).json({
        success: false,
        message: `Rack '${rack}' is not an active storage location in ${balance.owningTeam}'s configuration.`,
      });
    }

    const pinDoc = (rackDoc.pins || []).find((p) => p.normalizedCode === pinNorm && p.active);
    if (!pinDoc) {
      return res.status(400).json({
        success: false,
        message: `${subUnitLabel} '${pin}' is not an active ${subUnitLabel.toLowerCase()} under Rack '${rackDoc.name}' for ${balance.owningTeam}.`,
      });
    }

    const now = new Date();
    const prevRack = balance.rack || 'Location Pending';
    const prevPin = balance.pin || 'Location Pending';

    balance.locationHistory = balance.locationHistory || [];
    balance.locationHistory.push({
      previousRack: prevRack,
      previousPin: prevPin,
      newRack: rackDoc.name,
      newPin: pinDoc.code,
      changedBy: req.user._id,
      changedByName: req.user.name,
      changedAt: now,
      remarks: String(remarks || '').trim() || (prevRack === 'Location Pending' ? 'Initial team bin assignment' : 'Relocated'),
    });

    balance.rack = rackDoc.name;
    balance.pin = pinDoc.code;
    balance.bin = pinDoc.code;
    balance.assignedLocation = `${rackDoc.name} / ${pinDoc.code}`;
    balance.locationStatus = 'ASSIGNED';
    balance.locationAssignedAt = now;
    balance.locationAssignedBy = req.user._id;
    balance.locationAssignedByName = req.user.name;
    balance.updatedAt = now;

    // IMPORTANT: Never overwrite InventoryRecord.rack/bin or alter existing StockTransaction.transactionDate!
    const master = store.inventoryRecords.find((r) => String(r._id) === String(balance.inventoryRecord));

    logInfo('RACK_LOCATION', 'Team component storage location assigned', {
      operation: 'ASSIGN_TEAM_LOCATION',
      componentId: master ? String(master._id) : null,
      partNumber: master?.partNumber || '',
      team: balance.owningTeam,
      rackName: rackDoc.name,
      pinCode: pinDoc.code,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Assigned ${balance.owningTeam} location ${rackDoc.name} / ${pinDoc.code}.`,
      item: {
        ...balance,
        inventoryRecord: master || null,
      },
    });
  });

  const blockTamper = (_req, res) =>
    res.status(403).json({
      success: false,
      message: 'Direct manual editing of team inventory balances is prohibited.',
    });
  teamInventoryRouter.patch('/:id', protectDemo, blockTamper);
  teamInventoryRouter.put('/:id', protectDemo, blockTamper);
  teamInventoryRouter.delete('/:id', protectDemo, blockTamper);

  // =========================================================================
  // 2. TEAM LOCATIONS ROUTER (/api/team-locations)
  // =========================================================================
  const teamLocationsRouter = express.Router();

  const getDemoOccupancy = (store, owningTeam) => {
    const rackCounts = new Map();
    const pinCounts = new Map();
    for (const b of store.teamInventories) {
      if (b.owningTeam !== owningTeam || !b.active || (b.availableQuantity || 0) <= 0 || b.locationStatus !== 'ASSIGNED') {
        continue;
      }
      const rKey = String(b.rack || '').trim().toUpperCase();
      const pKey = String(b.pin || '').trim().toUpperCase();
      if (!rKey || rKey === 'LOCATION PENDING') continue;
      rackCounts.set(rKey, (rackCounts.get(rKey) || 0) + 1);
      if (pKey && pKey !== 'LOCATION PENDING') {
        const combo = `${rKey}::${pKey}`;
        pinCounts.set(combo, (pinCounts.get(combo) || 0) + 1);
      }
    }
    return { rackCounts, pinCounts };
  };

  teamLocationsRouter.get('/', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const { team, includeInactive = 'true' } = req.query;
      const owningTeam = resolveTeamScope(req, team, { isWrite: false });
      const effectiveIncludeInactive = req.user.role === 'ADMIN' && includeInactive === 'true';
      const { rackCounts, pinCounts } = getDemoOccupancy(store, owningTeam);

      let racksRaw = store.teamLocations.filter((l) => l.owningTeam === owningTeam);
      if (!effectiveIncludeInactive) racksRaw = racksRaw.filter((l) => l.active);
      racksRaw.sort((a, b) => String(a.normalizedName).localeCompare(String(b.normalizedName)));

      const racks = racksRaw.map((r) => {
        const rKey = r.normalizedName;
        const pins = (effectiveIncludeInactive ? r.pins : (r.pins || []).filter((p) => p.active !== false)).map((p) => ({
          ...p,
          componentCount: pinCounts.get(`${rKey}::${p.normalizedCode}`) || 0,
        }));
        return {
          ...r,
          componentCount: rackCounts.get(rKey) || 0,
          pins,
        };
      });

      res.json({
        success: true,
        owningTeam,
        canEdit: req.user.role === 'ADMIN',
        racks,
      });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  teamLocationsRouter.post('/racks', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const { team, name, description = '', pins = [], active = true } = req.body || {};
      const owningTeam = resolveTeamScope(req, team, { isWrite: true });
      const isActive = active === false || active === 'false' || active === 0 || active === '0' ? false : true;
      const cleanName = name ? String(name).trim() : '';
      if (!cleanName || cleanName.toUpperCase() === 'LOCATION PENDING') {
        return res.status(400).json({ success: false, message: 'A valid Rack name is required.' });
      }
      const normName = cleanName.toUpperCase();
      if (store.teamLocations.some((l) => l.owningTeam === owningTeam && l.normalizedName === normName)) {
        return res.status(409).json({
          success: false,
          message: `Rack '${cleanName}' already exists in ${owningTeam} storage configuration.`,
        });
      }

      const now = new Date();
      const cleanPins = [];
      const seenPins = new Set();
      if (Array.isArray(pins)) {
        for (const rawPin of pins) {
          const code = String(typeof rawPin === 'string' ? rawPin : rawPin?.code || '').trim();
          if (!code || code.toUpperCase() === 'LOCATION PENDING') continue;
          const pNorm = code.toUpperCase();
          if (seenPins.has(pNorm)) continue;
          seenPins.add(pNorm);
          cleanPins.push({ _id: newObjectId(), code, normalizedCode: pNorm, active: true, createdAt: now, updatedAt: now });
        }
      }

      const created = {
        _id: newObjectId(),
        owningTeam,
        name: cleanName,
        normalizedName: normName,
        description: String(description || '').trim(),
        active: isActive,
        pins: cleanPins,
        createdBy: req.user._id,
        createdAt: now,
        updatedAt: now,
      };
      store.teamLocations.push(created);

      logInfo('RACK_LOCATION', 'Storage rack created', {
        operation: 'CREATE_RACK',
        team: owningTeam,
        rackName: created.name,
        active: created.active,
        actorId: req.user ? String(req.user._id) : null,
      });

      res.status(201).json({
        success: true,
        message: `Rack '${cleanName}' added to ${owningTeam} configuration.`,
        rack: created,
      });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  teamLocationsRouter.patch('/racks/:rackId', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const rackDoc = store.teamLocations.find((l) => String(l._id) === String(req.params.rackId));
      if (!rackDoc) return res.status(404).json({ success: false, message: 'Rack not found.' });
      resolveTeamScope(req, rackDoc.owningTeam, { isWrite: true });

      const { name, description, active } = req.body || {};
      const oldNorm = rackDoc.normalizedName;
      if (name !== undefined) {
        const cleanName = String(name).trim();
        if (!cleanName || cleanName.toUpperCase() === 'LOCATION PENDING') {
          return res.status(400).json({ success: false, message: 'Valid Rack name required.' });
        }
        const newNorm = cleanName.toUpperCase();
        const conflict = store.teamLocations.find(
          (l) => l.owningTeam === rackDoc.owningTeam && l.normalizedName === newNorm && l._id !== rackDoc._id
        );
        if (conflict) {
          return res.status(409).json({ success: false, message: `Rack '${cleanName}' already exists.` });
        }
        rackDoc.name = cleanName;
        rackDoc.normalizedName = newNorm;
        // Update team balances stored under this rack without touching other teams or FLA master
        store.teamInventories.forEach((b) => {
          if (b.owningTeam === rackDoc.owningTeam && String(b.rack || '').toUpperCase() === oldNorm) {
            b.rack = cleanName;
            b.assignedLocation = `${cleanName} / ${b.pin}`;
            b.updatedAt = new Date();
          }
        });
      }
      if (description !== undefined) rackDoc.description = String(description).trim();
      if (active !== undefined) {
        rackDoc.active = !(active === false || active === 'false' || active === 0 || active === '0');
      }
      rackDoc.updatedAt = new Date();

      logInfo('RACK_LOCATION', 'Storage rack updated', {
        operation: name !== undefined ? 'UPDATE_OR_RENAME_RACK' : 'UPDATE_RACK',
        team: rackDoc.owningTeam,
        rackName: rackDoc.name,
        active: rackDoc.active,
        actorId: req.user ? String(req.user._id) : null,
      });

      res.json({ success: true, message: `Rack '${rackDoc.name}' updated.`, rack: rackDoc });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  teamLocationsRouter.delete('/racks/:rackId', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const idx = store.teamLocations.findIndex((l) => String(l._id) === String(req.params.rackId));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Rack not found.' });
      const rackDoc = store.teamLocations[idx];
      resolveTeamScope(req, rackDoc.owningTeam, { isWrite: true });

      const { rackCounts } = getDemoOccupancy(store, rackDoc.owningTeam);
      const count = rackCounts.get(rackDoc.normalizedName) || 0;
      if (count > 0) {
        return res.status(400).json({
          success: false,
          message: `Cannot delete Rack '${rackDoc.name}' because ${count} component balance(s) are currently assigned to it.`,
        });
      }

      store.teamLocations.splice(idx, 1);
      logInfo('RACK_LOCATION', 'Empty storage rack deleted', {
        operation: 'DELETE_RACK',
        team: rackDoc.owningTeam,
        rackName: rackDoc.name,
        actorId: req.user ? String(req.user._id) : null,
      });
      res.json({ success: true, message: `Rack '${rackDoc.name}' deleted.` });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  teamLocationsRouter.post('/racks/:rackId/pins', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const rackDoc = store.teamLocations.find((l) => String(l._id) === String(req.params.rackId));
      if (!rackDoc) return res.status(404).json({ success: false, message: 'Rack not found.' });
      resolveTeamScope(req, rackDoc.owningTeam, { isWrite: true });

      const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
      const cleanCode = req.body?.code ? String(req.body.code).trim() : '';
      if (!cleanCode || cleanCode.toUpperCase() === 'LOCATION PENDING') {
        return res.status(400).json({ success: false, message: `A valid ${subLabel} number is required.` });
      }
      const normCode = cleanCode.toUpperCase();
      if ((rackDoc.pins || []).some((p) => p.normalizedCode === normCode)) {
        return res.status(409).json({
          success: false,
          message: `${subLabel} '${cleanCode}' already exists under Rack '${rackDoc.name}'.`,
        });
      }

      const now = new Date();
      rackDoc.pins.push({ _id: newObjectId(), code: cleanCode, normalizedCode: normCode, active: true, createdAt: now, updatedAt: now });
      rackDoc.updatedAt = now;
      logInfo('RACK_LOCATION', 'Storage bin/pin added', {
        operation: 'CREATE_PIN',
        team: rackDoc.owningTeam,
        rackName: rackDoc.name,
        pinCode: cleanCode,
        actorId: req.user ? String(req.user._id) : null,
      });
      res.status(201).json({ success: true, message: `${subLabel} '${cleanCode}' added under Rack '${rackDoc.name}'.`, rack: rackDoc });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  teamLocationsRouter.patch('/racks/:rackId/pins/:pinId', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const rackDoc = store.teamLocations.find((l) => String(l._id) === String(req.params.rackId));
      if (!rackDoc) return res.status(404).json({ success: false, message: 'Rack not found.' });
      resolveTeamScope(req, rackDoc.owningTeam, { isWrite: true });

      const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
      const pinDoc = (rackDoc.pins || []).find((p) => String(p._id) === String(req.params.pinId));
      if (!pinDoc) return res.status(404).json({ success: false, message: `${subLabel} not found.` });

      const oldNorm = pinDoc.normalizedCode;
      if (req.body?.code !== undefined) {
        const cleanCode = String(req.body.code).trim();
        if (!cleanCode || cleanCode.toUpperCase() === 'LOCATION PENDING') {
          return res.status(400).json({ success: false, message: `Valid ${subLabel} code required.` });
        }
        const newNorm = cleanCode.toUpperCase();
        if (rackDoc.pins.some((p) => p.normalizedCode === newNorm && p._id !== pinDoc._id)) {
          return res.status(409).json({ success: false, message: `${subLabel} '${cleanCode}' already exists under this Rack.` });
        }
        pinDoc.code = cleanCode;
        pinDoc.normalizedCode = newNorm;
        store.teamInventories.forEach((b) => {
          if (
            b.owningTeam === rackDoc.owningTeam &&
            String(b.rack || '').toUpperCase() === rackDoc.normalizedName &&
            String(b.pin || '').toUpperCase() === oldNorm
          ) {
            b.pin = cleanCode;
            b.bin = cleanCode;
            b.assignedLocation = `${rackDoc.name} / ${cleanCode}`;
            b.updatedAt = new Date();
          }
        });
      }
      if (req.body?.active !== undefined) pinDoc.active = Boolean(req.body.active);
      pinDoc.updatedAt = new Date();
      rackDoc.updatedAt = new Date();
      logInfo('RACK_LOCATION', 'Storage bin/pin updated', {
        operation: 'UPDATE_PIN',
        team: rackDoc.owningTeam,
        rackName: rackDoc.name,
        pinCode: pinDoc.code,
        active: pinDoc.active,
        actorId: req.user ? String(req.user._id) : null,
      });
      res.json({ success: true, message: `${subLabel} '${pinDoc.code}' updated.`, rack: rackDoc });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  teamLocationsRouter.delete('/racks/:rackId/pins/:pinId', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    try {
      const store = ensureDemoInitialized();
      const rackDoc = store.teamLocations.find((l) => String(l._id) === String(req.params.rackId));
      if (!rackDoc) return res.status(404).json({ success: false, message: 'Rack not found.' });
      resolveTeamScope(req, rackDoc.owningTeam, { isWrite: true });

      const subLabel = rackDoc.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin';
      const pIdx = (rackDoc.pins || []).findIndex((p) => String(p._id) === String(req.params.pinId));
      if (pIdx === -1) return res.status(404).json({ success: false, message: `${subLabel} not found.` });
      const pinDoc = rackDoc.pins[pIdx];

      const { pinCounts } = getDemoOccupancy(store, rackDoc.owningTeam);
      const count = pinCounts.get(`${rackDoc.normalizedName}::${pinDoc.normalizedCode}`) || 0;
      if (count > 0) {
        return res.status(400).json({
          success: false,
          message: `Cannot delete ${subLabel} '${pinDoc.code}' because ${count} component balance(s) are currently stored in it.`,
        });
      }

      rackDoc.pins.splice(pIdx, 1);
      rackDoc.updatedAt = new Date();
      logInfo('RACK_LOCATION', 'Storage bin/pin deleted', {
        operation: 'DELETE_PIN',
        team: rackDoc.owningTeam,
        rackName: rackDoc.name,
        pinCode: pinDoc.code,
        actorId: req.user ? String(req.user._id) : null,
      });
      res.json({ success: true, message: `${subLabel} '${pinDoc.code}' deleted.`, rack: rackDoc });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }
  });

  // =========================================================================
  // 3. ISSUE HISTORY ROUTER (/api/issue-history)
  // =========================================================================
  const issueHistoryRouter = express.Router();

  issueHistoryRouter.get('/', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { team = 'ALL', sourceTeam = 'ALL', partNumber = '', issueId = '', q = '', fromDate = '', toDate = '', page = 1, limit = 10 } = req.query;

    let list = store.transactions.filter(
      (t) => t.type === TRANSACTION_TYPES.TRANSFER_IN
    );

    if (isWip) {
      list = list.filter((t) => t.destinationTeam === role);
    } else if (role === 'FLA') {
      if (team && team !== 'ALL') {
        const normalizedTeam = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
        if (INVENTORY_TEAMS.includes(normalizedTeam)) {
          list = list.filter((t) => t.destinationTeam === normalizedTeam);
          if (normalizedTeam !== 'FLA') {
            list = list.filter((t) => t.sourceTeam === 'FLA');
          }
        }
      } else {
        list = list.filter((t) => t.sourceTeam === 'FLA' || t.destinationTeam === 'FLA');
      }
    } else if (team && team !== 'ALL') {
      const normalizedTeam = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (INVENTORY_TEAMS.includes(normalizedTeam)) {
        list = list.filter((t) => t.destinationTeam === normalizedTeam);
      }
    }

    if (!isWip && sourceTeam && sourceTeam !== 'ALL') {
      const srcNorm = TEAM_DISPLAY_TO_KEY[String(sourceTeam).trim()] || String(sourceTeam).trim().toUpperCase();
      if (INVENTORY_TEAMS.includes(srcNorm)) {
        list = list.filter((t) => t.sourceTeam === srcNorm);
      }
    }

    if (partNumber && partNumber.trim()) {
      const pNeedle = partNumber.trim().toLowerCase();
      list = list.filter((t) => String(t.partNumber || '').toLowerCase().includes(pNeedle));
    }
    if (issueId && issueId.trim()) {
      const iNeedle = issueId.trim().toLowerCase();
      list = list.filter(
        (t) =>
          String(t.transferId || '').toLowerCase().includes(iNeedle) ||
          String(t.transactionId || '').toLowerCase().includes(iNeedle) ||
          String(t.requestId || '').toLowerCase().includes(iNeedle)
      );
    }
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((t) =>
        [
          t.transferId,
          t.transactionId,
          t.requestId,
          t.partNumber,
          t.mpn,
          t.trackingId,
          t.barcode,
          t.purpose,
          t.remarks,
          t.processedByName,
        ]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }
    if (fromDate) {
      const start = new Date(`${fromDate}T00:00:00.000+05:30`);
      if (!isNaN(start.getTime())) list = list.filter((t) => new Date(t.transactionDate) >= start);
    }
    if (toDate) {
      const end = new Date(`${toDate}T23:59:59.999+05:30`);
      if (!isNaN(end.getTime())) list = list.filter((t) => new Date(t.transactionDate) <= end);
    }

    list.sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate));
    const { slice, pagination } = paginateArray(list, page, limit);
    const issues = slice.map((t) => serializeDemoIssueRecord(store, t));

    res.json({
      success: true,
      issues,
      summary: {
        totalIssues: list.length,
        totalQuantityIssued: list.reduce((s, t) => s + (t.quantity || 0), 0),
      },
      pagination,
    });
  });

  issueHistoryRouter.get('/:id', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const idParam = String(req.params.id);
    const txn = store.transactions.find(
      (t) =>
        t.type === TRANSACTION_TYPES.TRANSFER_IN &&
        (String(t._id) === idParam || t.transferId === idParam || t.transactionId === idParam)
    );
    if (!txn) return res.status(404).json({ success: false, message: 'Issue history record not found.' });

    const role = req.user.role;
    if (WIP_ROLES.includes(role) && txn.destinationTeam !== role) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You can only view your own team issue history records.',
      });
    }

    res.json({ success: true, issue: serializeDemoIssueRecord(store, txn) });
  });

  // =========================================================================
  // 4. NOTIFICATIONS ROUTER (/api/notifications)
  // =========================================================================
  const notificationsRouter = express.Router();

  const READ_RETENTION_DAYS = 7;
  const READ_RETENTION_MS = READ_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const pruneExpiredDemoNotifications = (store) => {
    const cutoffMs = Date.now() - READ_RETENTION_MS;
    store.notifications = (store.notifications || []).filter(
      (n) => !(n.read && n.readAt && new Date(n.readAt).getTime() <= cutoffMs)
    );
  };

  notificationsRouter.get('/', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    pruneExpiredDemoNotifications(store);
    const role = req.user.role;
    const isAdmin = role === 'ADMIN';
    const isWip = WIP_ROLES.includes(role);
    const { team = 'ALL', unreadOnly = 'false', status = 'ALL', q = '', page = 1, limit = 10 } = req.query;

    let scoped = [...(store.notifications || [])];
    if (isWip || !isAdmin) {
      scoped = scoped.filter((n) => n.recipientTeam === role);
    } else if (team && team !== 'ALL') {
      const norm = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (USER_ROLES.includes(norm) || BALANCE_OWNING_TEAMS.includes(norm)) {
        scoped = scoped.filter((n) => n.recipientTeam === norm);
      }
    }

    const unreadCount = scoped.filter((n) => !n.read).length;
    if (unreadOnly === 'true' || status === 'UNREAD') {
      scoped = scoped.filter((n) => !n.read);
    } else if (status === 'READ') {
      scoped = scoped.filter((n) => n.read);
    }

    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      scoped = scoped.filter((n) =>
        [
          n.title,
          n.message,
          n.itemName,
          n.partNumber,
          n.mpn,
          n.barcode,
          n.poNumber,
          n.requestId,
          n.transactionId,
          n.transferId,
          n.supplierName,
          n.supplierLocation,
          n.destinationTeamLabel,
          n.cancellationReason,
          n.createdByTeamLabel,
          n.recipientTeamLabel,
        ]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }

    scoped.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const { slice, pagination } = paginateArray(scoped, page, limit);
    res.json({
      success: true,
      notifications: slice,
      unreadCount,
      readRetentionDays: READ_RETENTION_DAYS,
      pagination,
    });
  });

  notificationsRouter.patch('/read-all', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    pruneExpiredDemoNotifications(store);
    const role = req.user.role;
    const now = new Date();
    (store.notifications || []).forEach((n) => {
      if (!n.read && (role === 'ADMIN' || n.recipientTeam === role)) {
        n.read = true;
        n.readAt = now;
        n.readBy = req.user._id;
      }
    });
    res.json({ success: true, unreadCount: 0 });
  });

  notificationsRouter.patch('/:id/read', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    pruneExpiredDemoNotifications(store);
    const notif = (store.notifications || []).find((n) => String(n._id) === String(req.params.id));
    if (!notif) {
      return res.status(404).json({ success: false, message: 'Notification not found' });
    }
    const role = req.user.role;
    if (role !== 'ADMIN' && notif.recipientTeam !== role) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You cannot access another team notification.',
      });
    }
    if (!notif.read) {
      notif.read = true;
      notif.readAt = new Date();
      notif.readBy = req.user._id;
    }
    const unreadCount = (store.notifications || []).filter(
      (n) => !n.read && (role === 'ADMIN' || n.recipientTeam === role)
    ).length;
    res.json({ success: true, notification: notif, unreadCount });
  });

  return {
    teamInventoryRouter,
    teamLocationsRouter,
    issueHistoryRouter,
    notificationsRouter,
  };
};

module.exports = { createDemoTeamRouters };
