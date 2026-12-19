const path = require('path');
const stream = require('stream');
const ExcelJS = require('exceljs');
const InventoryRecord = require('../models/InventoryRecord');
const { submitValidatedRequest } = require('./requestController');

const ALLOWED_EXTENSIONS = ['.xlsx', '.csv'];
const MAX_UPLOAD_ROWS = 2000;

const normalizeHeader = (h) => {
  if (!h) return '';
  return String(h).trim().toLowerCase().replace(/[\s._\/-]+/g, '');
};

const extractCellText = (cellValue) => {
  if (cellValue === null || cellValue === undefined) return '';
  if (typeof cellValue === 'object') {
    if (cellValue.text !== undefined) return String(cellValue.text).trim();
    if (cellValue.result !== undefined) return String(cellValue.result).trim();
    if (Array.isArray(cellValue.richText)) {
      return cellValue.richText.map((rt) => rt.text || '').join('').trim();
    }
  }
  return String(cellValue).trim();
};

const parseRequestSpreadsheet = async (buffer, originalFilename) => {
  const ext = path.extname(originalFilename || '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    const err = new Error(
      `Unsupported file format '${ext || 'unknown'}'. Please upload a valid .xlsx or .csv file.`
    );
    err.statusCode = 400;
    throw err;
  }

  if (!buffer || buffer.length === 0) {
    const err = new Error('Uploaded file is empty.');
    err.statusCode = 400;
    throw err;
  }

  const workbook = new ExcelJS.Workbook();
  try {
    if (ext === '.csv') {
      const bufferStream = new stream.PassThrough();
      bufferStream.end(buffer);
      await workbook.csv.read(bufferStream);
    } else {
      await workbook.xlsx.load(buffer);
    }
  } catch (parseErr) {
    const err = new Error(`Failed to parse ${ext} file: ${parseErr.message}`);
    err.statusCode = 400;
    throw err;
  }

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    const err = new Error('Uploaded workbook contains no readable worksheet.');
    err.statusCode = 400;
    throw err;
  }

  let headerRowIndex = -1;
  let headerMap = {};
  const dataRows = [];
  let blankRowsSkipped = 0;

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (headerRowIndex === -1) {
      const tempMap = {};
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const norm = normalizeHeader(extractCellText(cell.value));
        if (norm) tempMap[norm] = colNumber;
      });

      const hasPartCol = Boolean(
        tempMap['partnumber'] || tempMap['partno'] || tempMap['part']
      );
      const hasQtyCol = Boolean(
        tempMap['requiredquantity'] ||
          tempMap['requiredqty'] ||
          tempMap['requestedquantity'] ||
          tempMap['requestedqty'] ||
          tempMap['quantity'] ||
          tempMap['qty']
      );

      if (hasPartCol || hasQtyCol) {
        headerRowIndex = rowNumber;
        headerMap = tempMap;
      }
      return;
    }

    const rowObj = { _rowNumber: rowNumber };
    let hasAnyValue = false;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const text = extractCellText(cell.value);
      rowObj[colNumber] = text;
      if (text !== '') hasAnyValue = true;
    });

    if (!hasAnyValue) {
      blankRowsSkipped += 1;
      return;
    }

    dataRows.push(rowObj);
  });

  if (headerRowIndex === -1) {
    const err = new Error(
      "Could not detect required header columns. Ensure the file includes 'Part Number' and 'Required Quantity'."
    );
    err.statusCode = 400;
    throw err;
  }

  const hasPartHeader = Boolean(
    headerMap['partnumber'] || headerMap['partno'] || headerMap['part']
  );
  const hasQtyHeader = Boolean(
    headerMap['requiredquantity'] ||
      headerMap['requiredqty'] ||
      headerMap['requestedquantity'] ||
      headerMap['requestedqty'] ||
      headerMap['quantity'] ||
      headerMap['qty']
  );

  if (!hasPartHeader || !hasQtyHeader) {
    const err = new Error(
      "Invalid file headers. Both 'Part Number' and 'Required Quantity' columns are mandatory."
    );
    err.statusCode = 400;
    throw err;
  }

  if (dataRows.length === 0) {
    const err = new Error('Uploaded file contains no component rows to process.');
    err.statusCode = 400;
    throw err;
  }

  if (dataRows.length > MAX_UPLOAD_ROWS) {
    const err = new Error(
      `File exceeds maximum allowed limit of ${MAX_UPLOAD_ROWS} rows (found ${dataRows.length} rows). Split into smaller batches.`
    );
    err.statusCode = 400;
    throw err;
  }

  const getVal = (row, ...aliases) => {
    for (const a of aliases) {
      const colNum = headerMap[normalizeHeader(a)];
      if (colNum && row[colNum] !== undefined) {
        return row[colNum];
      }
    }
    return '';
  };

  const extractedRows = dataRows.map((row, idx) => {
    const sNo = getVal(row, 'sno', 's.no', 'serialno', 'srno') || String(idx + 1);
    const partNumber = getVal(row, 'partnumber', 'partno', 'part').trim().toUpperCase();
    const mpn = getVal(row, 'mpn', 'materialpartnumber', 'materialpartno').trim().toUpperCase();
    const qtyRaw = getVal(
      row,
      'requiredquantity',
      'requiredqty',
      'requestedquantity',
      'requestedqty',
      'quantity',
      'qty'
    ).trim();
    const purpose = getVal(row, 'purposeremarks', 'purpose', 'remarks', 'remark', 'notes').trim();

    return {
      rowNumber: row._rowNumber,
      sNo,
      partNumber,
      mpn,
      qtyRaw,
      purpose,
    };
  });

  return { extractedRows, blankRowsSkipped };
};

