const express = require('express');
const ExcelJS = require('exceljs');
const multer = require('multer');
const stream = require('stream');
const {
  DEFAULT_PROGRAM,
  PREDEFINED_PROGRAMS,
  PREDEFINED_RACKS,
  ALLOWED_RACKS_UPPER,
  TRANSACTION_TYPES,
  USER_ROLES,
  WIP_ROLES,
  FG_STORE_KEY,
  FG_STORE_LABEL,
  ROLE_TO_TEAM,
  REQUEST_STATUSES,
  INVENTORY_TEAMS,
} = require('../config/constants');
const { newObjectId, ensureDemoInitialized } = require('./demoStore');
const { protectDemo, authorizeDemo } = require('./demoMiddleware');
const {
  computeAvailabilityStatus,
  generateDemoBarcode,
  generateDemoTxnId,
  paginateArray,
  populateUserStub,
  getDemoTeamTotals,
  createDemoTeamNotification,
  executeDemoTeamTransfer,
} = require('./demoHelpers');
const { logInfo, logWarn } = require('../config/logger');
const {
  mergeKnownPrograms,
  resolveProgramSelection,
  resolveWipDestination,
  resolveOutwardDestination,
  resolveInwardTimestamp,
} = require('../utils/programHelper');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

const parseLocation = (locStr) => {
  if (!locStr) return { rack: '', bin: 'BIN-01' };
  const str = String(locStr).trim();
  if (str.includes('/')) {
    const [r, b] = str.split('/');
    return { rack: (r || '').trim().toUpperCase(), bin: (b || 'BIN-01').trim().toUpperCase() };
  }
  if (/^(RACK|FG-[KLM]\s*RACK)/i.test(str)) {
    return { rack: str.toUpperCase(), bin: 'BIN-01' };
  }
  return { rack: '', bin: str.toUpperCase() || 'BIN-01' };
};

const isAllowedDemoFlaRack = (store, rackUpper) => {
  if (!rackUpper) return false;
  const match = (store.teamLocations || []).find(
    (l) => l.owningTeam === 'FLA' && l.normalizedName === rackUpper
  );
  if (match) return match.active !== false;
  return ALLOWED_RACKS_UPPER.includes(rackUpper);
};

const getActiveDemoFlaRackLabels = (store) => {
  const activeDocs = (store.teamLocations || [])
    .filter((l) => l.owningTeam === 'FLA' && l.active !== false)
    .sort((a, b) => String(a.normalizedName).localeCompare(String(b.normalizedName)));
  return activeDocs.length > 0 ? activeDocs.map((d) => d.name) : PREDEFINED_RACKS;
};

const normalizeHeader = (h) => (h ? String(h).trim().toLowerCase().replace(/[\s._-]+/g, '') : '');

const parseCellVal = (val) => {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val.text !== undefined) return String(val.text).trim();
    if (val.result !== undefined) return String(val.result).trim();
    if (Array.isArray(val.richText)) return val.richText.map((r) => r.text || '').join('').trim();
  }
  return String(val).trim();
};

