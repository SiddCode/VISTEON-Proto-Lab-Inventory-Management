const express = require('express');
const path = require('path');
const stream = require('stream');
const multer = require('multer');
const ExcelJS = require('exceljs');
const {
  USER_ROLES,
  WIP_ROLES,
  WIP_TEAMS,
  ROLE_TO_TEAM,
  REQUEST_STATUSES,
} = require('../config/constants');
const { newObjectId, ensureDemoInitialized } = require('./demoStore');
const { protectDemo, authorizeDemo } = require('./demoMiddleware');
const {
  generateDemoRequestId,
  paginateArray,
  populateUserStub,
  recomputeDemoParentFromItems,
  executeDemoTeamTransfer,
  createDemoTeamNotification,
} = require('./demoHelpers');
const { buildCancellationNotificationData } = require('../utils/requestCancelHelper');
const { logInfo } = require('../config/logger');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const ALLOWED_EXTENSIONS = ['.xlsx', '.csv'];
const normalizeHeader = (h) => (h ? String(h).trim().toLowerCase().replace(/[\s._\/-]+/g, '') : '');
const extractCellText = (cellValue) => {
  if (cellValue === null || cellValue === undefined) return '';
  if (typeof cellValue === 'object') {
    if (cellValue.text !== undefined) return String(cellValue.text).trim();
    if (cellValue.result !== undefined) return String(cellValue.result).trim();
    if (Array.isArray(cellValue.richText)) return cellValue.richText.map((rt) => rt.text || '').join('').trim();
  }
  return String(cellValue).trim();
};

