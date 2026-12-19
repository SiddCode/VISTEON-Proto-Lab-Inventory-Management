const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const TeamStorageLocation = require('../models/TeamStorageLocation');
const StockTransaction = require('../models/StockTransaction');
const Settings = require('../models/Settings');
const {
  TRANSACTION_TYPES,
  DEFAULT_PROGRAM,
  PREDEFINED_PROGRAMS,
  PREDEFINED_RACKS,
  ALLOWED_RACKS_UPPER,
  TRACKING_MODES,
} = require('../config/constants');
const {
  mergeKnownPrograms,
  resolveProgramSelection,
  resolveWipDestination,
} = require('../utils/programHelper');

const isValidFlaRack = async (cleanRack) => {
  if (!cleanRack) return false;
  if (ALLOWED_RACKS_UPPER.includes(cleanRack)) return true;
  const customFlaRack = await TeamStorageLocation.exists({
    owningTeam: 'FLA',
    normalizedName: cleanRack,
    active: true,
  });
  return Boolean(customFlaRack);
};
const { createTeamNotification } = require('./notificationController');

// Generate unique transaction ID
const generateTxnId = (type) => {
  const prefix = type === TRANSACTION_TYPES.INWARD ? 'TXN-INW' : 'TXN-OUT';
  const timestamp = Date.now().toString().slice(-6);
  const random = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${timestamp}-${random}`;
};

// Generate unique barcode identifier (Code 128 compliant)
const generateUniqueBarcode = () => {
  const timestamp = Date.now().toString().slice(-6);
  const random = Math.floor(1000 + Math.random() * 9000);
  return `VIS-BC-${timestamp}-${random}`;
};

// Generate guaranteed-unique Code 128 barcode verified against DB and optional in-memory set
const generateGuaranteedUniqueBarcode = async (usedBarcodesSet = null) => {
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = generateUniqueBarcode();
    if (usedBarcodesSet && usedBarcodesSet.has(candidate)) {
      continue;
    }
    const exists = await InventoryRecord.exists({ barcode: candidate });
    if (!exists) {
      if (usedBarcodesSet) {
        usedBarcodesSet.add(candidate);
      }
      return candidate;
    }
  }
  // Fallback with high-entropy suffix if 25 sequential attempts collide
  const fallback = `VIS-BC-${Date.now().toString().slice(-6)}-${Math.floor(100000 + Math.random() * 900000)}`;
  if (usedBarcodesSet) {
    usedBarcodesSet.add(fallback);
  }
  return fallback;
};

// @desc    Get inventory list with search, filters, pagination
// @route   GET /api/inventory
// @access  Private
const getInventory = async (req, res, next) => {
  try {
    const {
      q,
      program,
      destinationTeam,
      rack,
      bin,
      storageBox,
      stockStatus,
      sortBy = 'lastInwardDate',
      sortOrder = 'desc',
      page = 1,
      limit = 10,
    } = req.query;

    const query = { active: true };

    // Search by Part Number, MPN, Tracking ID, Barcode, PO Number, Rack, Bin, or Box
    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      query.$or = [
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { supplierName: searchRegex },
        { trackingId: searchRegex },
        { barcode: searchRegex },
        { poNumber: searchRegex },
        { rack: searchRegex },
        { bin: searchRegex },
        { storageBox: searchRegex },
      ];
    }

    // Program filter
    if (program && program !== 'ALL') {
      query.program = program;
    }

    // Destination Team filter
    if (destinationTeam && destinationTeam !== 'ALL') {
      query.destinationTeam = destinationTeam;
    }

    // Rack filter
    if (rack && rack !== 'ALL') {
      query.rack = rack.toUpperCase().trim();
    }

    // Bin filter
    if (bin && bin !== 'ALL') {
      query.bin = bin.toUpperCase().trim();
    }

    // Storage Box filter (legacy compatibility)
    if (storageBox && storageBox !== 'ALL') {
      query.storageBox = storageBox.toUpperCase().trim();
    }

    // Stock Status filter
    if (stockStatus === 'IN_STOCK') {
      query.availableQuantity = { $gt: 0 };
    } else if (stockStatus === 'LOW_STOCK') {
      // Individual threshold comparison: availableQuantity <= minStockThreshold AND availableQuantity > 0
      query.$expr = {
        $and: [
          { $gt: ['$availableQuantity', 0] },
          { $lte: ['$availableQuantity', '$minStockThreshold'] },
        ],
      };
    } else if (stockStatus === 'OUT_OF_STOCK' || stockStatus === 'CRITICAL_STOCK') {
      query.availableQuantity = 0;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const allowedSortFields = [
      'lastInwardDate',
      'partNumber',
      'mpn',
      'trackingId',
      'barcode',
      'program',
      'availableQuantity',
      'minStockThreshold',
      'rack',
      'bin',
      'createdAt',
      'updatedAt',
    ];
    const safeSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'lastInwardDate';
    const dir = sortOrder === 'asc' ? 1 : -1;
    const sortOptions = { [safeSortBy]: dir, _id: -1 };

    const binQuery = { active: true };
    if (rack && rack !== 'ALL') {
      binQuery.rack = rack.toUpperCase().trim();
    }

    const [items, totalItems, distinctPrograms, distinctRacks, distinctBins, distinctBoxes, settingsDoc] = await Promise.all([
      InventoryRecord.find(query)
        .sort(sortOptions)
        .skip(skip)
        .limit(limitNum)
        .populate('createdBy', 'name email')
        .populate('updatedBy', 'name email'),
      InventoryRecord.countDocuments(query),
      InventoryRecord.distinct('program', { active: true }),
      InventoryRecord.distinct('rack', { active: true }),
      InventoryRecord.distinct('bin', binQuery),
      InventoryRecord.distinct('storageBox', { active: true }),
      Settings.findOne().select('allowedPrograms').lean(),
    ]);

    const mergedPrograms = mergeKnownPrograms(
      PREDEFINED_PROGRAMS,
      settingsDoc?.allowedPrograms || [],
      distinctPrograms
    );

    const totalPages = Math.ceil(totalItems / limitNum) || 1;

    res.json({
      success: true,
      items,
      pagination: {
        totalItems,
        totalPages,
        currentPage: pageNum,
        limit: limitNum,
      },
      filters: {
        availablePrograms: mergedPrograms,
        availableRacks: distinctRacks.filter(Boolean).sort(),
        availableBins: distinctBins.filter(Boolean).sort(),
        availableBoxes: distinctBoxes.filter(Boolean).sort(),
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get saved + predefined programs list (all authenticated roles)
// @route   GET /api/inventory/programs
// @access  Private
const getPrograms = async (req, res, next) => {
  try {
    const [settingsDoc, distinctPrograms] = await Promise.all([
      Settings.findOne().select('allowedPrograms').lean(),
      InventoryRecord.distinct('program', { active: true }),
    ]);

    const programs = mergeKnownPrograms(
      PREDEFINED_PROGRAMS,
      settingsDoc?.allowedPrograms || [],
      distinctPrograms
    );

    res.json({
      success: true,
      defaultProgram: DEFAULT_PROGRAM,
      programs,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get single inventory record & its transaction history
// @route   GET /api/inventory/:id
// @access  Private
const getInventoryById = async (req, res, next) => {
  try {
    const item = await InventoryRecord.findById(req.params.id)
      .populate('createdBy', 'name email')
      .populate('updatedBy', 'name email');

    if (!item || !item.active) {
      return res.status(404).json({
        success: false,
        message: 'Inventory record not found',
      });
    }

    // Fetch related stock transactions
    const transactions = await StockTransaction.find({ inventoryRecord: item._id })
      .sort({ transactionDate: -1 })
      .limit(20)
      .populate('processedBy', 'name email');

    res.json({
      success: true,
      item,
      transactions,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Register a new component (Create Part)
// @route   POST /api/inventory
// @access  Private
const createPart = async (req, res, next) => {
  try {
    const {
      partNumber,
      mpn,
      supplierName,
      trackingId,
      program,
      customProgram,
      destination,
      destinationTeam: rawDestinationTeam,
      poNumber,
      quantity,
      availableQuantity,
      minStockThreshold,
      rack,
      bin,
      storageBox,
      remarks,
      trackingMode,
    } = req.body;

    const initialQty = quantity !== undefined ? quantity : availableQuantity;

    // Validation (Tracking ID is optional; never fabricate a placeholder)
    if (!partNumber || !mpn || initialQty === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: Part Number, MPN, Quantity',
      });
    }

    // Validate mandatory Destination team via canonical team definitions (never raw frontend IDs)
    let destInfo;
    try {
      destInfo = resolveWipDestination(destination !== undefined ? destination : rawDestinationTeam, {
        required: true,
      });
    } catch (destErr) {
      return res.status(destErr.statusCode || 400).json({
        success: false,
        message: destErr.message,
      });
    }

    // Load saved programs so custom programs persist & duplicate names are blocked
    let settingsDoc = await Settings.findOne();
    if (!settingsDoc) {
      settingsDoc = await Settings.create({
        companyName: 'VISTEON',
        allowedPrograms: PREDEFINED_PROGRAMS,
        defaultBoxPrefix: 'BOX-',
        lowStockThreshold: 10,
      });
    }

    let resolvedProgram;
    try {
      resolvedProgram = resolveProgramSelection({
        program,
        customProgram,
        existingPrograms: settingsDoc.allowedPrograms || [],
      });
    } catch (progErr) {
      return res.status(progErr.statusCode || 400).json({
        success: false,
        message: progErr.message,
      });
    }

    // Parse Rack and Bin
    let cleanRack = rack ? rack.trim().toUpperCase() : '';
    let cleanBin = bin ? bin.trim().toUpperCase() : '';

    if ((!cleanRack || !cleanBin) && storageBox) {
      if (storageBox.includes('/')) {
        const parts = storageBox.split('/');
        cleanRack = cleanRack || parts[0].trim().toUpperCase();
        cleanBin = cleanBin || parts[1].trim().toUpperCase() || 'BIN-01';
      } else {
        cleanBin = cleanBin || storageBox.trim().toUpperCase() || 'BIN-01';
      }
    }

    if (!(await isValidFlaRack(cleanRack))) {
      return res.status(400).json({
        success: false,
        message: `Invalid Rack '${cleanRack || 'Missing'}'. Allowed racks include: ${PREDEFINED_RACKS.join(', ')}.`,
      });
    }

    if (!cleanBin) cleanBin = 'BIN-01';
    const combinedLocation = `${cleanRack} / ${cleanBin}`;

    const cleanPartNumber = partNumber.trim().toUpperCase();
    const cleanMpn = mpn.trim().toUpperCase();
    const cleanSupplierName = supplierName ? String(supplierName).trim() : '';
    const cleanTrackingId = trackingId ? String(trackingId).trim().toUpperCase() : '';
    const cleanPoNumber = poNumber ? String(poNumber).trim().toUpperCase() : '';
    // Always generate a unique Code 128 barcode safely on the backend (manual entry disallowed)
    const cleanBarcode = await generateGuaranteedUniqueBarcode();
    const parsedQty = Number(initialQty);
    const parsedThreshold = minStockThreshold !== undefined && minStockThreshold !== '' 
      ? Number(minStockThreshold) 
      : 10;

    if (isNaN(parsedQty) || parsedQty < 0) {
      return res.status(400).json({
        success: false,
        message: 'Quantity must be a valid non-negative number',
      });
    }

    if (isNaN(parsedThreshold) || parsedThreshold < 0) {
      return res.status(400).json({
        success: false,
        message: 'Minimum Stock Threshold must be a non-negative number',
      });
    }

    // Check Tracking ID uniqueness when supplied
    if (cleanTrackingId) {
      const existingTracking = await InventoryRecord.findOne({ trackingId: cleanTrackingId });
      if (existingTracking) {
        return res.status(400).json({
          success: false,
          message: `Tracking ID '${cleanTrackingId}' is already registered in the system. Tracking IDs must be strictly unique.`,
        });
      }
    }

    // Always use authoritative current server timestamp for inward creation (never trust client date)
    const effectiveDate = new Date();

    // Create the inventory record (stock enters FLA Central Inventory; WIP team receives only after physical issue)
    const newRecord = await InventoryRecord.create({
      partNumber: cleanPartNumber,
      mpn: cleanMpn,
      supplierName: cleanSupplierName,
      trackingId: cleanTrackingId,
      barcode: cleanBarcode,
      program: resolvedProgram.program,
      destinationTeam: destInfo.destinationTeam,
      destinationTeamLabel: destInfo.destinationTeamLabel,
      poNumber: cleanPoNumber,
      trackingMode: trackingMode || 'QUANTITY',
      availableQuantity: parsedQty,
      minStockThreshold: parsedThreshold,
      rack: cleanRack,
      bin: cleanBin,
      storageBox: combinedLocation,
      remarks: remarks ? remarks.trim() : '',
      lastInwardDate: effectiveDate,
      createdBy: req.user?._id,
      updatedBy: req.user?._id,
    });

    // Save newly created custom program into persistent Settings so future items reuse it
    if (resolvedProgram.isNewCustom) {
      await Settings.updateOne(
        { _id: settingsDoc._id },
        { $addToSet: { allowedPrograms: resolvedProgram.program } }
      );
    }

    // Create FLA Central Inventory balance
    await TeamInventory.create({
      inventoryRecord: newRecord._id,
      owningTeam: 'FLA',
      availableQuantity: parsedQty,
      receivedQuantity: parsedQty,
      assignedLocation: combinedLocation,
      rack: cleanRack,
      pin: cleanBin,
      bin: cleanBin,
      locationStatus: 'ASSIGNED',
      locationAssignedAt: effectiveDate,
      locationAssignedBy: req.user?._id,
      locationAssignedByName: req.user?.name || 'FLA',
      receivedDate: effectiveDate,
      lastTransferredBy: req.user?._id,
      active: true,
    });

    // Create initial INWARD movement transaction if quantity > 0
    if (parsedQty > 0) {
      await StockTransaction.create({
        transactionId: generateTxnId(TRANSACTION_TYPES.INWARD),
        type: TRANSACTION_TYPES.INWARD,
        inventoryRecord: newRecord._id,
        partNumber: cleanPartNumber,
        mpn: cleanMpn,
        trackingId: cleanTrackingId,
        barcode: cleanBarcode,
        program: resolvedProgram.program,
        rack: cleanRack,
        bin: cleanBin,
        storageBox: combinedLocation,
        quantity: parsedQty,
        transactionDate: effectiveDate,
        destinationTeam: 'FLA',
        poNumber: cleanPoNumber,
        referenceNumber: cleanPoNumber || '',
        remarks: remarks ? `Initial Registration: ${remarks.trim()}` : 'Initial Part Registration',
        processedBy: req.user?._id,
        processedByName: req.user?.name || 'System Operator',
      });
    }

    // Create persistent notification for the target WIP destination team (idempotent via dedupeKey)
    await createTeamNotification({
      inventoryRecord: newRecord,
      actorUser: req.user,
      destinationTeam: destInfo.destinationTeam,
      destinationTeamLabel: destInfo.destinationTeamLabel,
      dedupeKey: `fla-inward:${cleanTrackingId || newRecord._id}`,
    });

    res.status(201).json({
      success: true,
      message: `Part ${cleanPartNumber}${cleanTrackingId ? ` (${cleanTrackingId})` : ''} registered for ${destInfo.destinationTeamLabel} with ${parsedQty} units. Barcode: ${cleanBarcode}`,
      item: newRecord,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Update permitted metadata of inventory record (No silent stock editing allowed!)
// @route   PATCH /api/inventory/:id
// @access  Private
const updatePart = async (req, res, next) => {
  try {
    const item = await InventoryRecord.findById(req.params.id);
    if (!item || !item.active) {
      return res.status(404).json({ success: false, message: 'Inventory record not found' });
    }

    // Prevent silent stock modifications
    if (req.body.availableQuantity !== undefined && Number(req.body.availableQuantity) !== item.availableQuantity) {
      return res.status(400).json({
        success: false,
        message: 'Direct stock quantity adjustment is prohibited. Use "Receive Stock" or "New Outward" workflows to maintain complete audit history.',
      });
    }

    const {
      partNumber,
      mpn,
      supplierName,
      trackingId,
      trackingMode,
      rack,
      bin,
      storageBox,
      minStockThreshold,
      remarks,
      program,
      customProgram,
      destination,
      poNumber,
    } = req.body;

    if (partNumber !== undefined) {
      const cleanPart = String(partNumber).trim().toUpperCase();
      if (!cleanPart) {
        return res.status(400).json({ success: false, message: 'Part Number is required' });
      }
      item.partNumber = cleanPart;
    }

    if (mpn !== undefined) {
      const cleanMpnVal = String(mpn).trim().toUpperCase();
      if (!cleanMpnVal) {
        return res.status(400).json({ success: false, message: 'MPN is required' });
      }
      item.mpn = cleanMpnVal;
    }

    if (supplierName !== undefined) {
      item.supplierName = supplierName ? String(supplierName).trim() : '';
    }

    if (trackingId !== undefined) {
      const cleanTrkVal = trackingId ? String(trackingId).trim().toUpperCase() : '';
      if (cleanTrkVal && cleanTrkVal !== (item.trackingId || '').toUpperCase()) {
        const dupTrk = await InventoryRecord.findOne({ trackingId: cleanTrkVal, _id: { $ne: item._id } });
        if (dupTrk) {
          return res.status(409).json({
            success: false,
            message: `Tracking ID '${cleanTrkVal}' is already assigned to another inventory record.`,
          });
        }
      }
      item.trackingId = cleanTrkVal;
    }

    if (trackingMode !== undefined) {
      const cleanMode = String(trackingMode).trim().toUpperCase();
      if (Object.values(TRACKING_MODES).includes(cleanMode)) {
        item.trackingMode = cleanMode;
      }
    }

    if (rack) {
      const cleanRack = rack.trim().toUpperCase();
      if (cleanRack !== item.rack && !(await isValidFlaRack(cleanRack))) {
        return res.status(400).json({
          success: false,
          message: `Invalid Rack '${cleanRack}'. Allowed racks include: ${PREDEFINED_RACKS.join(', ')}.`,
        });
      }
      item.rack = cleanRack;
    }
    if (bin) {
      item.bin = bin.trim().toUpperCase();
    }
    if (storageBox && (!rack || !bin)) {
      if (storageBox.includes('/')) {
        const parts = storageBox.split('/');
        item.rack = parts[0].trim().toUpperCase() || item.rack;
        item.bin = parts[1].trim().toUpperCase() || item.bin;
      } else {
        item.bin = storageBox.trim().toUpperCase();
      }
    }
    item.storageBox = `${item.rack} / ${item.bin}`;

    if (minStockThreshold !== undefined && minStockThreshold !== '') {
      const parsedThresh = Number(minStockThreshold);
      if (isNaN(parsedThresh) || parsedThresh < 0) {
        return res.status(400).json({
          success: false,
          message: 'Minimum Stock Threshold must be a valid non-negative number.',
        });
      }
      item.minStockThreshold = parsedThresh;
    }

    if (remarks !== undefined) {
      item.remarks = String(remarks).trim();
    }
    if (poNumber !== undefined) {
      item.poNumber = poNumber ? String(poNumber).trim().toUpperCase() : '';
    }
    if (program !== undefined) {
      const settingsDoc = await Settings.findOne();
      let resolvedProg;
      try {
        resolvedProg = resolveProgramSelection({
          program,
          customProgram,
          existingPrograms: settingsDoc?.allowedPrograms || [],
        });
      } catch (progErr) {
        return res.status(progErr.statusCode || 400).json({ success: false, message: progErr.message });
      }
      item.program = resolvedProg.program;
      if (resolvedProg.isNewCustom && settingsDoc) {
        await Settings.updateOne(
          { _id: settingsDoc._id },
          { $addToSet: { allowedPrograms: resolvedProg.program } }
        );
      }
    }
    if (destination !== undefined) {
      try {
        const destInfo = resolveWipDestination(destination, { required: false });
        if (destInfo.destinationTeam) {
          item.destinationTeam = destInfo.destinationTeam;
          item.destinationTeamLabel = destInfo.destinationTeamLabel;
        }
      } catch (destErr) {
        return res.status(destErr.statusCode || 400).json({ success: false, message: destErr.message });
      }
    }

    item.updatedBy = req.user?._id;
    await item.save();

    // Keep FLA TeamInventory location metadata synced
    await TeamInventory.updateOne(
      { inventoryRecord: item._id, owningTeam: 'FLA' },
      {
        $set: {
          rack: item.rack,
          pin: item.bin,
          bin: item.bin,
          assignedLocation: item.storageBox,
        },
      }
    );

    res.json({
      success: true,
      message: 'Inventory metadata updated successfully',
      item,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Deactivate / Delete part (Admin only)
// @route   DELETE /api/inventory/:id
// @access  Private/Admin
const deletePart = async (req, res, next) => {
  try {
    const item = await InventoryRecord.findById(req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Inventory record not found' });
    }

    item.active = false;
    item.updatedBy = req.user?._id;
    await item.save();

    // Keep FLA TeamInventory location metadata synced
    await TeamInventory.updateOne(
      { inventoryRecord: item._id, owningTeam: 'FLA' },
      {
        $set: {
          rack: item.rack,
          bin: item.bin,
          assignedLocation: item.storageBox,
        },
      }
    );

    res.json({
      success: true,
      message: `Part ${item.partNumber} (${item.trackingId}) deactivated successfully`,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getInventory,
  getPrograms,
  getInventoryById,
  createPart,
  updatePart,
  deletePart,
  generateTxnId,
  generateUniqueBarcode,
  generateGuaranteedUniqueBarcode,
  isValidFlaRack,
};
