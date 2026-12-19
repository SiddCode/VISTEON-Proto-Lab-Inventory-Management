const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const { PREDEFINED_PROGRAMS, WIP_ROLES } = require('../config/constants');
const { getActiveFlaRackNamesSet } = require('../utils/flaRackHelper');

/**
 * Compute normalized Availability label from quantity & threshold:
 * - availableQuantity === 0 -> 'Out of Stock'
 * - 0 < availableQuantity <= minStockThreshold -> 'Low Stock'
 * - availableQuantity > minStockThreshold -> 'Available'
 */
const computeAvailabilityStatus = (availableQuantity, minStockThreshold) => {
  if (availableQuantity <= 0) return 'Out of Stock';
  if (availableQuantity <= minStockThreshold) return 'Low Stock';
  return 'Available';
};

// @desc    Search real-time component availability across MongoDB inventory (All 5 accounts)
// @route   GET /api/availability
// @access  Private (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const checkAvailability = async (req, res, next) => {
  try {
    const {
      q,
      program,
      rack,
      bin,
      availability = 'ALL',
      sortBy = 'partNumber',
      sortOrder = 'asc',
      page = 1,
      limit = 10,
    } = req.query;

    const query = { active: true };

    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      query.$or = [
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { trackingId: searchRegex },
        { barcode: searchRegex },
      ];
    }

    if (program && program !== 'ALL') {
      query.program = program;
    }

    if (rack && rack !== 'ALL') {
      query.rack = rack.trim().toUpperCase();
    }

    if (bin && bin !== 'ALL') {
      query.bin = bin.trim().toUpperCase();
    }

    if (availability === 'AVAILABLE') {
      query.$expr = { $gt: ['$availableQuantity', '$minStockThreshold'] };
    } else if (availability === 'IN_STOCK') {
      query.availableQuantity = { $gt: 0 };
    } else if (availability === 'LOW_STOCK') {
      query.$expr = {
        $and: [
          { $gt: ['$availableQuantity', 0] },
          { $lte: ['$availableQuantity', '$minStockThreshold'] },
        ],
      };
    } else if (availability === 'OUT_OF_STOCK') {
      query.availableQuantity = 0;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const allowedSortFields = ['partNumber', 'mpn', 'trackingId', 'program', 'availableQuantity', 'rack', 'bin'];
    const safeSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'partNumber';
    const sortOptions = { [safeSortBy]: sortOrder === 'desc' ? -1 : 1 };

    // Project only non-sensitive availability fields
    const projection =
      '_id partNumber mpn trackingId barcode program poNumber availableQuantity minStockThreshold trackingMode rack bin storageBox';

    const [rawItems, totalItems, distinctRacks, distinctBins] = await Promise.all([
      InventoryRecord.find(query, projection)
        .sort(sortOptions)
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryRecord.countDocuments(query),
      InventoryRecord.distinct('rack', { active: true }),
      InventoryRecord.distinct('bin', { active: true }),
    ]);

    const itemsBase = rawItems.map((item) => ({
      ...item,
      flaCentralAvailable: item.availableQuantity,
      availability: computeAvailabilityStatus(item.availableQuantity, item.minStockThreshold),
    }));

    const isWip = WIP_ROLES.includes(req.user?.role);
    const recordIds = itemsBase.map((i) => i._id);
    const balanceQuery = isWip
      ? { inventoryRecord: { $in: recordIds }, owningTeam: req.user.role, active: true }
      : { inventoryRecord: { $in: recordIds }, active: true };

    const teamBalances = await TeamInventory.find(balanceQuery).lean();
    const breakdownMap = new Map();
    teamBalances.forEach((b) => {
      const idStr = String(b.inventoryRecord);
      if (!breakdownMap.has(idStr)) {
        breakdownMap.set(idStr, { FLA: 0, WIP_PROTO: 0, WIP_VIPRA: 0, WIP_WARRANTY: 0 });
      }
      breakdownMap.get(idStr)[b.owningTeam] = b.availableQuantity || 0;
    });

    const items = itemsBase.map((item) => {
      const b = breakdownMap.get(String(item._id)) || {
        FLA: item.availableQuantity || 0,
        WIP_PROTO: 0,
        WIP_VIPRA: 0,
        WIP_WARRANTY: 0,
      };
      if (isWip) {
        // WIP accounts only see FLA Central Available (for requests) and their own team's balance
        return {
          ...item,
          myTeamStock: b[req.user.role] || 0,
        };
      }
      // ADMIN and FLA see consolidated 4-inventory breakdown
      return {
        ...item,
        wipProtoStock: b.WIP_PROTO || 0,
        wipVipraStock: b.WIP_VIPRA || 0,
        wipWarrantyStock: b.WIP_WARRANTY || 0,
        totalConsolidatedStock:
          (item.availableQuantity || 0) +
          (b.WIP_PROTO || 0) +
          (b.WIP_VIPRA || 0) +
          (b.WIP_WARRANTY || 0),
      };
    });

    const totalPages = Math.ceil(totalItems / limitNum) || 1;
    const activeFlaRackSet = await getActiveFlaRackNamesSet();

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
        availablePrograms: PREDEFINED_PROGRAMS,
        availableRacks: Array.from(new Set([...activeFlaRackSet, ...distinctRacks.filter(Boolean)])).sort(),
        availableBins: distinctBins.filter(Boolean).sort(),
      },
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  checkAvailability,
  computeAvailabilityStatus,
};
