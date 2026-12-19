const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const Settings = require('../models/Settings');
const { PREDEFINED_PROGRAMS, WIP_ROLES } = require('../config/constants');
const { mergeKnownPrograms } = require('../utils/programHelper');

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

// @desc    Search real-time component availability across MongoDB inventory (aggregated per Part Number)
// @route   GET /api/availability
// @access  Private (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const checkAvailability = async (req, res, next) => {
  try {
    const {
      q,
      program,
      availability = 'ALL',
      sortBy = 'partNumber',
      sortOrder = 'asc',
      page = 1,
      limit = 10,
    } = req.query;

    const baseQuery = { active: true };
    if (program && program !== 'ALL') {
      baseQuery.program = program;
    }

    const projection =
      '_id partNumber mpn trackingId barcode program poNumber availableQuantity minStockThreshold trackingMode lastInwardDate createdAt';

    let matchedPartNumbersSet = null;
    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const matchedHits = await InventoryRecord.find(
        {
          ...baseQuery,
          $or: [
            { partNumber: searchRegex },
            { mpn: searchRegex },
            { trackingId: searchRegex },
            { barcode: searchRegex },
          ],
        },
        'partNumber'
      ).lean();

      matchedPartNumbersSet = new Set(
        matchedHits.map((r) => String(r.partNumber || '').trim().toUpperCase()).filter(Boolean)
      );
      if (matchedPartNumbersSet.size === 0) {
        baseQuery.partNumber = { $in: [] };
      } else {
        baseQuery.partNumber = { $in: Array.from(matchedPartNumbersSet) };
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const [matchingRecords, allProgramsRaw, settingsDoc] = await Promise.all([
      InventoryRecord.find(baseQuery, projection).lean(),
      InventoryRecord.distinct('program', { active: true }),
      Settings.findOne().select('allowedPrograms').lean(),
    ]);

    const isWip = WIP_ROLES.includes(req.user?.role);
    const recordIds = matchingRecords.map((r) => r._id);
    const balanceQuery =
      recordIds.length === 0
        ? null
        : isWip
        ? { inventoryRecord: { $in: recordIds }, owningTeam: req.user.role, active: true }
        : { inventoryRecord: { $in: recordIds }, active: true };

    const teamBalances = balanceQuery ? await TeamInventory.find(balanceQuery).lean() : [];
    const breakdownByRecordId = new Map();
    teamBalances.forEach((b) => {
      const idStr = String(b.inventoryRecord);
      if (!breakdownByRecordId.has(idStr)) {
        breakdownByRecordId.set(idStr, { WIP_PROTO: 0, WIP_VIPRA: 0, WIP_WARRANTY: 0 });
      }
      if (breakdownByRecordId.get(idStr)[b.owningTeam] !== undefined) {
        breakdownByRecordId.get(idStr)[b.owningTeam] += Number(b.availableQuantity) || 0;
      }
    });

    // Aggregate all matching active inventory records by normalized Part Number
    const groupedMap = new Map();
    for (const rec of matchingRecords) {
      const normPart = String(rec.partNumber || '').trim().toUpperCase();
      if (!normPart) continue;
      if (!groupedMap.has(normPart)) groupedMap.set(normPart, []);
      groupedMap.get(normPart).push(rec);
    }

    let aggregatedItems = Array.from(groupedMap.entries()).map(([normPart, recs]) => {
      const sortedLots = [...recs].sort((a, b) => {
        const qtyDiff = (Number(b.availableQuantity) || 0) - (Number(a.availableQuantity) || 0);
        if (qtyDiff !== 0) return qtyDiff;
        const timeDiff =
          new Date(b.lastInwardDate || b.createdAt || 0).getTime() -
          new Date(a.lastInwardDate || a.createdAt || 0).getTime();
        if (timeDiff !== 0) return timeDiff;
        return String(b._id).localeCompare(String(a._id));
      });

      const primary = sortedLots[0];
      const totalFlaAvailable = recs.reduce((s, r) => s + (Number(r.availableQuantity) || 0), 0);
      const minStockThreshold = Math.max(
        ...recs.map((r) => (Number.isFinite(Number(r.minStockThreshold)) ? Number(r.minStockThreshold) : 10))
      );

      const uniqueMpns = Array.from(new Set(recs.map((r) => String(r.mpn || '').trim()).filter(Boolean)));
      const uniquePrograms = Array.from(new Set(recs.map((r) => String(r.program || '').trim()).filter(Boolean)));
      const uniqueTrackingIds = Array.from(
        new Set(recs.map((r) => String(r.trackingId || '').trim()).filter(Boolean))
      );

      let wipProtoStock = 0;
      let wipVipraStock = 0;
      let wipWarrantyStock = 0;
      for (const r of recs) {
        const b = breakdownByRecordId.get(String(r._id));
        if (b) {
          wipProtoStock += b.WIP_PROTO || 0;
          wipVipraStock += b.WIP_VIPRA || 0;
          wipWarrantyStock += b.WIP_WARRANTY || 0;
        }
      }

      const base = {
        _id: primary._id,
        inventoryRecordIds: recs.map((r) => r._id),
        recordCount: recs.length,
        partNumber: normPart,
        mpn: uniqueMpns.join(', ') || primary.mpn || '',
        trackingId:
          uniqueTrackingIds.length === 0
            ? ''
            : uniqueTrackingIds.length === 1
            ? uniqueTrackingIds[0]
            : `${uniqueTrackingIds[0]} (+${uniqueTrackingIds.length - 1})`,
        barcode: recs.length === 1 ? primary.barcode : '',
        program: uniquePrograms.join(', ') || primary.program || 'Not Assigned',
        poNumber: primary.poNumber || '',
        trackingMode: primary.trackingMode || 'QUANTITY',
        availableQuantity: totalFlaAvailable,
        minStockThreshold,
        lastInwardDate: primary.lastInwardDate,
        flaCentralAvailable: totalFlaAvailable,
        availability: computeAvailabilityStatus(totalFlaAvailable, minStockThreshold),
      };

      if (isWip) {
        const myTeamMap = {
          WIP_PROTO: wipProtoStock,
          WIP_VIPRA: wipVipraStock,
          WIP_WARRANTY: wipWarrantyStock,
        };
        return { ...base, myTeamStock: myTeamMap[req.user.role] || 0 };
      }

      return {
        ...base,
        wipProtoStock,
        wipVipraStock,
        wipWarrantyStock,
        totalConsolidatedStock: totalFlaAvailable + wipProtoStock + wipVipraStock + wipWarrantyStock,
      };
    });

    const availNorm = String(availability || 'ALL').trim().toUpperCase().replace(/\s+/g, '_');
    if (availNorm === 'AVAILABLE') {
      aggregatedItems = aggregatedItems.filter((i) => i.availableQuantity > i.minStockThreshold);
    } else if (availNorm === 'IN_STOCK') {
      aggregatedItems = aggregatedItems.filter((i) => i.availableQuantity > 0);
    } else if (availNorm === 'LOW_STOCK') {
      aggregatedItems = aggregatedItems.filter(
        (i) => i.availableQuantity > 0 && i.availableQuantity <= i.minStockThreshold
      );
    } else if (availNorm === 'OUT_OF_STOCK') {
      aggregatedItems = aggregatedItems.filter((i) => i.availableQuantity === 0);
    }

    const allowedSortFields = ['partNumber', 'mpn', 'trackingId', 'program', 'availableQuantity'];
    const safeSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'partNumber';
    const dir = sortOrder === 'desc' ? -1 : 1;
    aggregatedItems.sort((a, b) => {
      if (safeSortBy === 'availableQuantity') {
        return ((a.availableQuantity || 0) - (b.availableQuantity || 0)) * dir;
      }
      return String(a[safeSortBy] || '').localeCompare(String(b[safeSortBy] || '')) * dir;
    });

    const totalItems = aggregatedItems.length;
    const totalPages = Math.ceil(totalItems / limitNum) || 1;
    const skip = (pageNum - 1) * limitNum;
    const items = aggregatedItems.slice(skip, skip + limitNum);

    const availablePrograms = mergeKnownPrograms(
      PREDEFINED_PROGRAMS,
      settingsDoc?.allowedPrograms || [],
      allProgramsRaw
    );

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
        availablePrograms,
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