const createDemoInventoryRouters = () => {
  // =========================================================================
  // 1. INVENTORY ROUTER (/api/inventory) — ADMIN & FLA
  // =========================================================================
  const inventoryRouter = express.Router();

  inventoryRouter.get('/export/excel', protectDemo, authorizeDemo('ADMIN', 'FLA'), async (req, res, next) => {
    try {
      const store = ensureDemoInitialized();
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Inventory');
      sheet.addRow(['S.no', 'Part Number', 'MPN', 'Tracking ID', 'Program', 'Qty', 'Location', 'Remark']);
      store.inventoryRecords
        .filter((r) => r.active)
        .forEach((r, idx) => {
          sheet.addRow([
            idx + 1,
            r.partNumber,
            r.mpn,
            r.trackingId,
            r.program,
            r.availableQuantity,
            r.storageBox,
            r.remarks || '',
          ]);
        });
      const buf = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Visteon_Inventory_Export.xlsx"');
      res.send(Buffer.from(buf));
    } catch (err) {
      next(err);
    }
  });

  inventoryRouter.get('/export/enhanced', protectDemo, authorizeDemo('ADMIN', 'FLA'), async (req, res, next) => {
    try {
      const store = ensureDemoInitialized();
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Enhanced Inventory');
      sheet.addRow([
        'Part Number',
        'MPN',
        'Tracking ID',
        'Barcode',
        'Program',
        'PO Number',
        'Tracking Mode',
        'Available Qty',
        'Min Threshold',
        'Rack',
        'Bin',
        'Status',
        'Remarks',
      ]);
      store.inventoryRecords
        .filter((r) => r.active)
        .forEach((r) => {
          sheet.addRow([
            r.partNumber,
            r.mpn,
            r.trackingId,
            r.barcode,
            r.program,
            r.poNumber || '',
            r.trackingMode,
            r.availableQuantity,
            r.minStockThreshold,
            r.rack,
            r.bin,
            computeAvailabilityStatus(r.availableQuantity, r.minStockThreshold),
            r.remarks || '',
          ]);
        });
      const buf = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Visteon_Enhanced_Inventory.xlsx"');
      res.send(Buffer.from(buf));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/inventory/programs (all 5 roles)
  inventoryRouter.get('/programs', protectDemo, authorizeDemo(...USER_ROLES), (_req, res) => {
    const store = ensureDemoInitialized();
    const programs = mergeKnownPrograms(
      PREDEFINED_PROGRAMS,
      store.settings?.allowedPrograms || [],
      store.inventoryRecords.filter((r) => r.active).map((r) => r.program)
    );
    res.json({
      success: true,
      defaultProgram: DEFAULT_PROGRAM,
      programs,
    });
  });

  inventoryRouter.get('/import/sample', protectDemo, authorizeDemo('ADMIN', 'FLA'), async (req, res, next) => {
    try {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Bulk Import Sample');
      sheet.addRow([
        'Part Number',
        'MPN',
        'Tracking ID',
        'Program',
        'Destination',
        'PO Number',
        'Tracking Mode',
        'Quantity',
        'Minimum Stock Threshold',
        'Rack',
        'Bin',
        'Remarks',
      ]);
      sheet.addRow(['VP-IC-101', '24810-VTS-01', 'TRK-RN-001', 'Renault Nissan', 'WIP PROTO', 'PO-2026-101', 'QUANTITY', 45, 15, 'Rack A', 'BIN-01', 'Sample proto PCB']);
      sheet.addRow(['VP-MCU-202', 'MPC5748G-VTS-02', 'TRK-MH-002', 'Mahindra', 'WIP VIPRA', '', 'QUANTITY', 30, 10, 'Rack B', 'BIN-04', 'Sample TCU harness']);
      sheet.addRow(['VP-HUD-303', 'HUD-OPT-VTS-03', 'TRK-TT-003', 'Not Assigned', 'WIP WARRANTY', 'PO-2026-102', 'SERIALIZED', 1, 1, 'Rack C', 'BIN-07', 'Sample optical unit']);
      sheet.addRow(['VP-CAN-404', 'TJA1043-VTS-04', 'TRK-MS-004', 'Maruti Suzuki', 'WIP PROTO', '', 'QUANTITY', 120, 25, 'Rack D', 'BIN-12', 'Sample transceiver reel']);
      const buf = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Visteon_Bulk_Import_Sample.xlsx"');
      res.send(Buffer.from(buf));
    } catch (err) {
      next(err);
    }
  });

  inventoryRouter.post(
    '/import/preview',
    protectDemo,
    authorizeDemo('ADMIN', 'FLA'),
    upload.single('file'),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return res.status(400).json({ success: false, message: 'Please upload an Excel or CSV file.' });
        }
        const store = ensureDemoInitialized();
        const knownPrograms = mergeKnownPrograms(PREDEFINED_PROGRAMS, store.settings?.allowedPrograms || []);
        const workbook = new ExcelJS.Workbook();
        try {
          await workbook.xlsx.load(req.file.buffer);
        } catch {
          const bufStream = new stream.PassThrough();
          bufStream.end(req.file.buffer);
          await workbook.csv.read(bufStream);
        }
        const sheet = workbook.worksheets[0];
        if (!sheet) {
          return res.status(400).json({ success: false, message: 'Uploaded file has no readable sheet.' });
        }

        let headerMap = {};
        let headerRow = -1;
        const parsedRows = [];
        const errors = [];
        const fileTrackingSet = new Set();
        const fileBarcodeSet = new Set();
        let duplicateRowsInFile = 0;

        sheet.eachRow((row, rowNumber) => {
          if (headerRow === -1) {
            const temp = {};
            row.eachCell((cell, colNumber) => {
              const norm = normalizeHeader(parseCellVal(cell.value));
              if (norm) temp[norm] = colNumber;
            });
            if (temp.partnumber || temp.partno || temp.mpn || temp.tracking || temp.trackingid) {
              headerMap = temp;
              headerRow = rowNumber;
            }
          } else {
            const get = (...keys) => {
              for (const k of keys) {
                if (headerMap[k]) return parseCellVal(row.getCell(headerMap[k]).value);
              }
              return '';
            };
            const partNumber = get('partnumber', 'partno').toUpperCase();
            const mpn = get('mpn').toUpperCase();
            const supplierName = get('suppliername', 'supplier', 'vendor', 'vendorname').trim();
            const trackingId = get('trackingid', 'tracking').toUpperCase();
            const rawProgram = get('program', 'customerprogram', 'oem');
            const rawDestination = get('destination', 'destinationteam', 'targetteam', 'dest');
            const poNumber = get('ponumber', 'po', 'purchaseorder', 'purchaseorderno', 'orderno').toUpperCase();
            const trackingModeRaw = get('trackingmode').toUpperCase();
            const trackingMode = trackingModeRaw === 'SERIALIZED' ? 'SERIALIZED' : 'QUANTITY';
            const qtyRaw = get('quantity', 'qty');
            const minThresholdRaw = get('minimumstockthreshold', 'minstockthreshold', 'threshold');
            const rackRaw = get('rack');
            const binRaw = get('bin');
            const locRaw = get('location', 'storagebox');
            const barcode = get('barcode', 'barcodeid').toUpperCase();
            const remarks = get('remarks', 'remark');

            if (!partNumber && !mpn && !trackingId) return;

            const parsedLoc = parseLocation(locRaw);
            const rack = (rackRaw || parsedLoc.rack || '').trim().toUpperCase();
            const bin = (binRaw || parsedLoc.bin || 'BIN-01').trim().toUpperCase();
            const rowErrors = [];

            if (!partNumber) rowErrors.push('Part Number is required');
            if (!mpn) rowErrors.push('MPN is required');

            let program = DEFAULT_PROGRAM;
            if (rawProgram && rawProgram.toLowerCase() !== DEFAULT_PROGRAM.toLowerCase()) {
              const matchedProg = knownPrograms.find((p) => p.toLowerCase() === rawProgram.toLowerCase());
              if (matchedProg) {
                program = matchedProg;
              } else {
                program = rawProgram;
                rowErrors.push(`Unknown Program '${rawProgram}'`);
              }
            }

            let destination = rawDestination.trim();
            let destinationTeam = '';
            try {
              const destInfo = resolveWipDestination(rawDestination, { required: true });
              destination = destInfo.destinationTeamLabel;
              destinationTeam = destInfo.destinationTeam;
            } catch (destErr) {
              rowErrors.push(destErr.message);
            }

            if (!isAllowedDemoFlaRack(store, rack)) {
              rowErrors.push(
                `Invalid or inactive Rack '${rack || 'empty'}'. Allowed: ${getActiveDemoFlaRackLabels(store).join(', ')}`
              );
            }
            const qty = qtyRaw !== '' ? Number(qtyRaw) : 0;
            if (!Number.isFinite(qty) || qty < 0) rowErrors.push('Quantity must be a non-negative number');
            const minStockThreshold = Number(minThresholdRaw || 10);

            if (trackingId) {
              if (fileTrackingSet.has(trackingId)) {
                duplicateRowsInFile += 1;
                rowErrors.push(`Duplicate Tracking ID '${trackingId}' found in uploaded file`);
              } else {
                fileTrackingSet.add(trackingId);
              }
            }

            if (barcode) {
              if (fileBarcodeSet.has(barcode)) {
                rowErrors.push(`Duplicate Barcode '${barcode}' appears multiple times in file`);
              } else {
                fileBarcodeSet.add(barcode);
                const owner = store.inventoryRecords.find((r) => r.active && r.barcode === barcode);
                if (owner && (!trackingId || owner.trackingId !== trackingId)) {
                  rowErrors.push(`Barcode '${barcode}' already belongs to ${owner.trackingId || owner.partNumber}`);
                }
              }
            }

            const existing = trackingId
              ? store.inventoryRecords.find((r) => r.active && r.trackingId === trackingId)
              : null;
            const status = existing ? 'EXISTING_DB' : 'NEW';

            if (rowErrors.length > 0) {
              errors.push({
                rowNumber,
                trackingId: trackingId || 'N/A',
                partNumber: partNumber || 'N/A',
                reasons: rowErrors,
              });
            }

            parsedRows.push({
              rowNumber,
              partNumber,
              mpn,
              supplierName,
              trackingId,
              program,
              destination,
              destinationTeam,
              poNumber,
              trackingMode,
              quantity: Number.isFinite(qty) ? qty : 0,
              availableQuantity: Number.isFinite(qty) ? qty : 0,
              minStockThreshold: Number.isFinite(minStockThreshold) ? minStockThreshold : 10,
              rack,
              bin,
              storageBox: rack && bin ? `${rack} / ${bin}` : '',
              barcode,
              remarks,
              status,
              isValid: rowErrors.length === 0,
              errors: rowErrors,
              isExisting: Boolean(existing),
            });
          }
        });

        const validCount = parsedRows.filter((r) => r.isValid).length;
        const invalidCount = parsedRows.length - validCount;

        if (invalidCount > 0) {
          logWarn('EXCEL', 'Excel import preview completed with row validation warnings', {
            operation: 'IMPORT_PREVIEW_VALIDATION_ISSUES',
            totalRows: parsedRows.length,
            validRows: validCount,
            invalidRows: invalidCount,
            actorId: req.user ? String(req.user._id) : null,
          });
        }

        res.json({
          success: true,
          worksheetTitle: sheet.name || 'Sheet1',
          summary: {
            totalRows: parsedRows.length,
            validRows: validCount,
            invalidRows: invalidCount,
            newRecords: parsedRows.filter((r) => r.isValid && !r.isExisting).length,
            existingRecords: parsedRows.filter((r) => r.isExisting).length,
            duplicateRowsInFile,
          },
          previewRows: parsedRows.slice(0, 50),
          allRows: parsedRows,
          rows: parsedRows,
          errors,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  inventoryRouter.post('/import/confirm', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const { rows, allRows, mode, duplicatePolicy, duplicateMode } = req.body || {};
    const targetRows = rows || allRows || [];
    let effectiveMode = mode || duplicatePolicy || duplicateMode || 'SKIP_DUPLICATES';
    if (effectiveMode === 'SKIP') effectiveMode = 'SKIP_DUPLICATES';
    if (effectiveMode === 'INWARD_RECEIPT') effectiveMode = 'IMPORT_AS_INWARD_RECEIPT';

    const knownPrograms = mergeKnownPrograms(PREDEFINED_PROGRAMS, store.settings?.allowedPrograms || []);
    const now = new Date();
    let importedCount = 0;
    let skippedCount = 0;
    let updatedCount = 0;
    const failed = [];
    const batchTrackingSeen = new Set();

    for (const row of targetRows) {
      if (row.isValid === false && row.errors?.length) {
        failed.push({
          rowNumber: row.rowNumber,
          trackingId: row.trackingId,
          partNumber: row.partNumber,
          reason: row.errors.join('; '),
        });
        continue;
      }

      const trackingUpper = String(row.trackingId || '').trim().toUpperCase();
      if (!row.partNumber || !row.mpn) {
        failed.push({ rowNumber: row.rowNumber, trackingId: trackingUpper, reason: 'Missing required fields' });
        continue;
      }

      if (trackingUpper) {
        if (batchTrackingSeen.has(trackingUpper)) {
          skippedCount += 1;
          continue;
        }
        batchTrackingSeen.add(trackingUpper);
      }

      const rackUpper = String(row.rack || '').trim().toUpperCase();
      if (!isAllowedDemoFlaRack(store, rackUpper)) {
        failed.push({ rowNumber: row.rowNumber, trackingId: trackingUpper, reason: `Invalid rack '${row.rack}'` });
        continue;
      }

      let destInfo;
      try {
        destInfo = resolveWipDestination(row.destination || row.destinationTeam, { required: true });
      } catch (destErr) {
        failed.push({ rowNumber: row.rowNumber, trackingId: trackingUpper, reason: destErr.message });
        continue;
      }

      let resolvedProg;
      try {
        resolvedProg = resolveProgramSelection({ program: row.program, existingPrograms: knownPrograms });
      } catch (progErr) {
        failed.push({ rowNumber: row.rowNumber, trackingId: trackingUpper, reason: progErr.message });
        continue;
      }

      const parsedQty = Number(row.quantity !== undefined ? row.quantity : row.availableQuantity);
      if (!Number.isFinite(parsedQty) || parsedQty < 0) {
        failed.push({ rowNumber: row.rowNumber, trackingId: trackingUpper, reason: 'Invalid quantity' });
        continue;
      }

      const existing = trackingUpper
        ? store.inventoryRecords.find((r) => r.active && r.trackingId === trackingUpper)
        : null;
      if (existing) {
        if (effectiveMode === 'UPDATE_METADATA') {
          existing.mpn = String(row.mpn || existing.mpn).trim().toUpperCase();
          if (row.supplierName) existing.supplierName = String(row.supplierName).trim();
          existing.program = resolvedProg.program;
          existing.destinationTeam = destInfo.destinationTeam;
          existing.destinationTeamLabel = destInfo.destinationTeamLabel;
          existing.minStockThreshold = Number(row.minStockThreshold ?? existing.minStockThreshold);
          existing.rack = rackUpper;
          existing.bin = String(row.bin || existing.bin).trim().toUpperCase();
          existing.storageBox = `${existing.rack} / ${existing.bin}`;
          existing.remarks = row.remarks ?? existing.remarks;
          existing.updatedAt = now;
          updatedCount += 1;
        } else if (effectiveMode === 'IMPORT_AS_INWARD_RECEIPT' && parsedQty > 0) {
          existing.availableQuantity += parsedQty;
          existing.rack = rackUpper;
          existing.bin = String(row.bin || existing.bin).trim().toUpperCase();
          existing.storageBox = `${existing.rack} / ${existing.bin}`;
          existing.lastInwardDate = now;
          existing.updatedAt = now;
          const flaBal = store.teamInventories.find(
            (b) => String(b.inventoryRecord) === String(existing._id) && b.owningTeam === 'FLA'
          );
          if (flaBal) {
            flaBal.availableQuantity = existing.availableQuantity;
            flaBal.receivedQuantity = (flaBal.receivedQuantity || 0) + parsedQty;
            flaBal.receivedDate = now;
            flaBal.updatedAt = now;
          }
          store.transactions.push({
            _id: newObjectId(),
            transactionId: generateDemoTxnId('TXN-INW'),
            type: TRANSACTION_TYPES.INWARD,
            inventoryRecord: existing._id,
            partNumber: existing.partNumber,
            mpn: existing.mpn,
            trackingId: existing.trackingId,
            barcode: existing.barcode,
            program: existing.program,
            rack: existing.rack,
            bin: existing.bin,
            storageBox: existing.storageBox,
            quantity: parsedQty,
            transactionDate: now,
            recipient: 'FLA Central Inventory',
            referenceNumber: 'EXCEL-IMPORT-RECEIPT',
            remarks: row.remarks || 'Bulk inward receipt',
            processedBy: req.user._id,
            processedByName: req.user.name,
            sourceTeam: '',
            destinationTeam: 'FLA',
            createdAt: now,
            updatedAt: now,
          });
          updatedCount += 1;
        } else {
          skippedCount += 1;
        }
        continue;
      }

      const barcode = row.barcode ? String(row.barcode).trim().toUpperCase() : generateDemoBarcode(store);
      const binUpper = String(row.bin || 'BIN-01').trim().toUpperCase();
      const newRec = {
        _id: newObjectId(),
        partNumber: String(row.partNumber).trim().toUpperCase(),
        mpn: String(row.mpn).trim().toUpperCase(),
        supplierName: row.supplierName ? String(row.supplierName).trim() : '',
        trackingId: trackingUpper,
        barcode,
        program: resolvedProg.program,
        destinationTeam: destInfo.destinationTeam,
        destinationTeamLabel: destInfo.destinationTeamLabel,
        poNumber: row.poNumber ? String(row.poNumber).trim().toUpperCase() : '',
        trackingMode: row.trackingMode === 'SERIALIZED' ? 'SERIALIZED' : 'QUANTITY',
        availableQuantity: parsedQty,
        minStockThreshold: Number(row.minStockThreshold) || 10,
        rack: rackUpper,
        bin: binUpper,
        storageBox: `${rackUpper} / ${binUpper}`,
        remarks: row.remarks || '',
        lastInwardDate: now,
        active: true,
        createdBy: req.user._id,
        updatedBy: req.user._id,
        createdAt: now,
        updatedAt: now,
      };
      store.inventoryRecords.push(newRec);
      store.teamInventories.push({
        _id: newObjectId(),
        inventoryRecord: newRec._id,
        owningTeam: 'FLA',
        availableQuantity: newRec.availableQuantity,
        receivedQuantity: newRec.availableQuantity,
        lastRequestId: '',
        lastTransferId: '',
        assignedLocation: newRec.storageBox,
        rack: newRec.rack,
        pin: newRec.bin,
        bin: newRec.bin,
        locationStatus: 'ASSIGNED',
        locationAssignedAt: now,
        locationAssignedBy: req.user._id,
        locationAssignedByName: req.user.name,
        locationHistory: [],
        receivedDate: now,
        lastTransferredBy: req.user._id,
        active: true,
        createdAt: now,
        updatedAt: now,
      });
      if (parsedQty > 0) {
        store.transactions.push({
          _id: newObjectId(),
          transactionId: generateDemoTxnId('TXN-INW'),
          type: TRANSACTION_TYPES.INWARD,
          inventoryRecord: newRec._id,
          partNumber: newRec.partNumber,
          mpn: newRec.mpn,
          trackingId: newRec.trackingId,
          barcode: newRec.barcode,
          program: newRec.program,
          rack: newRec.rack,
          bin: newRec.bin,
          storageBox: newRec.storageBox,
          quantity: newRec.availableQuantity,
          transactionDate: now,
          recipient: 'FLA Central Inventory',
          poNumber: newRec.poNumber || '',
          referenceNumber: newRec.poNumber || 'BULK-IMPORT',
          remarks: newRec.remarks || 'Bulk Excel Import',
          processedBy: req.user._id,
          processedByName: req.user.name,
          sourceTeam: '',
          destinationTeam: 'FLA',
          createdAt: now,
          updatedAt: now,
        });
      }
      createDemoTeamNotification({
        inventoryRecord: newRec,
        actorUser: req.user,
        destinationTeam: destInfo.destinationTeam,
        destinationTeamLabel: destInfo.destinationTeamLabel,
        dedupeKey: `fla-inward:${trackingUpper || newRec._id}`,
      });
      importedCount += 1;
    }

    if (failed.length > 0) {
      logWarn('EXCEL', 'Excel bulk import finished with partial failures', {
        operation: 'IMPORT_CONFIRM',
        importedCount,
        updatedCount,
        skippedCount,
        failedCount: failed.length,
        actorId: req.user ? String(req.user._id) : null,
      });
    } else {
      logInfo('EXCEL', 'Excel bulk import completed', {
        operation: 'IMPORT_CONFIRM',
        importedCount,
        updatedCount,
        skippedCount,
        failedCount: 0,
        actorId: req.user ? String(req.user._id) : null,
      });
    }

    res.json({
      success: true,
      summary: {
        imported: importedCount,
        updated: updatedCount,
        skipped: skippedCount,
        failed: failed.length,
      },
      failureDetails: failed,
      failedRows: failed,
      message: `Bulk import complete: ${importedCount} created, ${updatedCount} updated, ${skippedCount} skipped.`,
    });
  });

  // GET /api/inventory
  inventoryRouter.get('/', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const {
      q = '',
      program = 'ALL',
      rack = 'ALL',
      bin = 'ALL',
      storageBox = 'ALL',
      stockStatus = 'ALL',
      sortBy = 'lastInwardDate',
      sortOrder = 'desc',
      page = 1,
      limit = 10,
    } = req.query;

    let list = store.inventoryRecords.filter((r) => r.active);
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((r) =>
        [r.partNumber, r.mpn, r.supplierName, r.trackingId, r.barcode, r.poNumber, r.rack, r.bin, r.storageBox]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }
    if (program && program !== 'ALL') {
      list = list.filter((r) => r.program === program);
    }
    if (rack && rack !== 'ALL') {
      list = list.filter((r) => r.rack === rack.trim().toUpperCase());
    }
    if (bin && bin !== 'ALL') {
      list = list.filter((r) => r.bin === bin.trim().toUpperCase());
    }
    if (storageBox && storageBox !== 'ALL') {
      list = list.filter((r) => r.storageBox === storageBox.trim().toUpperCase());
    }
    if (stockStatus === 'IN_STOCK') {
      list = list.filter((r) => r.availableQuantity > 0);
    } else if (stockStatus === 'LOW_STOCK') {
      list = list.filter((r) => r.availableQuantity > 0 && r.availableQuantity <= r.minStockThreshold);
    } else if (stockStatus === 'OUT_OF_STOCK' || stockStatus === 'CRITICAL_STOCK') {
      list = list.filter((r) => r.availableQuantity === 0);
    }

    const dir = sortOrder === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortBy === 'lastInwardDate' || sortBy === 'createdAt' || sortBy === 'updatedAt') {
        const ta = new Date(a[sortBy] || a.createdAt || 0).getTime();
        const tb = new Date(b[sortBy] || b.createdAt || 0).getTime();
        const diff = (ta - tb) * dir;
        if (diff !== 0) return diff;
        return String(b._id).localeCompare(String(a._id));
      }
      const av = a[sortBy];
      const bv = b[sortBy];
      if (typeof av === 'number' && typeof bv === 'number') {
        const diff = (av - bv) * dir;
        if (diff !== 0) return diff;
        return String(b._id).localeCompare(String(a._id));
      }
      const cmp = String(av || '').localeCompare(String(bv || '')) * dir;
      if (cmp !== 0) return cmp;
      return String(b._id).localeCompare(String(a._id));
    });

    const { slice, pagination } = paginateArray(list, page, limit);
    const items = slice.map((r) => ({
      ...r,
      createdBy: populateUserStub(store, r.createdBy),
      updatedBy: populateUserStub(store, r.updatedBy),
    }));

    const activeAll = store.inventoryRecords.filter((r) => r.active);
    const binSource = rack && rack !== 'ALL'
      ? activeAll.filter((r) => r.rack === rack.trim().toUpperCase())
      : activeAll;
    const mergedPrograms = mergeKnownPrograms(
      PREDEFINED_PROGRAMS,
      store.settings?.allowedPrograms || [],
      activeAll.map((r) => r.program)
    );
    res.json({
      success: true,
      items,
      pagination,
      filters: {
        availablePrograms: mergedPrograms,
        availableRacks: Array.from(
          new Set([
            ...(store.teamLocations || [])
              .filter((l) => l.owningTeam === 'FLA' && l.active !== false)
              .map((l) => l.normalizedName),
            ...activeAll.map((r) => r.rack).filter(Boolean),
          ])
        ).sort(),
        availableBins: Array.from(new Set(binSource.map((r) => r.bin).filter(Boolean))).sort(),
        availableBoxes: Array.from(new Set(activeAll.map((r) => r.storageBox).filter(Boolean))).sort(),
      },
    });
  });

  // GET /api/inventory/check-part
  inventoryRouter.get('/check-part', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const rawPart = req.query?.partNumber ? String(req.query.partNumber).trim().toUpperCase() : '';
    if (!rawPart) {
      return res.json({ success: true, exists: false, item: null, matches: [] });
    }
    const matches = store.inventoryRecords
      .filter((r) => r.active && String(r.partNumber || '').trim().toUpperCase() === rawPart)
      .sort((a, b) => new Date(b.lastInwardDate || b.createdAt || 0) - new Date(a.lastInwardDate || a.createdAt || 0));

    res.json({
      success: true,
      exists: matches.length > 0,
      item: matches[0] || null,
      matches,
    });
  });

  // GET /api/inventory/:id
  inventoryRouter.get('/:id', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const item = store.inventoryRecords.find((r) => String(r._id) === String(req.params.id) && r.active);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Inventory record not found' });
    }
    const allItemTxns = store.transactions
      .filter((t) => String(t.inventoryRecord) === String(item._id))
      .map((t) => ({ ...t, processedBy: populateUserStub(store, t.processedBy) }));

    const transactions = [...allItemTxns]
      .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
      .slice(0, 50);

    const inwardHistory = allItemTxns
      .filter((t) => t.type === TRANSACTION_TYPES.INWARD)
      .sort((a, b) => new Date(a.transactionDate) - new Date(b.transactionDate));

    res.json({
      success: true,
      item: {
        ...item,
        createdBy: populateUserStub(store, item.createdBy),
        updatedBy: populateUserStub(store, item.updatedBy),
      },
      transactions,
      inwardHistory,
    });
  });

  // POST /api/inventory
  inventoryRouter.post('/', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const {
      partNumber,
      mpn,
      supplierName = '',
      supplierDetails = '',
      supplierLocation = '',
      trackingId = '',
      program,
      customProgram,
      destination,
      destinationTeam: rawDestinationTeam,
      poNumber = '',
      trackingMode = 'QUANTITY',
      quantity,
      minStockThreshold = 10,
      rack,
      bin,
      remarks = '',
    } = req.body;

    if (!partNumber || !mpn || quantity === undefined || !rack || !bin) {
      return res.status(400).json({
        success: false,
        message: 'Part Number, MPN, Quantity, Rack, and Bin are required.',
      });
    }

    let destInfo;
    try {
      destInfo = resolveWipDestination(destination !== undefined ? destination : rawDestinationTeam, {
        required: true,
      });
    } catch (destErr) {
      return res.status(destErr.statusCode || 400).json({ success: false, message: destErr.message });
    }

    let resolvedProgram;
    try {
      resolvedProgram = resolveProgramSelection({
        program,
        customProgram,
        existingPrograms: store.settings?.allowedPrograms || [],
      });
    } catch (progErr) {
      return res.status(progErr.statusCode || 400).json({ success: false, message: progErr.message });
    }

    const rackUpper = String(rack).trim().toUpperCase();
    if (!isAllowedDemoFlaRack(store, rackUpper)) {
      return res.status(400).json({
        success: false,
        message: `Invalid or inactive Rack '${rack}'. Allowed options: ${getActiveDemoFlaRackLabels(store).join(', ')}.`,
      });
    }

    const parsedQty = Number(quantity);
    if (!Number.isFinite(parsedQty) || parsedQty < 0) {
      return res.status(400).json({ success: false, message: 'Quantity must be a non-negative number.' });
    }

    const trackingUpper = trackingId ? String(trackingId).trim().toUpperCase() : '';
    const partUpper = String(partNumber).trim().toUpperCase();
    const mpnUpper = String(mpn).trim().toUpperCase();
    const cleanTrackingMode = trackingMode === 'SERIALIZED' ? 'SERIALIZED' : 'QUANTITY';

    if (trackingUpper) {
      const duplicateByTrk = store.inventoryRecords.find((r) => r.active && r.trackingId === trackingUpper);
      if (duplicateByTrk) {
        return res.status(409).json({
          success: false,
          message: `Tracking ID '${trackingUpper}' already exists in inventory (${duplicateByTrk.partNumber}).`,
        });
      }
    }

    // Authoritative current server timestamp (never trust client-submitted inwardDate)
    const now = new Date();
    const effectiveDate = now;
    const binUpper = String(bin).trim().toUpperCase();
    const barcode = generateDemoBarcode(store);

    const resolvedSupLoc = String(supplierLocation || supplierDetails || '').trim();
    const resolvedSupDet = String(supplierDetails || supplierLocation || '').trim();

    const newRecord = {
      _id: newObjectId(),
      partNumber: partUpper,
      mpn: mpnUpper,
      supplierName: String(supplierName || '').trim(),
      supplierDetails: resolvedSupDet,
      supplierLocation: resolvedSupLoc,
      trackingId: trackingUpper,
      barcode,
      program: resolvedProgram.program,
      destinationTeam: destInfo.destinationTeam,
      destinationTeamLabel: destInfo.destinationTeamLabel,
      poNumber: poNumber ? String(poNumber).trim().toUpperCase() : '',
      trackingMode: cleanTrackingMode,
      availableQuantity: parsedQty,
      minStockThreshold: Number(minStockThreshold) >= 0 ? Number(minStockThreshold) : 10,
      rack: rackUpper,
      bin: binUpper,
      storageBox: `${rackUpper} / ${binUpper}`,
      remarks: String(remarks || '').trim(),
      lastInwardDate: effectiveDate,
      active: true,
      createdBy: req.user._id,
      updatedBy: req.user._id,
      createdAt: now,
      updatedAt: now,
    };

    if (resolvedProgram.isNewCustom && store.settings) {
      store.settings.allowedPrograms = mergeKnownPrograms(store.settings.allowedPrograms, [resolvedProgram.program]);
    }

    store.inventoryRecords.push(newRecord);
    store.teamInventories.push({
      _id: newObjectId(),
      inventoryRecord: newRecord._id,
      owningTeam: 'FLA',
      availableQuantity: parsedQty,
      receivedQuantity: parsedQty,
      lastRequestId: '',
      lastTransferId: '',
      assignedLocation: newRecord.storageBox,
      rack: rackUpper,
      pin: binUpper,
      bin: binUpper,
      locationStatus: 'ASSIGNED',
      locationAssignedAt: now,
      locationAssignedBy: req.user._id,
      locationAssignedByName: req.user.name,
      locationHistory: [],
      receivedDate: effectiveDate,
      lastTransferredBy: req.user._id,
      active: true,
      createdAt: now,
      updatedAt: now,
    });

    let txn = null;
    if (parsedQty > 0) {
      txn = {
        _id: newObjectId(),
        transactionId: generateDemoTxnId('TXN-INW'),
        type: TRANSACTION_TYPES.INWARD,
        inventoryRecord: newRecord._id,
        partNumber: newRecord.partNumber,
        mpn: newRecord.mpn,
        trackingId: newRecord.trackingId,
        barcode: newRecord.barcode,
        program: newRecord.program,
        rack: rackUpper,
        bin: binUpper,
        storageBox: newRecord.storageBox,
        quantity: parsedQty,
        previousQuantity: 0,
        newQuantity: parsedQty,
        transactionDate: effectiveDate,
        recipient: 'FLA Central Inventory',
        supplierName: newRecord.supplierName || '',
        supplierDetails: newRecord.supplierDetails || '',
        supplierLocation: newRecord.supplierLocation || '',
        poNumber: newRecord.poNumber || '',
        referenceNumber: newRecord.poNumber || 'NEW-PART',
        remarks: newRecord.remarks || 'Initial part registration',
        processedBy: req.user._id,
        processedByName: req.user.name,
        sourceTeam: '',
        destinationTeam: 'FLA',
        createdAt: now,
        updatedAt: now,
      };
      store.transactions.push(txn);
    }

    createDemoTeamNotification({
      inventoryRecord: newRecord,
      actorUser: req.user,
      destinationTeam: destInfo.destinationTeam,
      destinationTeamLabel: destInfo.destinationTeamLabel,
      dedupeKey: `fla-inward:${trackingUpper || newRecord._id}`,
    });

    logInfo('INVENTORY', 'Component registered in FLA inventory', {
      operation: 'CREATE',
      componentId: String(newRecord._id),
      partNumber: newRecord.partNumber,
      quantityChange: parsedQty,
      newQuantity: parsedQty,
      sourceTeam: 'EXTERNAL',
      destinationTeam: 'FLA',
      assignedTeam: destInfo.destinationTeam,
      barcode: newRecord.barcode,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      item: newRecord,
      transaction: txn,
      message: `Part ${newRecord.partNumber} registered for ${destInfo.destinationTeamLabel} in FLA Central Inventory.`,
    });
  });

  // PATCH /api/inventory/:id
  inventoryRouter.patch('/:id', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const record = store.inventoryRecords.find((r) => String(r._id) === String(req.params.id) && r.active);
    if (!record) {
      return res.status(404).json({ success: false, message: 'Inventory record not found' });
    }

    if (req.body.availableQuantity !== undefined && Number(req.body.availableQuantity) !== record.availableQuantity) {
      return res.status(400).json({
        success: false,
        message: 'Direct stock quantity adjustment is prohibited. Use "Receive Stock" or "New Outward" workflows to maintain complete audit history.',
      });
    }

    const {
      partNumber,
      mpn,
      supplierName,
      supplierDetails,
      supplierLocation,
      trackingId,
      trackingMode,
      program,
      customProgram,
      destination,
      poNumber,
      rack,
      bin,
      minStockThreshold,
      remarks,
    } = req.body;

    if (partNumber !== undefined) {
      const cleanPart = String(partNumber).trim().toUpperCase();
      if (!cleanPart) {
        return res.status(400).json({ success: false, message: 'Part Number is required.' });
      }
      record.partNumber = cleanPart;
    }
    if (mpn !== undefined) {
      const cleanMpnVal = String(mpn).trim().toUpperCase();
      if (!cleanMpnVal) {
        return res.status(400).json({ success: false, message: 'MPN is required.' });
      }
      record.mpn = cleanMpnVal;
    }
    if (supplierName !== undefined) {
      record.supplierName = supplierName ? String(supplierName).trim() : '';
    }
    if (supplierLocation !== undefined) {
      record.supplierLocation = supplierLocation ? String(supplierLocation).trim() : '';
      if (supplierDetails === undefined) record.supplierDetails = record.supplierLocation;
    }
    if (supplierDetails !== undefined) {
      record.supplierDetails = supplierDetails ? String(supplierDetails).trim() : '';
      if (supplierLocation === undefined) record.supplierLocation = record.supplierDetails;
    }
    if (trackingId !== undefined) {
      const cleanTrkVal = trackingId ? String(trackingId).trim().toUpperCase() : '';
      if (cleanTrkVal && cleanTrkVal !== (record.trackingId || '').toUpperCase()) {
        const dup = store.inventoryRecords.find(
          (r) => r.active && String(r._id) !== String(record._id) && r.trackingId === cleanTrkVal
        );
        if (dup) {
          return res.status(409).json({
            success: false,
            message: `Tracking ID '${cleanTrkVal}' is already assigned to another inventory record.`,
          });
        }
      }
      record.trackingId = cleanTrkVal;
    }
    if (trackingMode !== undefined && ['QUANTITY', 'SERIALIZED'].includes(String(trackingMode).trim().toUpperCase())) {
      record.trackingMode = String(trackingMode).trim().toUpperCase();
    }
    if (poNumber !== undefined) record.poNumber = poNumber ? String(poNumber).trim().toUpperCase() : '';
    if (program !== undefined) {
      try {
        const resolvedProg = resolveProgramSelection({
          program,
          customProgram,
          existingPrograms: store.settings?.allowedPrograms || [],
        });
        record.program = resolvedProg.program;
        if (resolvedProg.isNewCustom && store.settings) {
          store.settings.allowedPrograms = mergeKnownPrograms(store.settings.allowedPrograms, [resolvedProg.program]);
        }
      } catch (progErr) {
        return res.status(progErr.statusCode || 400).json({ success: false, message: progErr.message });
      }
    }
    if (destination !== undefined) {
      try {
        const destInfo = resolveWipDestination(destination, { required: false });
        if (destInfo.destinationTeam) {
          record.destinationTeam = destInfo.destinationTeam;
          record.destinationTeamLabel = destInfo.destinationTeamLabel;
        }
      } catch (destErr) {
        return res.status(destErr.statusCode || 400).json({ success: false, message: destErr.message });
      }
    }
    if (rack !== undefined) {
      const rUpper = String(rack).trim().toUpperCase();
      if (rUpper !== record.rack && !isAllowedDemoFlaRack(store, rUpper)) {
        return res.status(400).json({
          success: false,
          message: `Invalid or inactive Rack '${rack}'. Allowed: ${getActiveDemoFlaRackLabels(store).join(', ')}.`,
        });
      }
      record.rack = rUpper;
    }
    if (bin !== undefined) record.bin = String(bin).trim().toUpperCase();
    record.storageBox = `${record.rack} / ${record.bin}`;
    if (minStockThreshold !== undefined) {
      const parsedThresh = Number(minStockThreshold);
      if (isNaN(parsedThresh) || parsedThresh < 0) {
        return res.status(400).json({
          success: false,
          message: 'Minimum Stock Threshold must be a valid non-negative number.',
        });
      }
      record.minStockThreshold = parsedThresh;
    }
    if (remarks !== undefined) record.remarks = String(remarks).trim();
    record.updatedBy = req.user._id;
    record.updatedAt = new Date();

    const flaBal = store.teamInventories.find(
      (b) => String(b.inventoryRecord) === String(record._id) && b.owningTeam === 'FLA'
    );
    if (flaBal) {
      flaBal.rack = record.rack;
      flaBal.pin = record.bin;
      flaBal.bin = record.bin;
      flaBal.assignedLocation = record.storageBox;
      flaBal.updatedAt = new Date();
    }

    logInfo('INVENTORY', 'Component metadata updated', {
      operation: 'UPDATE',
      componentId: String(record._id),
      partNumber: record.partNumber,
      sourceTeam: 'FLA',
      destinationTeam: record.destinationTeam || 'FLA',
      rack: record.rack,
      bin: record.bin,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({ success: true, item: record, message: 'Inventory metadata updated.' });
  });

  // DELETE /api/inventory/:id (ADMIN and FLA; block if stock or transaction/request history exists)
  inventoryRouter.delete('/:id', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const idx = store.inventoryRecords.findIndex((r) => String(r._id) === String(req.params.id));
    if (idx === -1) {
      return res.status(404).json({ success: false, message: 'Inventory record not found' });
    }
    const record = store.inventoryRecords[idx];
    const suppliedConfirm =
      req.body?.confirmPartNumber !== undefined
        ? req.body.confirmPartNumber
        : req.query?.confirmPartNumber;
    if (suppliedConfirm !== undefined && String(suppliedConfirm) !== String(record.partNumber)) {
      logWarn('INVENTORY', 'Component deletion rejected: Part Number confirmation mismatch', {
        operation: 'DELETE_BLOCKED',
        componentId: String(record._id),
        partNumber: record.partNumber,
        reason: 'PART_NUMBER_CONFIRMATION_MISMATCH',
        actorId: req.user ? String(req.user._id) : null,
      });
      return res.status(400).json({
        success: false,
        code: 'PART_NUMBER_CONFIRMATION_MISMATCH',
        message: 'Part Number confirmation does not match (exact, case-sensitive match required).',
      });
    }
    const teamBalances = store.teamInventories.filter((b) => String(b.inventoryRecord) === String(record._id));
    const teamStock = teamBalances.reduce((sum, b) => sum + Math.max(0, Number(b.availableQuantity) || 0), 0);
    const totalStock = Math.max(Number(record.availableQuantity) || 0, teamStock);
    const txnCount = store.transactions.filter((t) => String(t.inventoryRecord) === String(record._id)).length;
    const reqCount = (store.requests || []).filter(
      (rq) =>
        String(rq.inventoryRecord) === String(record._id) ||
        (rq.items || []).some((it) => String(it.inventoryRecord) === String(record._id))
    ).length;

    if (totalStock > 0 || txnCount > 0 || reqCount > 0) {
      logWarn('INVENTORY', 'Component deletion blocked: active stock or audit history present', {
        operation: 'DELETE_BLOCKED',
        componentId: String(record._id),
        partNumber: record.partNumber,
        stockQuantity: totalStock,
        transactionCount: txnCount,
        requestCount: reqCount,
        actorId: req.user ? String(req.user._id) : null,
      });
      return res.status(400).json({
        success: false,
        code: 'DELETE_UNSAFE_USE_DEACTIVATE',
        canDeactivateInstead: true,
        stockQuantity: totalStock,
        transactionCount: txnCount,
        requestCount: reqCount,
        message: `Cannot permanently delete '${record.partNumber}': this component has ${totalStock} unit(s) of stock and/or ${txnCount} stock movement transaction(s) that must be retained for audit history. Please deactivate this component instead.`,
      });
    }

    store.teamInventories = store.teamInventories.filter((b) => String(b.inventoryRecord) !== String(record._id));
    store.inventoryRecords.splice(idx, 1);

    logInfo('INVENTORY', 'Component permanently deleted', {
      operation: 'DELETE',
      componentId: String(record._id),
      partNumber: record.partNumber,
      quantityChange: 0,
      sourceTeam: 'FLA',
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Component ${record.partNumber} deleted permanently (no stock or audit history existed).`,
    });
  });

  // PATCH /api/inventory/:id/deactivate (ADMIN and FLA — preserves audit history)
  inventoryRouter.patch('/:id/deactivate', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const record = store.inventoryRecords.find((r) => String(r._id) === String(req.params.id));
    if (!record) {
      return res.status(404).json({ success: false, message: 'Inventory record not found' });
    }
    record.active = false;
    record.updatedBy = req.user._id;
    record.updatedAt = new Date();
    store.teamInventories.forEach((b) => {
      if (String(b.inventoryRecord) === String(record._id)) {
        b.active = false;
      }
    });
    logInfo('INVENTORY', 'Component deactivated cleanly while retaining audit history', {
      operation: 'DEACTIVATE',
      componentId: String(record._id),
      partNumber: record.partNumber,
      sourceTeam: 'FLA',
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      item: record,
      message: `Component ${record.partNumber} deactivated while preserving audit history.`,
    });
  });

  // =========================================================================
  // 2. STOCK ROUTER (/api/stock) — ADMIN & FLA
  // =========================================================================
  const stockRouter = express.Router();

  stockRouter.post('/inward', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const {
      inventoryRecordId,
      quantity,
      rack,
      bin,
      supplierName,
      supplierDetails,
      supplierLocation,
      trackingId,
      poNumber,
      destination,
      minStockThreshold,
      remarks = '',
      referenceNumber = '',
      inwardDate,
      idempotencyKey,
    } = req.body;
    const parsedQty = Number(quantity);
    if (!inventoryRecordId || !Number.isFinite(parsedQty) || parsedQty <= 0) {
      return res.status(400).json({ success: false, message: 'Valid Inventory Record ID and positive quantity required.' });
    }

    const cleanIdemp = idempotencyKey ? String(idempotencyKey).trim() : '';
    if (cleanIdemp) {
      const dupTxn = store.transactions.find((t) => t.idempotencyKey && t.idempotencyKey === cleanIdemp);
      if (dupTxn) {
        const rec = store.inventoryRecords.find((r) => String(r._id) === String(dupTxn.inventoryRecord));
        return res.status(200).json({
          success: true,
          alreadyProcessed: true,
          item: rec,
          transaction: dupTxn,
          message: `Inward receipt already recorded (${dupTxn.transactionId}).`,
        });
      }
    }

    const record = store.inventoryRecords.find((r) => String(r._id) === String(inventoryRecordId) && r.active);
    if (!record) {
      return res.status(404).json({ success: false, message: 'Inventory record not found.' });
    }

    let nextRack = record.rack;
    if (rack && rack.trim()) {
      const rUpper = rack.trim().toUpperCase();
      if (rUpper !== record.rack && !isAllowedDemoFlaRack(store, rUpper)) {
        return res.status(400).json({
          success: false,
          message: `Invalid or inactive Rack '${rack}'. Allowed: ${getActiveDemoFlaRackLabels(store).join(', ')}.`,
        });
      }
      nextRack = rUpper;
    }

    if (destination !== undefined && String(destination).trim()) {
      try {
        const destInfo = resolveWipDestination(destination, { required: false });
        if (destInfo.destinationTeam) {
          record.destinationTeam = destInfo.destinationTeam;
          record.destinationTeamLabel = destInfo.destinationTeamLabel;
        }
      } catch (destErr) {
        return res.status(destErr.statusCode || 400).json({ success: false, message: destErr.message });
      }
    }

    if (trackingId && String(trackingId).trim() && !record.trackingId) {
      const cleanTrk = String(trackingId).trim().toUpperCase();
      if (store.inventoryRecords.some((r) => String(r._id) !== String(record._id) && r.trackingId === cleanTrk)) {
        return res.status(409).json({ success: false, message: `Tracking ID '${cleanTrk}' already exists in inventory.` });
      }
      record.trackingId = cleanTrk;
    }

    if (supplierName !== undefined && String(supplierName).trim()) {
      record.supplierName = String(supplierName).trim();
    }
    if (supplierLocation !== undefined && String(supplierLocation).trim()) {
      record.supplierLocation = String(supplierLocation).trim();
      if (supplierDetails === undefined) record.supplierDetails = record.supplierLocation;
    }
    if (supplierDetails !== undefined && String(supplierDetails).trim()) {
      record.supplierDetails = String(supplierDetails).trim();
      if (supplierLocation === undefined) record.supplierLocation = record.supplierDetails;
    }
    if (poNumber !== undefined && String(poNumber).trim()) {
      record.poNumber = String(poNumber).trim().toUpperCase();
    }
    if (minStockThreshold !== undefined && minStockThreshold !== '') {
      const parsedThresh = Number(minStockThreshold);
      if (isNaN(parsedThresh) || parsedThresh < 0) {
        return res.status(400).json({ success: false, message: 'Minimum Stock Threshold must be non-negative.' });
      }
      record.minStockThreshold = parsedThresh;
    }

    record.rack = nextRack;
    if (bin && bin.trim()) record.bin = bin.trim().toUpperCase();
    record.storageBox = `${record.rack} / ${record.bin}`;

    const now = new Date();
    const effectiveDate = resolveInwardTimestamp(inwardDate);
    const previousQuantity = Number(record.availableQuantity) || 0;
    const newQuantity = previousQuantity + parsedQty;
    record.availableQuantity = newQuantity;
    record.lastInwardDate = effectiveDate;
    record.updatedBy = req.user._id;
    record.updatedAt = now;

    const flaBal = store.teamInventories.find(
      (b) => String(b.inventoryRecord) === String(record._id) && b.owningTeam === 'FLA'
    );
    if (flaBal) {
      flaBal.availableQuantity = newQuantity;
      flaBal.receivedQuantity = (flaBal.receivedQuantity || 0) + parsedQty;
      flaBal.receivedDate = effectiveDate;
      flaBal.rack = record.rack;
      flaBal.pin = record.bin;
      flaBal.bin = record.bin;
      flaBal.assignedLocation = record.storageBox;
      flaBal.updatedAt = now;
    }

    const txn = {
      _id: newObjectId(),
      transactionId: generateDemoTxnId('TXN-INW'),
      type: TRANSACTION_TYPES.INWARD,
      inventoryRecord: record._id,
      partNumber: record.partNumber,
      mpn: record.mpn,
      trackingId: record.trackingId || '',
      barcode: record.barcode,
      program: record.program,
      rack: record.rack,
      bin: record.bin,
      storageBox: record.storageBox,
      quantity: parsedQty,
      previousQuantity,
      newQuantity,
      transactionDate: effectiveDate,
      recipient: 'FLA Central Inventory',
      supplierName: (supplierName !== undefined ? String(supplierName).trim() : '') || record.supplierName || '',
      supplierDetails:
        (supplierDetails !== undefined ? String(supplierDetails).trim() : '') ||
        (supplierLocation !== undefined ? String(supplierLocation).trim() : '') ||
        record.supplierDetails ||
        record.supplierLocation ||
        '',
      supplierLocation:
        (supplierLocation !== undefined ? String(supplierLocation).trim() : '') ||
        (supplierDetails !== undefined ? String(supplierDetails).trim() : '') ||
        record.supplierLocation ||
        record.supplierDetails ||
        '',
      poNumber: record.poNumber || '',
      referenceNumber: referenceNumber ? String(referenceNumber).trim() : record.poNumber || 'INWARD-RECEIPT',
      remarks: remarks ? String(remarks).trim() : 'Additional Inward Receipt',
      processedBy: req.user._id,
      processedByName: req.user.name,
      sourceTeam: '',
      destinationTeam: 'FLA',
      ...(cleanIdemp ? { idempotencyKey: cleanIdemp } : {}),
      createdAt: now,
      updatedAt: now,
    };
    store.transactions.push(txn);

    logInfo('STOCK', 'Additional stock inward confirmed', {
      operation: 'ADDITIONAL_INWARD',
      componentId: String(record._id),
      partNumber: record.partNumber,
      quantityChange: parsedQty,
      newQuantity: record.availableQuantity,
      sourceTeam: 'EXTERNAL',
      destinationTeam: 'FLA',
      transactionId: txn.transactionId,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      item: record,
      transaction: txn,
      message: `Received +${parsedQty} units for ${record.partNumber}.`,
    });
  });

  stockRouter.get('/outward/items', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const {
      q = '',
      program = 'ALL',
      sourceTeam: requestedSource = '',
      page = 1,
      limit = 10,
    } = req.query;

    let effectiveTeam = role;
    if (role === 'ADMIN') {
      effectiveTeam = INVENTORY_TEAMS.includes(requestedSource) ? requestedSource : 'FLA';
    } else if (!INVENTORY_TEAMS.includes(role)) {
      return res.status(403).json({ success: false, message: 'Unauthorized team access.' });
    }

    if (effectiveTeam === 'FLA') {
      let list = store.inventoryRecords.filter((r) => r.active && r.availableQuantity > 0);
      if (program && program !== 'ALL') list = list.filter((r) => r.program === program);
      if (q && q.trim()) {
        const needle = q.trim().toLowerCase();
        list = list.filter((r) =>
          [r.partNumber, r.mpn, r.trackingId, r.barcode, r.poNumber, r.rack, r.bin]
            .filter(Boolean)
            .some((f) => String(f).toLowerCase().includes(needle))
        );
      }
      list.sort((a, b) => {
        const tb = new Date(b.lastInwardDate || b.createdAt || 0).getTime();
        const ta = new Date(a.lastInwardDate || a.createdAt || 0).getTime();
        if (tb !== ta) return tb - ta;
        return String(b._id).localeCompare(String(a._id));
      });
      const { slice, pagination } = paginateArray(list, page, limit);
      const items = slice.map((r) => ({
        ...r,
        inventoryRecordId: r._id,
        owningTeam: 'FLA',
        pin: r.bin,
      }));
      return res.json({ success: true, owningTeam: 'FLA', items, pagination });
    }

    const masterMap = new Map(store.inventoryRecords.filter((r) => r.active).map((r) => [String(r._id), r]));
    let list = store.teamInventories.filter((b) => b.owningTeam === effectiveTeam && b.active && b.availableQuantity > 0);
    list = list.filter((b) => {
      const m = masterMap.get(String(b.inventoryRecord));
      if (!m) return false;
      if (program && program !== 'ALL' && m.program !== program) return false;
      if (q && q.trim()) {
        const needle = q.trim().toLowerCase();
        return [m.partNumber, m.mpn, m.trackingId, m.barcode, m.poNumber, b.rack, b.pin]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle));
      }
      return true;
    });
    list.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    const { slice, pagination } = paginateArray(list, page, limit);
    const items = slice.map((b) => {
      const m = masterMap.get(String(b.inventoryRecord));
      return {
        _id: m._id,
        inventoryRecordId: m._id,
        teamBalanceId: b._id,
        owningTeam: b.owningTeam,
        partNumber: m.partNumber,
        mpn: m.mpn,
        trackingId: m.trackingId,
        barcode: m.barcode,
        program: m.program,
        poNumber: m.poNumber || '',
        minStockThreshold: m.minStockThreshold ?? 10,
        trackingMode: m.trackingMode || 'QUANTITY',
        remarks: m.remarks || '',
        availableQuantity: b.availableQuantity,
        rack: b.rack || 'Location Pending',
        pin: b.pin || b.bin || 'Location Pending',
        bin: b.pin || b.bin || 'Location Pending',
        storageBox: b.assignedLocation || 'Location Pending',
        locationStatus: b.locationStatus || 'LOCATION_PENDING',
      };
    });
    res.json({ success: true, owningTeam: effectiveTeam, items, pagination });
  });

  stockRouter.post('/outward', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const {
      inventoryRecordId,
      trackingId,
      barcode,
      quantity,
      destination,
      destinationTeam: rawDestinationTeam,
      recipient,
      sourceTeam: requestedSourceTeam,
      poNumber,
      referenceNumber = '',
      supplierName = '',
      supplierLocation = '',
      remarks = '',
      outwardDate,
      idempotencyKey = '',
    } = req.body;

    if (!inventoryRecordId && !trackingId && !barcode) {
      return res.status(400).json({ success: false, message: 'Component identifier (Barcode, Tracking ID, or Inventory ID) is required.' });
    }
    const parsedQty = Number(quantity);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
      return res.status(400).json({ success: false, message: 'Outward quantity must be a positive whole number.' });
    }

    const userRole = req.user.role;
    let sourceTeam = userRole;
    if (userRole === 'ADMIN') {
      sourceTeam = INVENTORY_TEAMS.includes(requestedSourceTeam) ? requestedSourceTeam : 'FLA';
    } else if (!INVENTORY_TEAMS.includes(userRole)) {
      return res.status(403).json({ success: false, message: 'Your role is not authorized for outward.' });
    } else if (requestedSourceTeam && requestedSourceTeam !== userRole) {
      return res.status(403).json({
        success: false,
        message: `Access denied. ${ROLE_TO_TEAM[userRole] || userRole} cannot issue stock from ${requestedSourceTeam}.`,
      });
    }

    let destInfo;
    try {
      destInfo = resolveOutwardDestination(
        destination !== undefined ? destination : (rawDestinationTeam !== undefined ? rawDestinationTeam : recipient),
        sourceTeam
      );
    } catch (destErr) {
      return res.status(destErr.statusCode || 400).json({ success: false, message: destErr.message });
    }

    let record = null;
    if (inventoryRecordId) {
      record = store.inventoryRecords.find((r) => String(r._id) === String(inventoryRecordId) && r.active);
    } else {
      const cleanId = String(barcode || trackingId).trim().toUpperCase();
      record = store.inventoryRecords.find(
        (r) => r.active && (r.trackingId === cleanId || r.barcode === cleanId || r.partNumber === cleanId)
      );
    }
    if (!record) {
      return res.status(404).json({ success: false, message: 'Inventory record not found.' });
    }

    // Always record actual server UTC timestamp for outward transactions (never date-only midnight fallback)
    const actualTransactionTimestamp = new Date();
    const effectivePo = poNumber !== undefined ? poNumber : (referenceNumber || record.poNumber || '');
    let transferResult;
    try {
      transferResult = executeDemoTeamTransfer({
        inventoryRecordId: record._id,
        sourceTeam,
        destinationTeam: destInfo.destinationTeam,
        quantity: parsedQty,
        processedByUser: req.user,
        remarks: remarks ? String(remarks).trim() : '',
        poNumber: effectivePo,
        supplierName: supplierName ? String(supplierName).trim() : '',
        supplierLocation: supplierLocation ? String(supplierLocation).trim() : '',
        idempotencyKey,
        transferDate: actualTransactionTimestamp,
      });
    } catch (transferErr) {
      return res.status(transferErr.statusCode || 400).json({
        success: false,
        message: transferErr.message,
        availableQuantity: transferErr.availableQuantity,
      });
    }

    const remainingSourceQty =
      sourceTeam === 'FLA'
        ? transferResult.inventoryRecord.availableQuantity
        : transferResult.sourceBalance?.availableQuantity ?? 0;
    const minThreshold = record.minStockThreshold ?? 10;
    const thresholdWarning =
      remainingSourceQty <= minThreshold
        ? `Warning: Remaining stock will reach ${remainingSourceQty}, which is at or below the minimum stock threshold of ${minThreshold}.`
        : null;

    if (!transferResult.alreadyProcessed) {
      const srcLabel = ROLE_TO_TEAM[sourceTeam] || sourceTeam;
      const dstLabel = destInfo.destinationTeamLabel;
      const isWipToFgStore = WIP_ROLES.includes(sourceTeam) && destInfo.destinationTeam === FG_STORE_KEY;

      createDemoTeamNotification({
        inventoryRecord: record,
        actorUser: req.user,
        sourceTeam,
        recipientTeam: isWipToFgStore ? 'FLA' : destInfo.destinationTeam,
        recipientTeamLabel: isWipToFgStore ? ROLE_TO_TEAM.FLA : dstLabel,
        destinationTeam: destInfo.destinationTeam,
        destinationTeamLabel: dstLabel,
        quantity: parsedQty,
        poNumber: effectivePo,
        supplierName: supplierName ? String(supplierName).trim() : '',
        supplierLocation: supplierLocation ? String(supplierLocation).trim() : '',
        storageBox: transferResult.sourceBalance?.assignedLocation || record.storageBox || '',
        remarks: remarks ? String(remarks).trim() : '',
        transferId: transferResult.transferId,
        transactionId: transferResult.outwardTransaction?.transactionId || '',
        transactionDate: transferResult.outwardTransaction?.transactionDate || actualTransactionTimestamp,
        type: isWipToFgStore ? 'WIP_FG_STORE_OUTWARD' : 'TEAM_OUTWARD_RECEIVED',
        title: isWipToFgStore ? 'Stock Outward to FG Store' : `Components Received from ${srcLabel}`,
        customMessage: isWipToFgStore
          ? `${srcLabel} issued ${parsedQty} units of ${record.partNumber} to ${FG_STORE_LABEL}.`
          : `${dstLabel} received ${parsedQty} units of ${record.partNumber} from ${srcLabel}.`,
        dedupeKey: isWipToFgStore
          ? `outward-fg-fla:${transferResult.transferId}`
          : `outward:${transferResult.transferId}:${destInfo.destinationTeam}`,
      });
    }

    if (!transferResult.alreadyProcessed) {
      logInfo('STOCK', 'Outward stock transfer confirmed', {
        operation: 'OUTWARD_TRANSFER',
        componentId: String(record._id),
        partNumber: record.partNumber,
        quantityChange: -parsedQty,
        remainingQuantity: remainingSourceQty,
        sourceTeam,
        destinationTeam: destInfo.destinationTeam,
        transferId: transferResult.transferId,
        transactionId: transferResult.outwardTransaction?.transactionId || '',
        actorId: req.user ? String(req.user._id) : null,
      });
    }

    res.status(200).json({
      success: true,
      alreadyProcessed: Boolean(transferResult.alreadyProcessed),
      transferId: transferResult.transferId,
      sourceTeam,
      destinationTeam: destInfo.destinationTeam,
      destinationTeamLabel: destInfo.destinationTeamLabel,
      remainingSourceQuantity: remainingSourceQty,
      thresholdWarning,
      item: transferResult.inventoryRecord,
      sourceBalance: transferResult.sourceBalance,
      destinationBalance: transferResult.destinationBalance,
      transaction: transferResult.outwardTransaction,
      transferInTransaction: transferResult.transferInTransaction,
      message: `Issued ${parsedQty} units of ${record.partNumber} from ${ROLE_TO_TEAM[sourceTeam] || sourceTeam} to ${destInfo.destinationTeamLabel}. Remaining stock: ${remainingSourceQty}.`,
    });
  });

  stockRouter.get('/transactions', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { type = 'ALL', sourceTeam = 'ALL', destinationTeam = 'ALL', program = 'ALL', mine = 'false', q = '', page = 1, limit = 10 } = req.query;

    const INWARD_TYPES = [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN];
    const OUTWARD_TYPES = [TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN];

    let list = [...store.transactions].sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate));

    // Strict per-team ledger deduplication:
    // Each team sees ONLY 1 row per movement (INWARD when destinationTeam === team; OUTWARD when sourceTeam === team).
    if (isWip) {
      list = list.filter(
        (t) =>
          (INWARD_TYPES.includes(t.type) && t.destinationTeam === role) ||
          (OUTWARD_TYPES.includes(t.type) && t.sourceTeam === role)
      );
    } else if (role === 'FLA') {
      list = list.filter(
        (t) =>
          (INWARD_TYPES.includes(t.type) && (t.destinationTeam === 'FLA' || !t.destinationTeam)) ||
          (OUTWARD_TYPES.includes(t.type) && (t.sourceTeam === 'FLA' || !t.sourceTeam))
      );
    }

    if (sourceTeam && sourceTeam !== 'ALL') list = list.filter((t) => t.sourceTeam === sourceTeam);
    if (destinationTeam && destinationTeam !== 'ALL') list = list.filter((t) => t.destinationTeam === destinationTeam);
    if (program && program !== 'ALL') list = list.filter((t) => t.program === program);
    if (mine === 'true') {
      list = list.filter((t) => (isWip ? t.sourceTeam === role : String(t.processedBy) === String(req.user._id)));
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
        [t.transactionId, t.transferId, t.partNumber, t.mpn, t.trackingId, t.barcode, t.poNumber, t.supplierName, t.supplierLocation, t.recipient, t.referenceNumber]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }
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

  stockRouter.get('/transactions/:id', protectDemo, authorizeDemo(...USER_ROLES), (req, res) => {
    const store = ensureDemoInitialized();
    const txn = store.transactions.find((t) => String(t._id) === String(req.params.id));
    if (!txn) return res.status(404).json({ success: false, message: 'Transaction not found' });
    res.json({ success: true, transaction: { ...txn, processedBy: populateUserStub(store, txn.processedBy) } });
  });

  // =========================================================================
  // 3. DASHBOARD ROUTER (/api/dashboard) — All 5 Roles Scoped
  // =========================================================================
  const dashboardRouter = express.Router();

  dashboardRouter.get('/summary', protectDemo, (req, res) => {
    const store = ensureDemoInitialized();
    const role = req.user.role;
    const userTeam = req.user.team || ROLE_TO_TEAM[role];

    if (WIP_ROLES.includes(role)) {
      const teamBalances = store.teamInventories.filter((b) => b.owningTeam === role && b.active);
      const myInventoryTotal = teamBalances.reduce((s, b) => s + (b.availableQuantity || 0), 0);
      const myInventorySkus = teamBalances.filter((b) => (b.availableQuantity || 0) > 0).length;
      const availableComponents = store.inventoryRecords.filter((r) => r.active && r.availableQuantity > 0).length;

      const teamReqs = store.requests.filter((r) => r.requestingTeam === userTeam);
      const myPendingRequests = teamReqs.filter((r) => r.status === REQUEST_STATUSES.PENDING).length;
      const myAcceptedRequests = teamReqs.filter((r) => r.status === REQUEST_STATUSES.ACCEPTED).length;
      const myPartiallyIssuedRequests = teamReqs.filter((r) => r.status === REQUEST_STATUSES.PARTIALLY_ISSUED).length;
      const myCompletedRequests = teamReqs.filter((r) => r.status === REQUEST_STATUSES.ISSUED).length;

      const myRecentReceipts = store.transactions
        .filter((t) => t.type === TRANSACTION_TYPES.TRANSFER_IN && t.destinationTeam === role)
        .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
        .slice(0, 5);

      const myRecentTransactions = store.transactions
        .filter(
          (t) =>
            ([TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN].includes(t.type) && t.destinationTeam === role) ||
            ([TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN].includes(t.type) && t.sourceTeam === role)
        )
        .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
        .slice(0, 8)
        .map((t) => ({
          ...t,
          displayType: [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN].includes(t.type) ? 'INWARD' : 'OUTWARD',
        }));

      const myRecentRequests = [...teamReqs]
        .sort((a, b) => new Date(b.requestedAt) - new Date(a.requestedAt))
        .slice(0, 6);

      return res.json({
        success: true,
        role,
        team: userTeam,
        kpis: {
          myInventoryTotal,
          myInventorySkus,
          availableComponents,
          myPendingRequests,
          myAcceptedRequests,
          myPartiallyIssuedRequests,
          myCompletedRequests,
        },
        myRecentReceipts,
        myRecentTransactions,
        myRecentRequests,
      });
    }

    // ADMIN & FLA
    const activeParts = store.inventoryRecords.filter((r) => r.active);
    const uniquePartNumbers = new Set(activeParts.map((r) => r.partNumber));
    const uniqueBoxes = new Set(activeParts.filter((r) => r.availableQuantity > 0).map((r) => r.storageBox).filter(Boolean));
    const lowStockItems = activeParts.filter((r) => r.availableQuantity > 0 && r.availableQuantity <= r.minStockThreshold);
    const zeroStockCount = activeParts.filter((r) => r.availableQuantity === 0).length;

    const { totals: teamTotals, consolidatedTotalUnits } = getDemoTeamTotals(store);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const todayTxns = store.transactions.filter((t) => new Date(t.transactionDate) >= startOfToday);
    const todaysInwardTxns = todayTxns.filter((t) => t.type === TRANSACTION_TYPES.INWARD);
    const todaysOutwardTxns = todayTxns.filter((t) => t.type === TRANSACTION_TYPES.OUTWARD);

    // Aggregate FLA Central physical stock by program (never mixing WIP balances or transfer transactions)
    const flaBalMap = new Map(
      store.teamInventories
        .filter((b) => b.owningTeam === 'FLA' && b.active)
        .map((b) => [String(b.inventoryRecord), b.availableQuantity || 0])
    );
    const knownPrograms = [
      DEFAULT_PROGRAM,
      ...mergeKnownPrograms(
        PREDEFINED_PROGRAMS,
        store.settings?.allowedPrograms || [],
        activeParts.map((r) => r.program || DEFAULT_PROGRAM)
      ),
    ];
    const byProgMap = {};
    for (const prog of knownPrograms) {
      byProgMap[prog] = { _id: prog, partCount: 0, totalQuantity: 0 };
    }
    for (const r of activeParts) {
      const prog = r.program || DEFAULT_PROGRAM;
      if (!byProgMap[prog]) byProgMap[prog] = { _id: prog, partCount: 0, totalQuantity: 0 };
      const flaQty = flaBalMap.has(String(r._id)) ? flaBalMap.get(String(r._id)) : (r.availableQuantity || 0);
      byProgMap[prog].partCount += 1;
      byProgMap[prog].totalQuantity += flaQty;
    }
    const stockByProgram = Object.values(byProgMap).sort((a, b) => {
      if (b.totalQuantity !== a.totalQuantity) return b.totalQuantity - a.totalQuantity;
      return String(a._id).localeCompare(String(b._id));
    });

    const chartMap = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      chartMap[key] = { date: key, inward: 0, outward: 0 };
    }
    for (const t of store.transactions) {
      const key = new Date(t.transactionDate).toISOString().slice(0, 10);
      if (!chartMap[key]) continue;
      if (t.type === TRANSACTION_TYPES.INWARD) chartMap[key].inward += t.quantity || 0;
      if (t.type === TRANSACTION_TYPES.OUTWARD) chartMap[key].outward += t.quantity || 0;
    }

    res.json({
      success: true,
      role,
      team: userTeam,
      kpis: {
        inventoryRecords: activeParts.length,
        uniquePartNumbers: uniquePartNumbers.size,
        totalQuantity: teamTotals.FLA.totalUnits,
        totalCompanyStock: consolidatedTotalUnits,
        flaCentralStock: teamTotals.FLA.totalUnits,
        protoStock: teamTotals.WIP_PROTO.totalUnits,
        vipraStock: teamTotals.WIP_VIPRA.totalUnits,
        warrantyStock: teamTotals.WIP_WARRANTY.totalUnits,
        storageBoxes: uniqueBoxes.size,
        lowStockCount: lowStockItems.length,
        zeroStockCount,
        pendingRequests: store.requests.filter((r) => r.status === REQUEST_STATUSES.PENDING).length,
        acceptedRequests: store.requests.filter((r) => r.status === REQUEST_STATUSES.ACCEPTED).length,
        awaitingIssueRequests: store.requests.filter((r) =>
          [REQUEST_STATUSES.ACCEPTED, REQUEST_STATUSES.PARTIALLY_ISSUED].includes(r.status)
        ).length,
        issuedRequests: store.requests.filter((r) => r.status === REQUEST_STATUSES.ISSUED).length,
        todaysInward: todaysInwardTxns.reduce((s, t) => s + (t.quantity || 0), 0),
        todaysInwardCount: todaysInwardTxns.length,
        todaysOutward: todaysOutwardTxns.reduce((s, t) => s + (t.quantity || 0), 0),
        todaysOutwardCount: todaysOutwardTxns.length,
      },
      teamTotals,
      stockByProgram,
      movementChartData: Object.values(chartMap),
      recentInward: store.transactions
        .filter((t) => t.type === TRANSACTION_TYPES.INWARD)
        .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
        .slice(0, 5),
      recentOutward: store.transactions
        .filter((t) => t.type === TRANSACTION_TYPES.OUTWARD)
        .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
        .slice(0, 5),
      recentTransfers: store.transactions
        .filter((t) => t.type === TRANSACTION_TYPES.TRANSFER_IN)
        .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
        .slice(0, 6),
      lowStockItems: lowStockItems.slice(0, 5),
      recentRequests: [...store.requests]
        .sort((a, b) => new Date(b.requestedAt) - new Date(a.requestedAt))
        .slice(0, 6),
    });
  });

  dashboardRouter.get('/recent-transactions', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const transactions = [...store.transactions]
      .sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate))
      .slice(0, 10)
      .map((t) => ({ ...t, processedBy: populateUserStub(store, t.processedBy) }));
    res.json({ success: true, transactions });
  });

  // =========================================================================
  // 4. AVAILABILITY CHECKER ROUTER (/api/availability) — All 5 Roles
  // =========================================================================
  const availabilityRouter = express.Router();

  availabilityRouter.get('/', protectDemo, (req, res) => {
    const store = ensureDemoInitialized();
    const {
      q = '',
      program = 'ALL',
      availability = 'ALL',
      sortBy = 'partNumber',
      sortOrder = 'asc',
      page = 1,
      limit = 10,
    } = req.query;

    const activeAll = store.inventoryRecords.filter((r) => r.active);
    let list = activeAll;
    if (program && program !== 'ALL') {
      list = list.filter((r) => r.program === program);
    }

    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      const matchedParts = new Set(
        list
          .filter((r) =>
            [r.partNumber, r.mpn, r.trackingId, r.barcode]
              .filter(Boolean)
              .some((f) => String(f).toLowerCase().includes(needle))
          )
          .map((r) => String(r.partNumber || '').trim().toUpperCase())
          .filter(Boolean)
      );
      list = list.filter((r) =>
        matchedParts.has(String(r.partNumber || '').trim().toUpperCase())
      );
    }

    const groupedMap = new Map();
    for (const rec of list) {
      const normPart = String(rec.partNumber || '').trim().toUpperCase();
      if (!normPart) continue;
      if (!groupedMap.has(normPart)) groupedMap.set(normPart, []);
      groupedMap.get(normPart).push(rec);
    }

    const isWip = WIP_ROLES.includes(req.user.role);
    let aggregated = Array.from(groupedMap.entries()).map(([normPart, recs]) => {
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

      const lotIdSet = new Set(recs.map((r) => String(r._id)));
      const bMap = { WIP_PROTO: 0, WIP_VIPRA: 0, WIP_WARRANTY: 0 };
      store.teamInventories
        .filter((b) => lotIdSet.has(String(b.inventoryRecord)) && b.active)
        .forEach((b) => {
          if (bMap[b.owningTeam] !== undefined) {
            bMap[b.owningTeam] += Number(b.availableQuantity) || 0;
          }
        });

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
        return { ...base, myTeamStock: bMap[req.user.role] || 0 };
      }
      return {
        ...base,
        wipProtoStock: bMap.WIP_PROTO || 0,
        wipVipraStock: bMap.WIP_VIPRA || 0,
        wipWarrantyStock: bMap.WIP_WARRANTY || 0,
        totalConsolidatedStock:
          totalFlaAvailable +
          (bMap.WIP_PROTO || 0) +
          (bMap.WIP_VIPRA || 0) +
          (bMap.WIP_WARRANTY || 0),
      };
    });

    const availNorm = String(availability || 'ALL').trim().toUpperCase().replace(/\s+/g, '_');
    if (availNorm === 'AVAILABLE') {
      aggregated = aggregated.filter((r) => r.availableQuantity > r.minStockThreshold);
    } else if (availNorm === 'IN_STOCK') {
      aggregated = aggregated.filter((r) => r.availableQuantity > 0);
    } else if (availNorm === 'LOW_STOCK') {
      aggregated = aggregated.filter((r) => r.availableQuantity > 0 && r.availableQuantity <= r.minStockThreshold);
    } else if (availNorm === 'OUT_OF_STOCK') {
      aggregated = aggregated.filter((r) => r.availableQuantity === 0);
    }

    const allowedSortFields = ['partNumber', 'mpn', 'trackingId', 'program', 'availableQuantity'];
    const safeSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'partNumber';
    const dir = sortOrder === 'desc' ? -1 : 1;
    aggregated.sort((a, b) => {
      if (safeSortBy === 'availableQuantity') {
        return ((a.availableQuantity || 0) - (b.availableQuantity || 0)) * dir;
      }
      return String(a[safeSortBy] || '').localeCompare(String(b[safeSortBy] || '')) * dir;
    });

    const { slice: items, pagination } = paginateArray(aggregated, page, limit);

    const mergedPrograms = mergeKnownPrograms(
      PREDEFINED_PROGRAMS,
      store.settings?.allowedPrograms || [],
      activeAll.map((r) => r.program)
    );
    res.json({
      success: true,
      items,
      pagination,
      filters: {
        availablePrograms: mergedPrograms,
      },
    });
  });

  // =========================================================================
  // 5. REPORTS ROUTER (/api/reports) — ADMIN & FLA
  // =========================================================================
  const reportsRouter = express.Router();

  const filterOutward = (store, params) => {
    const { q, program, recipient, startDate, endDate } = params;
    let list = store.transactions.filter((t) => t.type === TRANSACTION_TYPES.OUTWARD);
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((t) =>
        [t.transactionId, t.partNumber, t.mpn, t.trackingId, t.referenceNumber, t.recipient, t.supplierName, t.supplierLocation, t.storageBox]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }
    if (program && program !== 'ALL') list = list.filter((t) => t.program === program);
    if (recipient && recipient !== 'ALL') {
      list = list.filter((t) => String(t.recipient || '').toLowerCase().includes(recipient.trim().toLowerCase()));
    }
    if (startDate) {
      const start = new Date(startDate);
      list = list.filter((t) => new Date(t.transactionDate) >= start);
    }
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      list = list.filter((t) => new Date(t.transactionDate) <= end);
    }
    return list;
  };

  reportsRouter.get('/outward', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const { sortOrder = 'desc', page = 1, limit = 15 } = req.query;
    const filtered = filterOutward(store, req.query).sort((a, b) =>
      sortOrder === 'asc'
        ? new Date(a.transactionDate) - new Date(b.transactionDate)
        : new Date(b.transactionDate) - new Date(a.transactionDate)
    );
    const { slice, pagination } = paginateArray(filtered, page, limit);
    const distinctRecipients = Array.from(
      new Set(
        store.transactions
          .filter((t) => t.type === TRANSACTION_TYPES.OUTWARD)
          .map((t) => t.recipient)
          .filter(Boolean)
      )
    ).sort();

    res.json({
      success: true,
      transactions: slice.map((t) => ({ ...t, processedBy: populateUserStub(store, t.processedBy) })),
      summary: {
        totalTransactions: filtered.length,
        totalQuantityIssued: filtered.reduce((s, t) => s + (t.quantity || 0), 0),
        distinctPartsCount: new Set(filtered.map((t) => t.partNumber)).size,
      },
      pagination,
      filters: {
        availablePrograms: PREDEFINED_PROGRAMS,
        availableRecipients: distinctRecipients,
      },
    });
  });

  reportsRouter.get('/outward/export', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const rows = filterOutward(store, req.query).sort(
      (a, b) => new Date(b.transactionDate) - new Date(a.transactionDate)
    );
    const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = [
      'Transaction ID',
      'Outward Date & Time',
      'Part Number',
      'MPN',
      'Tracking ID',
      'Program',
      'Outward Quantity',
      'Storage Box Location',
      'Recipient / Destination',
      'Supplier Name',
      'Supplier Location',
      'Reference Number',
      'Processed By',
      'Remarks',
    ];
    const lines = [headers.map(escapeCsv).join(',')];
    for (const t of rows) {
      lines.push(
        [
          t.transactionId,
          new Date(t.transactionDate).toISOString(),
          t.partNumber,
          t.mpn,
          t.trackingId,
          t.program,
          t.quantity,
          t.storageBox,
          t.recipient,
          t.supplierName || '',
          t.supplierLocation || '',
          t.referenceNumber,
          t.processedByName || '',
          t.remarks || '',
        ]
          .map(escapeCsv)
          .join(',')
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Visteon_Outward_Report.csv"');
    res.status(200).send(lines.join('\r\n'));
  });

  reportsRouter.get('/transfers', protectDemo, authorizeDemo('ADMIN', 'FLA'), (req, res) => {
    const store = ensureDemoInitialized();
    const { category = 'ALL', team = 'ALL', q = '', startDate, endDate, page = 1, limit = 20 } = req.query;

    let list = [...store.transactions];
    if (category === 'FLA_INWARD') {
      list = list.filter((t) => t.type === TRANSACTION_TYPES.INWARD && (!t.sourceTeam || t.sourceTeam === 'EXTERNAL'));
    } else if (category === 'FLA_ISSUES') {
      list = list.filter((t) => t.type === TRANSACTION_TYPES.OUTWARD);
    } else if (category === 'TEAM_RECEIPTS') {
      list = list.filter((t) => t.type === TRANSACTION_TYPES.TRANSFER_IN);
    } else if (category === 'TEAM_RETURNS') {
      list = list.filter((t) => t.type === TRANSACTION_TYPES.TEAM_RETURN);
    }

    if (team && team !== 'ALL' && INVENTORY_TEAMS.includes(team)) {
      list = list.filter((t) => t.sourceTeam === team || t.destinationTeam === team);
    }
    if (q && q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((t) =>
        [t.transferId, t.transactionId, t.requestId, t.partNumber, t.mpn, t.trackingId, t.recipient]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(needle))
      );
    }
    if (startDate) {
      const s = new Date(startDate);
      list = list.filter((t) => new Date(t.transactionDate) >= s);
    }
    if (endDate) {
      const e = new Date(endDate);
      e.setHours(23, 59, 59, 999);
      list = list.filter((t) => new Date(t.transactionDate) <= e);
    }

    list.sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate));
    const { slice, pagination } = paginateArray(list, page, limit);

    const categorySummary = {
      flaInwardReceipts: { units: 0, count: 0 },
      flaDirectOutward: { units: 0, count: 0 },
      flaTransfersToTeams: { units: 0, count: 0 },
      teamReceipts: { units: 0, count: 0 },
      teamReturnsToFla: { units: 0, count: 0 },
    };

    for (const t of store.transactions) {
      if (t.type === TRANSACTION_TYPES.INWARD && (!t.sourceTeam || t.sourceTeam === 'EXTERNAL')) {
        categorySummary.flaInwardReceipts.units += t.quantity || 0;
        categorySummary.flaInwardReceipts.count += 1;
      } else if (t.type === TRANSACTION_TYPES.OUTWARD && !t.destinationTeam) {
        categorySummary.flaDirectOutward.units += t.quantity || 0;
        categorySummary.flaDirectOutward.count += 1;
      } else if (t.type === TRANSACTION_TYPES.OUTWARD && t.destinationTeam) {
        categorySummary.flaTransfersToTeams.units += t.quantity || 0;
        categorySummary.flaTransfersToTeams.count += 1;
      } else if (t.type === TRANSACTION_TYPES.TRANSFER_IN) {
        categorySummary.teamReceipts.units += t.quantity || 0;
        categorySummary.teamReceipts.count += 1;
      } else if (t.type === TRANSACTION_TYPES.TEAM_RETURN) {
        categorySummary.teamReturnsToFla.units += t.quantity || 0;
        categorySummary.teamReturnsToFla.count += 1;
      }
    }

    res.json({
      success: true,
      transactions: slice.map((t) => ({ ...t, processedBy: populateUserStub(store, t.processedBy) })),
      categorySummary,
      consolidatedStock: getDemoTeamTotals(store),
      pagination,
    });
  });

  return {
    inventoryRouter,
    stockRouter,
    dashboardRouter,
    availabilityRouter,
    reportsRouter,
  };
};

module.exports = { createDemoInventoryRouters };