/**
 * Evaluates extracted spreadsheet rows ONLY against active FLA Central Inventory.
 * Computes exact remaining stock, minimum stock threshold warnings, insufficient stock,
 * missing components, invalid rows, and duplicate Part Numbers.
 */
const evaluateUploadedRows = async (extractedRows, { combineDuplicates = false } = {}) => {
  const uniquePartNumbers = Array.from(
    new Set(extractedRows.map((r) => r.partNumber).filter(Boolean))
  );

  // ONLY match against FLA Central Inventory (InventoryRecord where active: true)
  const dbRecords =
    uniquePartNumbers.length > 0
      ? await InventoryRecord.find({
          partNumber: { $in: uniquePartNumbers },
          active: true,
        })
          .sort({ availableQuantity: -1, createdAt: 1 })
          .lean()
      : [];

  const recordsByPart = new Map();
  for (const rec of dbRecords) {
    const list = recordsByPart.get(rec.partNumber) || [];
    list.push(rec);
    recordsByPart.set(rec.partNumber, list);
  }

  const matchFlaGroup = (partNumber, mpn) => {
    const candidates = recordsByPart.get(partNumber) || [];
    if (candidates.length === 0) return null;
    const totalAvailable = candidates.reduce((s, c) => s + (Number(c.availableQuantity) || 0), 0);
    const minThreshold = Math.max(
      ...candidates.map((c) => (Number.isFinite(Number(c.minStockThreshold)) ? Number(c.minStockThreshold) : 10))
    );
    const exactMpn = mpn ? candidates.find((c) => c.mpn === mpn) : null;
    const primary = exactMpn || candidates[0];
    return {
      primary,
      totalAvailable,
      minThreshold,
    };
  };

  // Pre-pass: check basic row validity & group valid rows by partNumber for duplicate handling
  const basicEvaluated = extractedRows.map((row) => {
    const errors = [];
    if (!row.partNumber) errors.push('Missing Part Number');

    const parsedQty = Number(row.qtyRaw);
    if (row.qtyRaw === '' || !Number.isFinite(parsedQty)) {
      errors.push('Missing or non-numeric Required Quantity');
    } else if (parsedQty <= 0) {
      errors.push('Required Quantity must be greater than zero');
    } else if (!Number.isInteger(parsedQty)) {
      errors.push('Decimal quantities are not supported; enter a whole number');
    }

    if (errors.length > 0) {
      return {
        ...row,
        requiredQuantity: Number.isFinite(parsedQty) ? parsedQty : 0,
        basicValid: false,
        invalidReason: errors.join('; '),
      };
    }

    return {
      ...row,
      requiredQuantity: parsedQty,
      basicValid: true,
      invalidReason: '',
    };
  });

  // Identify duplicate Part Numbers among syntactically valid rows
  const rowsByPart = new Map();
  for (const r of basicEvaluated) {
    if (!r.basicValid) continue;
    const arr = rowsByPart.get(r.partNumber) || [];
    arr.push(r);
    rowsByPart.set(r.partNumber, arr);
  }

  const duplicatePartNumbers = Array.from(rowsByPart.entries())
    .filter(([, arr]) => arr.length > 1)
    .map(([pn, arr]) => ({
      partNumber: pn,
      rowNumbers: arr.map((x) => x.rowNumber),
      quantities: arr.map((x) => x.requiredQuantity),
      combinedQuantity: arr.reduce((sum, x) => sum + x.requiredQuantity, 0),
    }));

  // Build final row list (either keeping duplicates flagged or combining them explicitly)
  let workingRows = [];
  if (combineDuplicates) {
    const seenMerged = new Set();
    for (const r of basicEvaluated) {
      if (!r.basicValid) {
        workingRows.push(r);
        continue;
      }
      if (seenMerged.has(r.partNumber)) continue;
      const group = rowsByPart.get(r.partNumber);
      if (group.length > 1) {
        seenMerged.add(r.partNumber);
        const combinedQty = group.reduce((s, g) => s + g.requiredQuantity, 0);
        const uniqueMpn = group.find((g) => g.mpn)?.mpn || '';
        const mergedRemarks = Array.from(
          new Set(group.map((g) => g.purpose).filter(Boolean))
        ).join(' | ');
        workingRows.push({
          rowNumber: group[0].rowNumber,
          sNo: group.map((g) => g.sNo).join('+'),
          partNumber: r.partNumber,
          mpn: uniqueMpn,
          qtyRaw: String(combinedQty),
          requiredQuantity: combinedQty,
          purpose: mergedRemarks,
          basicValid: true,
          invalidReason: '',
          mergedFromRows: group.map((g) => g.rowNumber),
        });
      } else {
        workingRows.push(r);
      }
    }
  } else {
    workingRows = basicEvaluated;
  }

  // Evaluate stock & threshold rules for each working row
  const previewRows = workingRows.map((row) => {
    if (!row.basicValid) {
      return {
        rowNumber: row.rowNumber,
        sNo: row.sNo,
        partNumber: row.partNumber || '—',
        mpn: row.mpn || '',
        trackingId: '—',
        program: '—',
        inventoryRecordId: null,
        requiredQuantity: row.requiredQuantity,
        flaAvailable: null,
        minStockThreshold: null,
        remainingAfterRequest: null,
        status: 'INVALID_ROW',
        statusLabel: 'Invalid Row',
        thresholdWarning: false,
        isDuplicate: false,
        canSubmit: false,
        message: row.invalidReason,
        purpose: row.purpose,
      };
    }

    const dupInfo = duplicatePartNumbers.find((d) => d.partNumber === row.partNumber);
    const matchInfo = matchFlaGroup(row.partNumber, row.mpn);
    const matched = matchInfo?.primary || null;
    const combinedAvailable = matchInfo?.totalAvailable ?? 0;
    const combinedThreshold = matchInfo?.minThreshold ?? 10;

    if (!combineDuplicates && dupInfo) {
      return {
        rowNumber: row.rowNumber,
        sNo: row.sNo,
        partNumber: row.partNumber,
        mpn: row.mpn || matched?.mpn || '',
        trackingId: matched?.trackingId || '—',
        program: matched?.program || '—',
        inventoryRecordId: matched ? String(matched._id) : null,
        requiredQuantity: row.requiredQuantity,
        flaAvailable: matched ? combinedAvailable : null,
        minStockThreshold: matched ? combinedThreshold : null,
        remainingAfterRequest: matched ? combinedAvailable - row.requiredQuantity : null,
        status: 'DUPLICATE_ROW',
        statusLabel: 'Duplicate Part Number',
        thresholdWarning: false,
        isDuplicate: true,
        canSubmit: false,
        message: `Duplicate Part Number '${row.partNumber}' found in rows ${dupInfo.rowNumbers.join(', ')} (Total: ${dupInfo.combinedQuantity} units). Fix file or click 'Combine Duplicates'.`,
        purpose: row.purpose,
      };
    }

    if (!matched) {
      return {
        rowNumber: row.rowNumber,
        sNo: row.sNo,
        partNumber: row.partNumber,
        mpn: row.mpn || '',
        trackingId: '—',
        program: '—',
        inventoryRecordId: null,
        requiredQuantity: row.requiredQuantity,
        flaAvailable: 0,
        minStockThreshold: null,
        remainingAfterRequest: null,
        status: 'COMPONENT_NOT_FOUND',
        statusLabel: 'Component Not Found',
        thresholdWarning: false,
        isDuplicate: false,
        canSubmit: false,
        message: `Component '${row.partNumber}' does not exist in active FLA Central Inventory.`,
        purpose: row.purpose,
      };
    }

    const flaAvailable = combinedAvailable;
    const minThresh = combinedThreshold;

    if (flaAvailable <= 0) {
      return {
        rowNumber: row.rowNumber,
        sNo: row.sNo,
        partNumber: matched.partNumber,
        mpn: matched.mpn,
        trackingId: matched.trackingId,
        program: matched.program,
        inventoryRecordId: String(matched._id),
        requiredQuantity: row.requiredQuantity,
        flaAvailable: 0,
        minStockThreshold: minThresh,
        remainingAfterRequest: 0,
        status: 'OUT_OF_STOCK',
        statusLabel: 'Out of Stock',
        thresholdWarning: false,
        isDuplicate: false,
        canSubmit: false,
        mergedFromRows: row.mergedFromRows || null,
        message: `Out of stock: 0 units available in FLA Central Inventory.`,
        purpose: row.purpose,
      };
    }

    if (flaAvailable < row.requiredQuantity) {
      return {
        rowNumber: row.rowNumber,
        sNo: row.sNo,
        partNumber: matched.partNumber,
        mpn: matched.mpn,
        trackingId: matched.trackingId,
        program: matched.program,
        inventoryRecordId: String(matched._id),
        requiredQuantity: row.requiredQuantity,
        flaAvailable,
        minStockThreshold: minThresh,
        remainingAfterRequest: flaAvailable - row.requiredQuantity,
        status: 'INSUFFICIENT_STOCK',
        statusLabel: 'Insufficient Stock',
        thresholdWarning: false,
        isDuplicate: false,
        canSubmit: false,
        mergedFromRows: row.mergedFromRows || null,
        message: `Only ${flaAvailable} units are available. You requested ${row.requiredQuantity} units.`,
        purpose: row.purpose,
      };
    }

    const remainingAfter = flaAvailable - row.requiredQuantity;
    const isWarning = remainingAfter <= minThresh;

    return {
      rowNumber: row.rowNumber,
      sNo: row.sNo,
      partNumber: matched.partNumber,
      mpn: matched.mpn,
      trackingId: matched.trackingId,
      program: matched.program,
      inventoryRecordId: String(matched._id),
      requiredQuantity: row.requiredQuantity,
      flaAvailable,
      minStockThreshold: minThresh,
      remainingAfterRequest: remainingAfter,
      status: isWarning ? 'LOW_STOCK_WARNING' : 'AVAILABLE',
      statusLabel: isWarning ? 'Low Stock Warning' : 'Available',
      thresholdWarning: isWarning,
      isDuplicate: false,
      canSubmit: true,
      mergedFromRows: row.mergedFromRows || null,
      message: isWarning
        ? `Warning: This request will reduce stock below the minimum stock threshold of ${minThresh} units. Remaining stock will be ${remainingAfter} units.`
        : `Stock available. Remaining stock after request: ${remainingAfter} units.`,
      purpose: row.purpose,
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
    totalValidQuantity: previewRows
      .filter((r) => r.canSubmit)
      .reduce((sum, r) => sum + r.requiredQuantity, 0),
    totalFileQuantity: previewRows.reduce((sum, r) => sum + (r.requiredQuantity || 0), 0),
  };

  return {
    rows: previewRows,
    summary,
    hasDuplicates: !combineDuplicates && duplicatePartNumbers.length > 0,
    duplicatePartNumbers,
  };
};

// @desc    Download Sample Bulk Request Template (.xlsx) — Read-only, never modifies DB
// @route   GET /api/requests/upload/sample
// @access  Private (All 5 accounts)
const downloadSampleRequestTemplate = async (req, res, next) => {
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'VISTEON Proto Lab';
    const sheet = workbook.addWorksheet('BULK_REQUEST_TEMPLATE');

    sheet.columns = [
      { header: 'S.No', key: 'sno', width: 10 },
      { header: 'Part Number', key: 'partNumber', width: 24 },
      { header: 'MPN', key: 'mpn', width: 24 },
      { header: 'Required Quantity', key: 'requiredQuantity', width: 20 },
      { header: 'Purpose / Remarks', key: 'purpose', width: 36 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF20252B' },
      };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = {
        bottom: { style: 'medium', color: { argb: 'FFF58220' } },
      };
    });

    // Read-only lookup for realistic active FLA sample parts (never modifies inventory)
    const activeSampleParts = await InventoryRecord.find({
      active: true,
      availableQuantity: { $gte: 5 },
    })
      .sort({ availableQuantity: -1 })
      .limit(3)
      .lean();

    const sampleRows =
      activeSampleParts.length > 0
        ? activeSampleParts.map((rec, idx) => ({
            sno: idx + 1,
            partNumber: rec.partNumber,
            mpn: rec.mpn,
            requiredQuantity: Math.max(1, Math.min(10, Math.floor(rec.availableQuantity / 4) || 1)),
            purpose: ['Prototype harness build', 'Line validation testing', 'Replacement batch'][idx] || 'Team requirement',
          }))
        : [
            { sno: 1, partNumber: 'ABC123', mpn: 'MPN001', requiredQuantity: 20, purpose: 'Prototype testing' },
            { sno: 2, partNumber: 'XYZ456', mpn: 'MPN002', requiredQuantity: 15, purpose: 'Production requirement' },
            { sno: 3, partNumber: 'PQR789', mpn: 'MPN003', requiredQuantity: 10, purpose: 'Replacement' },
          ];

    sampleRows.forEach((row) => {
      const added = sheet.addRow(row);
      added.getCell(2).numFmt = '@';
      added.getCell(3).numFmt = '@';
      added.getCell(1).alignment = { horizontal: 'center' };
      added.getCell(4).alignment = { horizontal: 'right' };
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="VISTEON_Bulk_Request_Template.xlsx"'
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
};

// @desc    Upload & validate Excel/CSV bulk component request file against FLA Central Inventory (Preview only)
// @route   POST /api/requests/upload/preview
// @access  Private (WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const previewBulkRequestUpload = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please attach a valid .xlsx or .csv file.',
      });
    }

    const combineDuplicates =
      req.body?.combineDuplicates === true || req.body?.combineDuplicates === 'true';

    const { extractedRows, blankRowsSkipped } = await parseRequestSpreadsheet(
      req.file.buffer,
      req.file.originalname
    );

    const evaluation = await evaluateUploadedRows(extractedRows, { combineDuplicates });

    res.json({
      success: true,
      uploadedFilename: req.file.originalname,
      combineDuplicates,
      blankRowsSkipped,
      ...evaluation,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    next(err);
  }
};