const createDemoRequestRouter = () => {
  const router = express.Router();

  const hydrateDemoRequest = (store, reqDoc) => {
    if (!reqDoc) return reqDoc;
    const partStockMap = new Map();
    const recMap = new Map();
    const lotsCountMap = new Map();

    for (const inv of store.inventoryRecords) {
      recMap.set(String(inv._id), inv);
      if (!inv.active) continue;
      const normPart = String(inv.partNumber || '').trim().toUpperCase();
      partStockMap.set(normPart, (partStockMap.get(normPart) || 0) + (Number(inv.availableQuantity) || 0));
      lotsCountMap.set(normPart, (lotsCountMap.get(normPart) || 0) + 1);
    }

    const buildInvStub = (invRef, fallbackPartNumber) => {
      if (!invRef) return null;
      const rawId = invRef._id ? String(invRef._id) : String(invRef);
      const matched = recMap.get(rawId) || (typeof invRef === 'object' ? invRef : null);
      const normPart = String((matched?.partNumber || fallbackPartNumber || '')).trim().toUpperCase();
      const combinedAvail = partStockMap.has(normPart)
        ? partStockMap.get(normPart)
        : (matched?.availableQuantity ?? 0);
      const lotCount = lotsCountMap.get(normPart) || 1;
      if (!matched) {
        return { _id: rawId, partNumber: normPart, availableQuantity: combinedAvail, recordCount: lotCount };
      }
      return {
        _id: matched._id,
        partNumber: matched.partNumber,
        mpn: matched.mpn,
        trackingId: matched.trackingId,
        barcode: matched.barcode,
        program: matched.program,
        availableQuantity: combinedAvail,
        minStockThreshold: matched.minStockThreshold,
        rack: matched.rack,
        bin: matched.bin,
        storageBox: lotCount > 1 ? `Multiple FLA Lots (${lotCount})` : (matched.storageBox || ''),
        trackingMode: matched.trackingMode,
        recordCount: lotCount,
      };
    };

    const hydratedItems = Array.isArray(reqDoc.items)
      ? reqDoc.items.map((it) => ({
          ...it,
          inventoryRecord: buildInvStub(it.inventoryRecord, it.partNumber),
        }))
      : [];

    return {
      ...reqDoc,
      inventoryRecord: buildInvStub(reqDoc.inventoryRecord, reqDoc.partNumber),
      items: hydratedItems,
      requestedBy: populateUserStub(store, reqDoc.requestedBy),
      reviewedBy: populateUserStub(store, reqDoc.reviewedBy),
      issuedBy: populateUserStub(store, reqDoc.issuedBy),
    };
  };

  const submitValidatedDemoRequest = ({
    req,
    rawItems,
    requiredDate,
    purpose = '',
    isBulkFlag = false,
    requestSource = 'CART',
    uploadedFilename = '',
  }) => {
    const store = ensureDemoInitialized();
    const requestingTeam = ROLE_TO_TEAM[req.user.role] || req.user.team;
    if (!WIP_TEAMS.includes(requestingTeam)) {
      const err = new Error('Only WIP teams (PROTO, VIPRA, WARRANTY) can submit component requests.');
      err.statusCode = 403;
      throw err;
    }
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      const err = new Error('Please add at least one valid component to your request.');
      err.statusCode = 400;
      throw err;
    }

    const reqDate = requiredDate ? new Date(requiredDate) : new Date(Date.now() + 2 * 86400 * 1000);
    if (isNaN(reqDate.getTime())) {
      const err = new Error('Invalid Required Date supplied.');
      err.statusCode = 400;
      throw err;
    }

    const seenIds = new Set();
    const requestItems = [];
    const itemErrors = [];
    let hasThresholdWarning = false;

    for (const raw of rawItems) {
      const idStr = String(raw.inventoryRecordId || raw.inventoryRecord || '');
      const qty = Number(raw.requestedQuantity ?? raw.requiredQuantity ?? raw.quantity);

      if (!idStr) {
        itemErrors.push('Missing inventoryRecordId.');
        continue;
      }
      if (seenIds.has(idStr)) {
        itemErrors.push('Duplicate component in single request submission.');
        continue;
      }
      seenIds.add(idStr);

      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
        itemErrors.push(`Invalid requested quantity '${qty}'. Must be a positive integer.`);
        continue;
      }

      const inv = store.inventoryRecords.find((r) => String(r._id) === idStr && r.active);
      if (!inv) {
        itemErrors.push(`Component '${idStr}' not found in FLA Central Inventory.`);
        continue;
      }
      const normPart = String(inv.partNumber || '').trim().toUpperCase();
      const matchingLots = store.inventoryRecords.filter(
        (r) => r.active && String(r.partNumber || '').trim().toUpperCase() === normPart
      );
      const combinedAvailable = matchingLots.reduce((s, r) => s + (Number(r.availableQuantity) || 0), 0);
      const combinedThreshold = Math.max(
        ...matchingLots.map((r) => (Number.isFinite(Number(r.minStockThreshold)) ? Number(r.minStockThreshold) : 0))
      );

      if (combinedAvailable <= 0) {
        itemErrors.push(`${inv.partNumber} is Out of Stock in FLA Central Inventory.`);
        continue;
      }
      if (qty > combinedAvailable) {
        itemErrors.push(
          `Only ${combinedAvailable} units available for ${inv.partNumber}. Requested ${qty}.`
        );
        continue;
      }

      const remainingAfter = combinedAvailable - qty;
      const thresholdTriggered = remainingAfter <= combinedThreshold;
      if (thresholdTriggered) hasThresholdWarning = true;

      requestItems.push({
        _id: newObjectId(),
        inventoryRecord: inv._id,
        partNumber: inv.partNumber,
        mpn: inv.mpn,
        trackingId: inv.trackingId,
        barcode: inv.barcode,
        program: inv.program,
        rack: inv.rack,
        bin: inv.bin,
        storageBox: inv.storageBox,
        requestedQuantity: qty,
        acceptedQuantity: 0,
        issuedQuantity: 0,
        status: REQUEST_STATUSES.PENDING,
        rejectionReason: '',
        flaRemarks: '',
        flaAvailableAtRequest: combinedAvailable,
        minStockThresholdAtRequest: combinedThreshold,
        remainingAfterRequest: remainingAfter,
        thresholdWarningTriggered: thresholdTriggered,
        thresholdWarningMessage: thresholdTriggered
          ? `Warning: This request will reduce stock below minimum threshold (${combinedThreshold}). Remaining: ${remainingAfter}.`
          : '',
        itemPurpose: String(raw.purpose || purpose || '').trim(),
        issueHistory: [],
      });
    }

    if (itemErrors.length > 0) {
      const err = new Error(itemErrors[0]);
      err.statusCode = 400;
      err.itemErrors = itemErrors;
      throw err;
    }

    const first = requestItems[0];
    const now = new Date();
    const newRequest = {
      _id: newObjectId(),
      requestId: generateDemoRequestId(),
      isBulk: isBulkFlag || requestItems.length > 1,
      itemCount: requestItems.length,
      items: requestItems,
      inventoryRecord: first.inventoryRecord,
      partNumber: requestItems.length === 1 ? first.partNumber : `${first.partNumber} (+${requestItems.length - 1} more)`,
      mpn: requestItems.length === 1 ? first.mpn : 'MULTIPLE',
      trackingId: requestItems.length === 1 ? first.trackingId : 'MULTIPLE',
      barcode: requestItems.length === 1 ? first.barcode : '',
      program: first.program,
      requestedQuantity: requestItems.reduce((s, i) => s + i.requestedQuantity, 0),
      acceptedQuantity: 0,
      issuedQuantity: 0,
      requestingTeam,
      requestedBy: req.user._id,
      requestedByName: req.user.name,
      requiredDate: reqDate,
      purpose: String(purpose || '').trim(),
      requestSource,
      uploadedFilename,
      hasThresholdWarning,
      status: REQUEST_STATUSES.PENDING,
      requestedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    store.requests.push(newRequest);
    return newRequest;
  };

  // -------------------------------------------------------------------------
  // UPLOAD ROUTES (must precede /:id)
  // -------------------------------------------------------------------------
  router.get('/upload/sample', protectDemo, authorizeDemo(...USER_ROLES), async (req, res, next) => {
    try {
      const store = ensureDemoInitialized();
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('BULK_REQUEST_TEMPLATE');
      sheet.columns = [
        { header: 'S.No', key: 'sno', width: 10 },
        { header: 'Part Number', key: 'partNumber', width: 22 },
        { header: 'MPN', key: 'mpn', width: 22 },
        { header: 'Required Quantity', key: 'requiredQuantity', width: 20 },
        { header: 'Purpose / Remarks', key: 'purpose', width: 34 },
      ];
      const activeSample = store.inventoryRecords.filter((r) => r.active && r.availableQuantity >= 5).slice(0, 3);
      activeSample.forEach((rec, idx) => {
        sheet.addRow({
          sno: idx + 1,
          partNumber: rec.partNumber,
          mpn: rec.mpn,
          requiredQuantity: Math.max(1, Math.min(10, Math.floor(rec.availableQuantity / 4) || 1)),
          purpose: ['Prototype harness build', 'Bench test batch', 'Module verification'][idx] || 'Team requirement',
        });
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="VISTEON_Bulk_Request_Template.xlsx"');
      await workbook.xlsx.write(res);
      res.end();
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/upload/preview',
    protectDemo,
    authorizeDemo(...WIP_ROLES),
    upload.single('file'),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return res.status(400).json({ success: false, message: 'Please attach a valid .xlsx or .csv file.' });
        }
        const ext = path.extname(req.file.originalname || '').toLowerCase();
        if (!ALLOWED_EXTENSIONS.includes(ext)) {
          return res.status(400).json({
            success: false,
            message: `Unsupported file format '${ext || 'unknown'}'. Upload .xlsx or .csv.`,
          });
        }
        const combineDuplicates = req.body?.combineDuplicates === true || req.body?.combineDuplicates === 'true';
        const workbook = new ExcelJS.Workbook();
        if (ext === '.csv') {
          const bufStream = new stream.PassThrough();
          bufStream.end(req.file.buffer);
          await workbook.csv.read(bufStream);
        } else {
          await workbook.xlsx.load(req.file.buffer);
        }

        const sheet = workbook.worksheets[0];
        if (!sheet) {
          return res.status(400).json({ success: false, message: 'Uploaded workbook contains no readable sheet.' });
        }

        let headerRow = -1;
        let headerMap = {};
        const extracted = [];
        let blankRowsSkipped = 0;

        sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
          if (headerRow === -1) {
            const temp = {};
            row.eachCell({ includeEmpty: false }, (cell, col) => {
              const norm = normalizeHeader(extractCellText(cell.value));
              if (norm) temp[norm] = col;
            });
            if (temp.partnumber || temp.partno || temp.part || temp.requiredquantity || temp.qty) {
              headerRow = rowNumber;
              headerMap = temp;
            }
          } else {
            const get = (...keys) => {
              for (const k of keys) {
                if (headerMap[k]) return extractCellText(row.getCell(headerMap[k]).value);
              }
              return '';
            };
            const partNumber = get('partnumber', 'partno', 'part').toUpperCase();
            const mpn = get('mpn').toUpperCase();
            const rawQty = get('requiredquantity', 'requiredqty', 'requestedquantity', 'requestedqty', 'quantity', 'qty');
            const purpose = get('purposeremarks', 'purpose', 'remarks', 'remark');
            if (!partNumber && !mpn && !rawQty && !purpose) {
              blankRowsSkipped += 1;
              return;
            }
            extracted.push({ rowNumber, partNumber, mpn, rawQty, purpose });
          }
        });

        const store = ensureDemoInitialized();
        const activeParts = store.inventoryRecords.filter((r) => r.active);
        const lotsByPart = new Map();
        activeParts.forEach((p) => {
          const normPart = String(p.partNumber || '').trim().toUpperCase();
          if (!lotsByPart.has(normPart)) lotsByPart.set(normPart, []);
          lotsByPart.get(normPart).push(p);
        });
        const getPartGroupInfo = (partNumber) => {
          const lots = lotsByPart.get(String(partNumber || '').trim().toUpperCase()) || [];
          if (lots.length === 0) return null;
          const sorted = [...lots].sort((a, b) => (b.availableQuantity || 0) - (a.availableQuantity || 0));
          return {
            primary: sorted[0],
            totalAvailable: lots.reduce((s, l) => s + (Number(l.availableQuantity) || 0), 0),
            minThreshold: Math.max(...lots.map((l) => Number(l.minStockThreshold ?? 10))),
          };
        };

        // Duplicate detection
        const counts = {};
        extracted.forEach((r) => {
          if (r.partNumber) counts[r.partNumber] = (counts[r.partNumber] || 0) + 1;
        });
        const duplicatePartNumbers = Object.keys(counts).filter((p) => counts[p] > 1);

        let workingRows = extracted;
        if (combineDuplicates && duplicatePartNumbers.length > 0) {
          const combinedMap = new Map();
          const result = [];
          for (const r of extracted) {
            if (!r.partNumber || counts[r.partNumber] <= 1) {
              result.push(r);
              continue;
            }
            const qty = Number(r.rawQty);
            if (!combinedMap.has(r.partNumber)) {
              const clone = { ...r, _combinedQty: Number.isFinite(qty) ? qty : 0 };
              combinedMap.set(r.partNumber, clone);
              result.push(clone);
            } else {
              const target = combinedMap.get(r.partNumber);
              if (Number.isFinite(qty)) target._combinedQty += qty;
              target.rawQty = String(target._combinedQty);
            }
          }
          workingRows = result;
        }

        const seenParts = new Set();
        const previewRows = workingRows.map((r) => {
          const qty = Number(r.rawQty);
          const groupInfo = r.partNumber ? getPartGroupInfo(r.partNumber) : null;
          const rec = groupInfo?.primary || null;
          const combinedAvail = groupInfo?.totalAvailable ?? 0;
          const combinedThresh = groupInfo?.minThreshold ?? 0;

          if (!r.partNumber || !r.rawQty || !Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
            return {
              rowNumber: r.rowNumber,
              partNumber: r.partNumber,
              mpn: r.mpn || rec?.mpn || '',
              requiredQuantity: Number.isFinite(qty) ? qty : 0,
              flaAvailable: rec ? combinedAvail : null,
              minStockThreshold: rec ? combinedThresh : null,
              remainingAfterRequest: null,
              status: 'INVALID_ROW',
              canSubmit: false,
              message: !r.partNumber ? 'Missing Part Number.' : 'Required Quantity must be a positive integer.',
              purpose: r.purpose,
            };
          }

          if (!combineDuplicates && seenParts.has(r.partNumber)) {
            return {
              rowNumber: r.rowNumber,
              partNumber: r.partNumber,
              mpn: rec?.mpn || r.mpn,
              requiredQuantity: qty,
              flaAvailable: rec ? combinedAvail : null,
              minStockThreshold: rec ? combinedThresh : null,
              remainingAfterRequest: null,
              status: 'DUPLICATE_ROW',
              canSubmit: false,
              message: `Duplicate Part Number '${r.partNumber}' found in file.`,
              purpose: r.purpose,
            };
          }
          seenParts.add(r.partNumber);

          if (!rec) {
            return {
              rowNumber: r.rowNumber,
              partNumber: r.partNumber,
              mpn: r.mpn,
              requiredQuantity: qty,
              flaAvailable: 0,
              minStockThreshold: null,
              remainingAfterRequest: null,
              status: 'COMPONENT_NOT_FOUND',
              canSubmit: false,
              message: `Part Number '${r.partNumber}' not found in FLA Central Inventory.`,
              purpose: r.purpose,
            };
          }

          if (combinedAvail <= 0) {
            return {
              rowNumber: r.rowNumber,
              inventoryRecordId: rec._id,
              partNumber: rec.partNumber,
              mpn: rec.mpn,
              program: rec.program,
              requiredQuantity: qty,
              flaAvailable: 0,
              minStockThreshold: combinedThresh,
              remainingAfterRequest: 0,
              status: 'OUT_OF_STOCK',
              canSubmit: false,
              message: 'Out of stock in FLA Central Inventory.',
              purpose: r.purpose,
            };
          }

          if (qty > combinedAvail) {
            return {
              rowNumber: r.rowNumber,
              inventoryRecordId: rec._id,
              partNumber: rec.partNumber,
              mpn: rec.mpn,
              program: rec.program,
              requiredQuantity: qty,
              flaAvailable: combinedAvail,
              minStockThreshold: combinedThresh,
              remainingAfterRequest: combinedAvail - qty,
              status: 'INSUFFICIENT_STOCK',
              canSubmit: false,
              message: `Only ${combinedAvail} units are available. You requested ${qty} units.`,
              purpose: r.purpose,
            };
          }

          const remaining = combinedAvail - qty;
          const isLowWarning = remaining <= combinedThresh;
          return {
            rowNumber: r.rowNumber,
            inventoryRecordId: rec._id,
            partNumber: rec.partNumber,
            mpn: rec.mpn,
            program: rec.program,
            requiredQuantity: qty,
            flaAvailable: combinedAvail,
            minStockThreshold: combinedThresh,
            remainingAfterRequest: remaining,
            status: isLowWarning ? 'LOW_STOCK_WARNING' : 'AVAILABLE',
            canSubmit: true,
            warningMessage: isLowWarning
              ? `Warning: This request will reduce stock below the minimum stock threshold of ${combinedThresh} units. Remaining stock will be ${remaining} units.`
              : '',
            message: isLowWarning
              ? `Warning: Remaining stock (${remaining}) <= minimum threshold (${combinedThresh}).`
              : 'Available in FLA Central Inventory.',
            purpose: r.purpose,
          };
        });

        const summary = {
          totalRows: previewRows.length,
          validCount: previewRows.filter((r) => r.canSubmit).length,
          availableCount: previewRows.filter((r) => r.status === 'AVAILABLE').length,
          warningCount: previewRows.filter((r) => r.status === 'LOW_STOCK_WARNING').length,
          insufficientCount: previewRows.filter((r) => r.status === 'INSUFFICIENT_STOCK').length,
          outOfStockCount: previewRows.filter((r) => r.status === 'OUT_OF_STOCK').length,
          notFoundCount: previewRows.filter((r) => r.status === 'COMPONENT_NOT_FOUND').length,
          invalidRowCount: previewRows.filter((r) => r.status === 'INVALID_ROW').length,
          duplicateRowCount: previewRows.filter((r) => r.status === 'DUPLICATE_ROW').length,
          excludedCount: previewRows.filter((r) => !r.canSubmit).length,
          totalValidQuantity: previewRows.filter((r) => r.canSubmit).reduce((s, r) => s + r.requiredQuantity, 0),
          totalFileQuantity: previewRows.reduce((s, r) => s + (r.requiredQuantity || 0), 0),
        };

        res.json({
          success: true,
          uploadedFilename: req.file.originalname,
          combineDuplicates,
          blankRowsSkipped,
          rows: previewRows,
          summary,
          hasDuplicates: !combineDuplicates && duplicatePartNumbers.length > 0,
          duplicatePartNumbers,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post('/upload/confirm', protectDemo, authorizeDemo(...WIP_ROLES), (req, res, next) => {
    try {
      const { items, requiredDate, purpose, uploadedFilename } = req.body || {};
      const created = submitValidatedDemoRequest({
        req,
        rawItems: items,
        requiredDate,
        purpose,
        isBulkFlag: true,
        requestSource: 'FILE_UPLOAD',
        uploadedFilename: uploadedFilename || 'uploaded_bulk_request',
      });
      res.status(201).json({
        success: true,
        message: `Bulk file request ${created.requestId} (${created.itemCount} components, ${created.requestedQuantity} units) submitted to FLA successfully.`,
        request: created,
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ success: false, message: err.message, itemErrors: err.itemErrors });
      }
      next(err);
    }
  });

  router.post('/upload/report', protectDemo, authorizeDemo(...USER_ROLES), async (req, res, next) => {
    try {
      const { rows = [] } = req.body || {};
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('VALIDATION_REPORT');
      sheet.addRow(['Row #', 'Part Number', 'MPN', 'Required Qty', 'FLA Available', 'Remaining', 'Status', 'Message']);
      rows.forEach((r) => {
        sheet.addRow([
          r.rowNumber,
          r.partNumber,
          r.mpn || '',
          r.requiredQuantity,
          r.flaAvailable ?? '',
          r.remainingAfterRequest ?? '',
          r.status,
          r.message || '',
        ]);
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="VISTEON_Bulk_Validation_Report.xlsx"');
      await workbook.xlsx.write(res);
      res.end();
    } catch (err) {
      next(err);
    }
  });

  // -------------------------------------------------------------------------
  // REQUEST LIST & CREATE
  // -------------------------------------------------------------------------
  router.get('/', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const { status = 'ALL', requestingTeam = 'ALL', q = '', page = 1, limit = 10 } = req.query;
    const isWip = WIP_ROLES.includes(req.user.role);
    const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];

    let scoped = [...store.requests];
    if (isWip) {
      scoped = scoped.filter((r) => r.requestingTeam === userTeam);
    } else if (requestingTeam && requestingTeam !== 'ALL') {
      scoped = scoped.filter((r) => r.requestingTeam === requestingTeam);
    }

    const statusCounts = {
      ALL: scoped.length,
      PENDING: scoped.filter((r) => r.status === REQUEST_STATUSES.PENDING).length,
      ACCEPTED: scoped.filter((r) =>
        [REQUEST_STATUSES.ACCEPTED, REQUEST_STATUSES.PARTIALLY_ISSUED].includes(r.status)
      ).length,
      REJECTED: scoped.filter((r) => r.status === REQUEST_STATUSES.REJECTED).length,
      ISSUED: scoped.filter((r) => r.status === REQUEST_STATUSES.ISSUED).length,
      CANCELLED: scoped.filter((r) => r.status === REQUEST_STATUSES.CANCELLED).length,
    };

    let filtered = scoped;
    if (status && status !== 'ALL') filtered = filtered.filter((r) => r.status === status);
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      filtered = filtered.filter((r) => {
        const topMatch = [r.requestId, r.partNumber, r.mpn, r.trackingId, r.requestingTeam]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle));
        const itemMatch = (r.items || []).some((it) =>
          [it.partNumber, it.mpn, it.trackingId].filter(Boolean).some((f) => String(f).toLowerCase().includes(needle))
        );
        return topMatch || itemMatch;
      });
    }

    filtered.sort((a, b) => new Date(b.requestedAt) - new Date(a.requestedAt));
    const { slice, pagination } = paginateArray(filtered, page, limit);
    const requests = slice.map((r) => hydrateDemoRequest(store, r));

    res.json({ success: true, requests, statusCounts, pagination });
  });

  router.post('/', protectDemo, authorizeDemo(...WIP_ROLES), (req, res, next) => {
    try {
      const { inventoryRecordId, requestedQuantity, requiredDate, purpose = '' } = req.body;
      const created = submitValidatedDemoRequest({
        req,
        rawItems: [{ inventoryRecordId, requestedQuantity, purpose }],
        requiredDate,
        purpose,
        isBulkFlag: false,
      });
      logInfo('REQUEST', 'Component request submitted', {
        operation: 'CREATE_REQUEST',
        requestId: created.requestId,
        componentId: created.inventoryRecord ? String(created.inventoryRecord) : null,
        partNumber: created.partNumber,
        quantityChange: created.requestedQuantity,
        sourceTeam: 'FLA',
        destinationTeam: created.requestingTeam,
        actorId: req.user ? String(req.user._id) : null,
      });
      res.status(201).json({
        success: true,
        message: `Component request ${created.requestId} submitted successfully.`,
        request: hydrateDemoRequest(ensureDemoInitialized(), created),
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ success: false, message: err.message });
      }
      next(err);
    }
  });

  router.post('/bulk', protectDemo, authorizeDemo(...WIP_ROLES), (req, res, next) => {
    try {
      const { items, requiredDate, purpose = '' } = req.body;
      const created = submitValidatedDemoRequest({
        req,
        rawItems: items,
        requiredDate,
        purpose,
        isBulkFlag: true,
        requestSource: 'CART',
      });
      logInfo('REQUEST', 'Bulk component request submitted', {
        operation: 'CREATE_BULK_REQUEST',
        requestId: created.requestId,
        partNumber: created.partNumber,
        itemCount: created.itemCount,
        quantityChange: created.requestedQuantity,
        sourceTeam: 'FLA',
        destinationTeam: created.requestingTeam,
        actorId: req.user ? String(req.user._id) : null,
      });
      res.status(201).json({
        success: true,
        message: `Bulk request ${created.requestId} (${created.itemCount} components) submitted to FLA.`,
        request: hydrateDemoRequest(ensureDemoInitialized(), created),
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ success: false, message: err.message, itemErrors: err.itemErrors });
      }
      next(err);
    }
  });

  router.get('/:id', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const requestDoc = store.requests.find((r) => String(r._id) === String(req.params.id));
    if (!requestDoc) {
      return res.status(404).json({ success: false, message: 'Component request not found.' });
    }
    const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];
    if (WIP_ROLES.includes(req.user.role) && requestDoc.requestingTeam !== userTeam) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You are not authorized to view another team request.',
      });
    }
    res.json({
      success: true,
      request: hydrateDemoRequest(store, requestDoc),
    });
  });

  // -------------------------------------------------------------------------
  // ACCEPT / ITEM DECISION / REJECT / ISSUE / CANCEL
  // -------------------------------------------------------------------------
  router.patch('/:id/accept', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const requestDoc = store.requests.find((r) => String(r._id) === String(req.params.id));
    if (!requestDoc) return res.status(404).json({ success: false, message: 'Component request not found.' });

    const { acceptedQuantity, flaRemarks, items: itemDecisions } = req.body || {};
    const now = new Date();

    if (Array.isArray(itemDecisions) && itemDecisions.length > 0) {
      for (const decision of itemDecisions) {
        const target = requestDoc.items.find((it) => String(it._id) === String(decision.itemId));
        if (!target) return res.status(404).json({ success: false, message: `Request item ${decision.itemId} not found.` });

        const act = String(decision.action || 'ACCEPT').toUpperCase();
        if (act === 'REJECT') {
          if (target.issuedQuantity > 0) {
            return res.status(400).json({ success: false, message: `Cannot reject ${target.partNumber} after issue.` });
          }
          if (!decision.rejectionReason || !String(decision.rejectionReason).trim()) {
            return res.status(400).json({ success: false, message: `Rejection reason required for ${target.partNumber}.` });
          }
          target.status = REQUEST_STATUSES.REJECTED;
          target.rejectionReason = String(decision.rejectionReason).trim();
          target.acceptedQuantity = 0;
        } else {
          const qty = decision.acceptedQuantity !== undefined ? Number(decision.acceptedQuantity) : target.requestedQuantity;
          if (!Number.isFinite(qty) || qty <= 0 || qty > target.requestedQuantity) {
            return res.status(400).json({
              success: false,
              message: `Accepted qty for ${target.partNumber} must be between 1 and ${target.requestedQuantity}.`,
            });
          }
          target.acceptedQuantity = qty;
          target.status = target.issuedQuantity >= qty ? REQUEST_STATUSES.ISSUED : REQUEST_STATUSES.ACCEPTED;
        }
        target.reviewedBy = req.user._id;
        target.reviewedByName = req.user.name;
        target.reviewedAt = now;
      }
    } else {
      for (const item of requestDoc.items) {
        if (item.status !== REQUEST_STATUSES.PENDING) continue;
        const qty =
          !requestDoc.isBulk && acceptedQuantity !== undefined ? Number(acceptedQuantity) : item.requestedQuantity;
        if (!Number.isFinite(qty) || qty <= 0 || qty > item.requestedQuantity) {
          return res.status(400).json({ success: false, message: 'Invalid accepted quantity.' });
        }
        item.acceptedQuantity = qty;
        item.status = REQUEST_STATUSES.ACCEPTED;
        item.reviewedBy = req.user._id;
        item.reviewedByName = req.user.name;
        item.reviewedAt = now;
        if (flaRemarks) item.flaRemarks = String(flaRemarks).trim();
      }
    }

    if (flaRemarks) requestDoc.flaRemarks = String(flaRemarks).trim();
    requestDoc.reviewedBy = req.user._id;
    requestDoc.reviewedByName = req.user.name;
    requestDoc.reviewedAt = now;
    requestDoc.updatedAt = now;
    recomputeDemoParentFromItems(requestDoc);

    logInfo('REQUEST', 'Component request accepted', {
      operation: 'ACCEPT_REQUEST',
      requestId: requestDoc.requestId,
      partNumber: requestDoc.partNumber,
      quantityChange: requestDoc.acceptedQuantity,
      sourceTeam: 'FLA',
      destinationTeam: requestDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Request ${requestDoc.requestId} accepted (no stock deducted until Issue Components).`,
      request: hydrateDemoRequest(store, requestDoc),
    });
  });

  router.patch('/:id/items/:itemId/decision', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const requestDoc = store.requests.find((r) => String(r._id) === String(req.params.id));
    if (!requestDoc) return res.status(404).json({ success: false, message: 'Component request not found.' });
    const item = requestDoc.items.find((it) => String(it._id) === String(req.params.itemId));
    if (!item) return res.status(404).json({ success: false, message: 'Request item not found.' });

    const { action = 'ACCEPT', acceptedQuantity, rejectionReason, flaRemarks } = req.body || {};
    const act = String(action).toUpperCase();
    const now = new Date();

    if (act === 'REJECT') {
      if (item.issuedQuantity > 0) {
        return res.status(400).json({ success: false, message: 'Cannot reject item after partial/full issue.' });
      }
      if (!rejectionReason || !String(rejectionReason).trim()) {
        return res.status(400).json({ success: false, message: 'Rejection reason is required.' });
      }
      item.status = REQUEST_STATUSES.REJECTED;
      item.rejectionReason = String(rejectionReason).trim();
      item.acceptedQuantity = 0;
    } else {
      const qty = acceptedQuantity !== undefined ? Number(acceptedQuantity) : item.requestedQuantity;
      if (!Number.isFinite(qty) || qty <= 0 || qty > item.requestedQuantity) {
        return res.status(400).json({ success: false, message: `Accepted qty must be 1..${item.requestedQuantity}.` });
      }
      item.acceptedQuantity = qty;
      item.status = item.issuedQuantity >= qty ? REQUEST_STATUSES.ISSUED : REQUEST_STATUSES.ACCEPTED;
      if (flaRemarks) item.flaRemarks = String(flaRemarks).trim();
    }

    item.reviewedBy = req.user._id;
    item.reviewedByName = req.user.name;
    item.reviewedAt = now;
    requestDoc.reviewedBy = req.user._id;
    requestDoc.reviewedByName = req.user.name;
    requestDoc.reviewedAt = now;
    requestDoc.updatedAt = now;
    recomputeDemoParentFromItems(requestDoc);

    logInfo('REQUEST', 'Component request line-item decision recorded', {
      operation: act === 'ACCEPT' ? 'ACCEPT_REQUEST_ITEM' : 'REJECT_REQUEST_ITEM',
      requestId: requestDoc.requestId,
      partNumber: item.partNumber,
      quantityChange: act === 'ACCEPT' ? item.acceptedQuantity : 0,
      sourceTeam: 'FLA',
      destinationTeam: requestDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({ success: true, message: `Item ${item.partNumber} updated.`, request: hydrateDemoRequest(store, requestDoc) });
  });

  router.patch('/:id/reject', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const requestDoc = store.requests.find((r) => String(r._id) === String(req.params.id));
    if (!requestDoc) return res.status(404).json({ success: false, message: 'Component request not found.' });

    const { rejectionReason, flaRemarks } = req.body || {};
    if (!rejectionReason || !String(rejectionReason).trim()) {
      return res.status(400).json({ success: false, message: 'Mandatory rejection reason required.' });
    }
    if (requestDoc.items.some((i) => i.issuedQuantity > 0)) {
      return res.status(400).json({ success: false, message: 'Cannot reject a request that already has issued items.' });
    }

    const now = new Date();
    const cleanReason = String(rejectionReason).trim();
    requestDoc.items.forEach((it) => {
      if (it.status === REQUEST_STATUSES.PENDING || it.status === REQUEST_STATUSES.ACCEPTED) {
        it.status = REQUEST_STATUSES.REJECTED;
        it.rejectionReason = cleanReason;
        it.acceptedQuantity = 0;
        it.reviewedBy = req.user._id;
        it.reviewedByName = req.user.name;
        it.reviewedAt = now;
      }
    });
    requestDoc.rejectionReason = cleanReason;
    if (flaRemarks) requestDoc.flaRemarks = String(flaRemarks).trim();
    requestDoc.reviewedBy = req.user._id;
    requestDoc.reviewedByName = req.user.name;
    requestDoc.reviewedAt = now;
    requestDoc.updatedAt = now;
    recomputeDemoParentFromItems(requestDoc);

    logInfo('REQUEST', 'Component request rejected', {
      operation: 'REJECT_REQUEST',
      requestId: requestDoc.requestId,
      partNumber: requestDoc.partNumber,
      sourceTeam: 'FLA',
      destinationTeam: requestDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({ success: true, message: `Request ${requestDoc.requestId} rejected.`, request: hydrateDemoRequest(store, requestDoc) });
  });

  router.post('/:id/issue', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const requestIdKey = String(req.params.id);
    if (store.activeIssueLocks.has(requestIdKey)) {
      return res.status(409).json({
        success: false,
        message: 'Another issue operation is currently processing for this request. Please wait.',
      });
    }

    store.activeIssueLocks.add(requestIdKey);
    try {
      const { issueQuantity, remarks = '', items: requestedIssueItems } = req.body || {};
      const requestDoc = store.requests.find((r) => String(r._id) === requestIdKey);
      if (!requestDoc) {
        return res.status(404).json({ success: false, message: 'Component request not found.' });
      }

      // Destination MUST come strictly from authenticated request record
      const destTeamDisplay = requestDoc.requestingTeam;
      const destTeamKey =
        destTeamDisplay === 'WIP PROTO'
          ? 'WIP_PROTO'
          : destTeamDisplay === 'WIP VIPRA'
            ? 'WIP_VIPRA'
            : destTeamDisplay === 'WIP WARRANTY'
              ? 'WIP_WARRANTY'
              : null;

      if (!destTeamKey) {
        return res.status(400).json({ success: false, message: `Invalid requesting team '${destTeamDisplay}'.` });
      }

      const actionable = requestDoc.items.filter(
        (it) =>
          (it.status === REQUEST_STATUSES.ACCEPTED || it.status === REQUEST_STATUSES.PARTIALLY_ISSUED) &&
          (it.acceptedQuantity || 0) - (it.issuedQuantity || 0) > 0
      );
      if (actionable.length === 0) {
        return res.status(400).json({
          success: false,
          message:
            requestDoc.status === REQUEST_STATUSES.ISSUED
              ? `Request ${requestDoc.requestId} has already been fully issued.`
              : `No ACCEPTED items awaiting issue (current status: ${requestDoc.status}).`,
        });
      }

      let targetEntries = [];
      if (Array.isArray(requestedIssueItems) && requestedIssueItems.length > 0) {
        for (const entry of requestedIssueItems) {
          const targetItem = requestDoc.items.find((it) => String(it._id) === String(entry.itemId));
          if (!targetItem) {
            return res.status(404).json({ success: false, message: `Request item ${entry.itemId} not found.` });
          }
          const remaining = (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0);
          const qty = entry.issueQuantity !== undefined && entry.issueQuantity !== '' ? Number(entry.issueQuantity) : remaining;
          if (!Number.isFinite(qty) || qty <= 0 || qty > remaining) {
            return res.status(400).json({
              success: false,
              message: `Issue quantity for ${targetItem.partNumber} must be between 1 and ${remaining}.`,
            });
          }
          targetEntries.push({ targetItem, qty, itemRemarks: entry.remarks || remarks });
        }
      } else {
        targetEntries = actionable.map((targetItem, idx) => {
          const remaining = (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0);
          const qty =
            !requestDoc.isBulk && idx === 0 && issueQuantity !== undefined && issueQuantity !== ''
              ? Number(issueQuantity)
              : remaining;
          return { targetItem, qty, itemRemarks: remarks };
        });
      }

      const getOrderedLotsForTarget = (targetItem) => {
        const normPart = String(targetItem.partNumber || '').trim().toUpperCase();
        const partLots = store.inventoryRecords
          .filter((r) => r.active && String(r.partNumber || '').trim().toUpperCase() === normPart)
          .sort((a, b) => new Date(a.lastInwardDate || a.createdAt || 0) - new Date(b.lastInwardDate || b.createdAt || 0));
        const ordered = [];
        const primary = partLots.find((l) => String(l._id) === String(targetItem.inventoryRecord));
        if (primary && (primary.availableQuantity || 0) > 0) ordered.push(primary);
        for (const lot of partLots) {
          if (String(lot._id) === String(targetItem.inventoryRecord)) continue;
          if ((lot.availableQuantity || 0) > 0) ordered.push(lot);
        }
        return ordered;
      };

      // Pre-validate aggregated FLA stock before mutating any line item
      for (const { targetItem, qty } of targetEntries) {
        if (!Number.isFinite(qty) || qty <= 0) {
          return res.status(400).json({ success: false, message: `Invalid issue quantity for ${targetItem.partNumber}.` });
        }
        const orderedLots = getOrderedLotsForTarget(targetItem);
        const totalAvail = orderedLots.reduce((s, l) => s + (l.availableQuantity || 0), 0);
        if (totalAvail < qty) {
          return res.status(400).json({
            success: false,
            message: `Insufficient FLA Central stock for ${targetItem.partNumber}. Available: ${totalAvail}, Attempted: ${qty}.`,
          });
        }
      }

      const issuedNow = new Date();
      const transfers = [];

      for (const { targetItem, qty, itemRemarks } of targetEntries) {
        const orderedLots = getOrderedLotsForTarget(targetItem);
        let remainingToIssue = qty;
        let lastResult = null;
        targetItem.issueHistory = targetItem.issueHistory || [];

        for (const lot of orderedLots) {
          if (remainingToIssue <= 0) break;
          const take = Math.min(lot.availableQuantity || 0, remainingToIssue);
          if (take <= 0) continue;

          const result = executeDemoTeamTransfer({
            inventoryRecordId: lot._id,
            destinationTeam: destTeamKey,
            quantity: take,
            processedByUser: req.user,
            requestId: requestDoc.requestId,
            componentRequestId: requestDoc._id,
            remarks: itemRemarks || `Issued to ${destTeamDisplay} under ${requestDoc.requestId}`,
            purpose: targetItem.itemPurpose || requestDoc.purpose || '',
            transferDate: issuedNow,
          });
          lastResult = result;
          remainingToIssue -= take;

          targetItem.issueHistory.push({
            transferId: result.transferId,
            transactionId: result.outwardTransaction.transactionId,
            receiptTransactionId: result.transferInTransaction.transactionId,
            quantity: take,
            previousTeamStock: result.previousTeamStock,
            totalStockAfterIssue: result.totalStockAfterIssue,
            issuedBy: req.user._id,
            issuedByName: req.user.name,
            issuedAt: issuedNow,
            remarks: itemRemarks || '',
          });

          transfers.push({
            partNumber: targetItem.partNumber,
            transferId: result.transferId,
            quantity: take,
            destinationTeam: destTeamKey,
          });
        }

        targetItem.issuedQuantity = (targetItem.issuedQuantity || 0) + qty;
        targetItem.status =
          targetItem.issuedQuantity >= targetItem.acceptedQuantity
            ? REQUEST_STATUSES.ISSUED
            : REQUEST_STATUSES.ACCEPTED;
        targetItem.issuedBy = req.user._id;
        targetItem.issuedByName = req.user.name;
        targetItem.issuedAt = issuedNow;
      }

      requestDoc.issuedBy = req.user._id;
      requestDoc.issuedByName = req.user.name;
      requestDoc.issuedAt = issuedNow;
      requestDoc.updatedAt = issuedNow;
      recomputeDemoParentFromItems(requestDoc);

      logInfo('TRANSFER', 'Request components physically issued between teams', {
        operation: 'ISSUE_TRANSFER',
        requestId: requestDoc.requestId,
        transferId: transfers[0]?.transferId || '',
        partNumber: transfers.map((t) => t.partNumber).filter(Boolean).join(', '),
        quantityChange: transfers.reduce((s, t) => s + (Number(t.quantity) || 0), 0),
        issuedItemCount: transfers.length,
        sourceTeam: 'FLA',
        destinationTeam: destTeamKey,
        actorId: req.user ? String(req.user._id) : null,
      });

      res.json({
        success: true,
        message: `Issued ${transfers.length} component(s) into ${destTeamDisplay} Inventory.`,
        request: hydrateDemoRequest(store, requestDoc),
        transfers,
      });
    } finally {
      store.activeIssueLocks.delete(requestIdKey);
    }
  });

  router.patch('/:id/cancel', protectDemo, authorizeDemo('ADMIN', ...WIP_ROLES), (req, res) => {
    if (req.user.role === 'FLA' || (req.user.role !== 'ADMIN' && !WIP_ROLES.includes(req.user.role))) {
      return res.status(403).json({
        success: false,
        message: 'FLA or unauthorized roles cannot cancel another team\'s request.',
      });
    }

    const store = ensureDemoInitialized();
    const requestIdKey = String(req.params.id);
    if (store.activeIssueLocks.has(requestIdKey)) {
      return res.status(409).json({
        success: false,
        message: 'Cannot cancel while a stock issue operation is in progress for this request.',
      });
    }

    store.activeIssueLocks.add(requestIdKey);
    try {
      const requestDoc = store.requests.find((r) => String(r._id) === requestIdKey);
      if (!requestDoc) return res.status(404).json({ success: false, message: 'Component request not found.' });

      const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];
      if (req.user.role !== 'ADMIN' && requestDoc.requestingTeam !== userTeam) {
        return res.status(403).json({ success: false, message: 'You are not authorized to cancel another team\'s request.' });
      }

      if (requestDoc.status === REQUEST_STATUSES.CANCELLED) {
        return res.status(400).json({
          success: false,
          message: `Request ${requestDoc.requestId} has already been cancelled.`,
        });
      }

      if (requestDoc.status === REQUEST_STATUSES.REJECTED) {
        return res.status(400).json({
          success: false,
          message: `Rejected request ${requestDoc.requestId} cannot be cancelled.`,
        });
      }

      const hasIssuedQty =
        (requestDoc.issuedQuantity || 0) > 0 ||
        (requestDoc.items || []).some((it) => (it.issuedQuantity || 0) > 0) ||
        [REQUEST_STATUSES.ISSUED, REQUEST_STATUSES.PARTIALLY_ISSUED].includes(requestDoc.status);

      if (hasIssuedQty) {
        return res.status(400).json({
          success: false,
          message: `Cannot cancel request ${requestDoc.requestId} because stock has already been issued.`,
        });
      }

      if (![REQUEST_STATUSES.PENDING, REQUEST_STATUSES.ACCEPTED].includes(requestDoc.status)) {
        return res.status(400).json({
          success: false,
          message: `Only PENDING or unissued ACCEPTED requests can be cancelled. Current status is ${requestDoc.status}.`,
        });
      }

      const rawReason = req.body?.cancellationReason ?? req.body?.reason ?? '';
      const cleanReason = String(rawReason).trim().slice(0, 500);
      const now = new Date();

      requestDoc.items.forEach((it) => {
        if ((it.status === REQUEST_STATUSES.PENDING || it.status === REQUEST_STATUSES.ACCEPTED) && (it.issuedQuantity || 0) === 0) {
          it.status = REQUEST_STATUSES.CANCELLED;
          it.acceptedQuantity = 0;
        }
      });

      requestDoc.status = REQUEST_STATUSES.CANCELLED;
      requestDoc.acceptedQuantity = 0;
      requestDoc.cancellationReason = cleanReason;
      requestDoc.cancelledAt = now;
      requestDoc.cancelledBy = req.user._id;
      requestDoc.cancelledByName = req.user.name;
      requestDoc.cancelledByTeam = userTeam;
      requestDoc.updatedAt = now;
      recomputeDemoParentFromItems(requestDoc);

      const notifInfo = buildCancellationNotificationData({
        requestDoc,
        actorUser: req.user,
        userTeam,
        cancellationReason: cleanReason,
        cancelledAt: now,
      });

      createDemoTeamNotification({
        inventoryRecord: notifInfo.inventoryRecordSummary,
        actorUser: req.user,
        sourceTeam: notifInfo.sourceTeamKey,
        destinationTeam: 'FLA',
        destinationTeamLabel: 'FLA Central Inventory',
        quantity: notifInfo.totalCancelledQty,
        requestId: requestDoc.requestId,
        cancellationReason: notifInfo.cleanReason,
        transactionDate: now,
        type: 'REQUEST_CANCELLED',
        title: notifInfo.title,
        dedupeKey: notifInfo.dedupeKey,
        customMessage: notifInfo.message,
      });

      logInfo('REQUEST', 'Component request cancelled', {
        operation: 'CANCEL_REQUEST',
        requestId: requestDoc.requestId,
        partNumber: requestDoc.partNumber,
        sourceTeam: 'FLA',
        destinationTeam: requestDoc.requestingTeam,
        actorId: req.user ? String(req.user._id) : null,
      });

      res.json({
        success: true,
        message: `Request ${requestDoc.requestId} cancelled successfully.`,
        request: hydrateDemoRequest(store, requestDoc),
      });
    } finally {
      store.activeIssueLocks.delete(requestIdKey);
    }
  });

  return router;
};

module.exports = { createDemoRequestRouter };