// @desc    Confirm and submit validated bulk request from Excel/CSV preview (NEVER deducts stock!)
// @route   POST /api/requests/upload/confirm
// @access  Private (WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const confirmBulkRequestUpload = async (req, res, next) => {
  try {
    const { items, requiredDate, purpose, uploadedFilename } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid component items selected for request confirmation.',
      });
    }

    const { newRequest } = await submitValidatedRequest({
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
      message: `Bulk file request ${newRequest.requestId} (${newRequest.itemCount} components, ${newRequest.requestedQuantity} units) submitted to FLA successfully.`,
      request: newRequest,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        availableQuantity: err.availableQuantity,
        itemErrors: err.itemErrors,
        request: err.request,
      });
    }
    next(err);
  }
};

// @desc    Generate downloadable Excel Validation Report for the uploaded preview rows
// @route   POST /api/requests/upload/report
// @access  Private (All 5 accounts)
const downloadValidationReport = async (req, res, next) => {
  try {
    const { rows = [], uploadedFilename = 'bulk_request' } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No validation rows supplied to generate report.',
      });
    }

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('VALIDATION_REPORT');

    sheet.columns = [
      { header: 'Row #', key: 'rowNumber', width: 10 },
      { header: 'Part Number', key: 'partNumber', width: 22 },
      { header: 'MPN', key: 'mpn', width: 20 },
      { header: 'Required Qty', key: 'requiredQuantity', width: 15 },
      { header: 'FLA Available', key: 'flaAvailable', width: 15 },
      { header: 'Min Threshold', key: 'minStockThreshold', width: 15 },
      { header: 'Remaining After Request', key: 'remainingAfterRequest', width: 22 },
      { header: 'Validation Status', key: 'statusLabel', width: 22 },
      { header: 'Details / Warning', key: 'message', width: 55 },
      { header: 'Purpose / Remarks', key: 'purpose', width: 28 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.height = 24;
    headerRow.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF20252B' },
      };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });

    rows.forEach((r) => {
      sheet.addRow({
        rowNumber: r.rowNumber ?? '',
        partNumber: r.partNumber ?? '',
        mpn: r.mpn ?? '',
        requiredQuantity: r.requiredQuantity ?? 0,
        flaAvailable: r.flaAvailable !== null && r.flaAvailable !== undefined ? r.flaAvailable : 'N/A',
        minStockThreshold:
          r.minStockThreshold !== null && r.minStockThreshold !== undefined ? r.minStockThreshold : 'N/A',
        remainingAfterRequest:
          r.remainingAfterRequest !== null && r.remainingAfterRequest !== undefined
            ? r.remainingAfterRequest
            : 'N/A',
        statusLabel: r.statusLabel || r.status,
        message: r.message || '',
        purpose: r.purpose || '',
      });
    });

    const baseName = path.basename(uploadedFilename, path.extname(uploadedFilename)) || 'bulk_request';
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${baseName}_validation_report.xlsx"`
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
};

module.exports = {
  downloadSampleRequestTemplate,
  previewBulkRequestUpload,
  confirmBulkRequestUpload,
  downloadValidationReport,
};
