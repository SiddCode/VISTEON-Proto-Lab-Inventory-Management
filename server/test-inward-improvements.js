const ExcelJS = require('exceljs');

const BASE_URL = 'http://127.0.0.1:5000/api';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
  console.log(`   ✅ PASS: ${message}`);
}

async function runTests() {
  console.log('==================================================================');
  console.log('VISTEON INWARD IMPROVEMENTS — FULL VERIFICATION TEST SUITE');
  console.log('==================================================================\n');

  // 0. Authenticate as Admin against local server
  console.log('👉 [0] Authenticating against local Express server...');
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@visteon.com', password: 'admin123' }),
  });
  const loginData = await loginRes.json();
  assert(loginRes.ok && loginData.success && loginData.token, 'Admin authenticated successfully');
  const token = loginData.token;
  const authHeaders = { Authorization: `Bearer ${token}` };

  // Snapshot existing inventory count & a seeded record before tests
  const beforeInvRes = await fetch(`${BASE_URL}/inventory?limit=100`, { headers: authHeaders });
  const beforeInvData = await beforeInvRes.json();
  const initialTotalItems = beforeInvData.pagination.totalItems;
  const sampleExistingRecord = beforeInvData.items[0];
  console.log(`   ℹ️ Existing records before test: ${initialTotalItems}\n`);

  // 1. Test Download Sample File (.xlsx)
  console.log('👉 [1] Testing Download Sample Bulk Upload File (GET /api/inventory/import/sample)...');
  const sampleRes = await fetch(`${BASE_URL}/inventory/import/sample`, { headers: authHeaders });
  assert(sampleRes.ok, `Sample endpoint returned HTTP ${sampleRes.status}`);
  const contentType = sampleRes.headers.get('content-type') || '';
  assert(
    contentType.includes('spreadsheetml.sheet'),
    'Sample response has valid Excel .xlsx Content-Type'
  );

  const sampleArrayBuffer = await sampleRes.arrayBuffer();
  const sampleBuffer = Buffer.from(sampleArrayBuffer);
  const sampleWb = new ExcelJS.Workbook();
  await sampleWb.xlsx.load(sampleBuffer);

  const sampleSheet = sampleWb.worksheets[0];
  assert(Boolean(sampleSheet), 'Downloaded workbook contains readable worksheet');
  assert(sampleSheet.rowCount >= 4, `Sample worksheet contains ${sampleSheet.rowCount - 1} sample rows (3-5 expected)`);

  const expectedHeaders = [
    'Part Number',
    'MPN',
    'Tracking ID',
    'Program',
    'Tracking Mode',
    'Quantity',
    'Minimum Stock Threshold',
    'Rack',
    'Bin',
    'Remarks',
  ];
  const headerRow = sampleSheet.getRow(1);
  const actualHeaders = expectedHeaders.map((_, idx) =>
    headerRow.getCell(idx + 1).value?.toString().trim()
  );
  assert(
    JSON.stringify(actualHeaders) === JSON.stringify(expectedHeaders),
    `Sample Excel headers match exact format: ${actualHeaders.join(', ')}`
  );

  // Ensure sample download did NOT insert anything into MongoDB
  const afterSampleInvRes = await fetch(`${BASE_URL}/inventory?limit=1`, { headers: authHeaders });
  const afterSampleInvData = await afterSampleInvRes.json();
  assert(
    afterSampleInvData.pagination.totalItems === initialTotalItems,
    'Downloading sample file did NOT insert sample records into MongoDB'
  );
  console.log('');

  // 2. Test Sample File works with existing Import Preview workflow
  console.log('👉 [2] Testing Sample File with Bulk Import Preview (POST /api/inventory/import/preview)...');
  const sampleFormData = new FormData();
  sampleFormData.append(
    'file',
    new Blob([sampleBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    'Visteon_Bulk_Import_Sample.xlsx'
  );
  const samplePreviewRes = await fetch(`${BASE_URL}/inventory/import/preview`, {
    method: 'POST',
    headers: authHeaders,
    body: sampleFormData,
  });
  const samplePreviewData = await samplePreviewRes.json();
  assert(samplePreviewRes.ok && samplePreviewData.success, 'Import preview parsed downloaded sample file');
  assert(
    samplePreviewData.summary.invalidRows === 0,
    `Sample file has 0 invalid rows (total=${samplePreviewData.summary.totalRows}, valid=${samplePreviewData.summary.validRows})`
  );
  assert(
    samplePreviewData.allRows.every((r) => ['RACK A', 'RACK B', 'RACK C', 'RACK D'].includes(r.rack)),
    'All sample rows have valid Rack A-D values'
  );
  console.log('');

  // 3. Test Valid Bulk Import Execution & Auto-Barcode Generation without duplicates
  console.log('👉 [3] Testing Valid Bulk Records Import & Unique Auto-Barcode Generation...');
  const suffix = Date.now().toString().slice(-6);
  const validWb = new ExcelJS.Workbook();
  const validWs = validWb.addWorksheet('Import');
  validWs.columns = expectedHeaders.map((h) => ({ header: h, key: h }));
  const racksToTest = ['Rack A', 'Rack B', 'Rack C', 'Rack D'];
  racksToTest.forEach((rk, i) => {
    validWs.addRow({
      'Part Number': `BULK-PART-${suffix}-${i + 1}`,
      MPN: `MPN-BLK-${suffix}-${i + 1}`,
      'Tracking ID': `TRK-BLK-${suffix}-${i + 1}`,
      Program: 'Mahindra',
      'Tracking Mode': i === 2 ? 'SERIALIZED' : 'QUANTITY',
      Quantity: i === 2 ? 1 : 25 + i * 5,
      'Minimum Stock Threshold': 5,
      Rack: rk,
      Bin: `BIN-0${i + 1}`,
      Remarks: `Bulk valid test row ${i + 1}`,
    });
  });

  const validBuf = await validWb.xlsx.writeBuffer();
  const validFd = new FormData();
  validFd.append(
    'file',
    new Blob([validBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    'valid_bulk.xlsx'
  );
  const validPrevRes = await fetch(`${BASE_URL}/inventory/import/preview`, {
    method: 'POST',
    headers: authHeaders,
    body: validFd,
  });
  const validPrevData = await validPrevRes.json();
  assert(validPrevData.summary.validRows === 4 && validPrevData.summary.invalidRows === 0, '4 valid bulk rows recognized');

  const validConfirmRes = await fetch(`${BASE_URL}/inventory/import/confirm`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: validPrevData.allRows, mode: 'SKIP_DUPLICATES' }),
  });
  const validConfirmData = await validConfirmRes.json();
  assert(
    validConfirmData.success && validConfirmData.summary.imported === 4 && validConfirmData.summary.failed === 0,
    'All 4 valid bulk records imported into MongoDB'
  );

  // Verify each imported row got a distinct VIS-BC- barcode and correct Rack/Bin
  const generatedBulkBarcodes = new Set();
  for (let i = 0; i < 4; i++) {
    const trk = `TRK-BLK-${suffix}-${i + 1}`;
    const qRes = await fetch(`${BASE_URL}/inventory?q=${trk}`, { headers: authHeaders });
    const qData = await qRes.json();
    const rec = qData.items?.find((it) => it.trackingId === trk);
    assert(Boolean(rec), `Found imported record ${trk}`);
    assert(rec.barcode && rec.barcode.startsWith('VIS-BC-'), `Auto-generated Code 128 barcode for ${trk}: ${rec.barcode}`);
    assert(!generatedBulkBarcodes.has(rec.barcode), `Barcode ${rec.barcode} is strictly unique in batch`);
    generatedBulkBarcodes.add(rec.barcode);
    assert(
      rec.rack === racksToTest[i].toUpperCase() && rec.storageBox === `${racksToTest[i].toUpperCase()} / BIN-0${i + 1}`,
      `Rack '${rec.rack}' and storageBox '${rec.storageBox}' saved correctly`
    );
  }
  console.log('');

  // 4. Test Invalid Rack Names Are Rejected (both Create Part API and Bulk Import)
  console.log('👉 [4] Testing Invalid Rack Rejection (Create Part & Bulk Import)...');
  const invalidRackCreateRes = await fetch(`${BASE_URL}/inventory`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      partNumber: `BAD-RACK-${suffix}`,
      mpn: 'MPN-BAD-1',
      trackingId: `TRK-BADRACK-${suffix}`,
      program: 'Tata',
      quantity: 10,
      minStockThreshold: 5,
      rack: 'RACK-99',
      bin: 'BIN-01',
    }),
  });
  const invalidRackCreateData = await invalidRackCreateRes.json();
  assert(invalidRackCreateRes.status === 400 && !invalidRackCreateData.success, `Invalid rack rejected on Create Part: ${invalidRackCreateData.message}`);

  // Bulk import with invalid rack & duplicate barcode
  const badWb = new ExcelJS.Workbook();
  const badWs = badWb.addWorksheet('Invalid');
  badWs.columns = [...expectedHeaders.map((h) => ({ header: h, key: h })), { header: 'Barcode', key: 'Barcode' }];
  badWs.addRow({
    'Part Number': `BAD-IMP-${suffix}`,
    MPN: 'MPN-BAD-2',
    'Tracking ID': `TRK-BADIMP-${suffix}`,
    Program: 'Tata',
    'Tracking Mode': 'QUANTITY',
    Quantity: 10,
    'Minimum Stock Threshold': 2,
    Rack: 'Rack Z',
    Bin: 'BIN-02',
    Remarks: 'Invalid rack test',
  });
  // Row attempting duplicate barcode against existing DB barcode
  const existingBarcodeToCollide = Array.from(generatedBulkBarcodes)[0];
  badWs.addRow({
    'Part Number': `DUP-BC-${suffix}`,
    MPN: 'MPN-DUP-BC',
    'Tracking ID': `TRK-DUPBC-${suffix}`,
    Program: 'Honda',
    'Tracking Mode': 'QUANTITY',
    Quantity: 5,
    'Minimum Stock Threshold': 2,
    Rack: 'Rack A',
    Bin: 'BIN-03',
    Remarks: 'Duplicate barcode conflict test',
    Barcode: existingBarcodeToCollide,
  });

  const badBuf = await badWb.xlsx.writeBuffer();
  const badFd = new FormData();
  badFd.append(
    'file',
    new Blob([badBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    'bad_bulk.xlsx'
  );
  const badPrevRes = await fetch(`${BASE_URL}/inventory/import/preview`, {
    method: 'POST',
    headers: authHeaders,
    body: badFd,
  });
  const badPrevData = await badPrevRes.json();
  assert(
    badPrevData.summary.invalidRows === 2 && badPrevData.summary.validRows === 0,
    'Import preview rejected both invalid Rack Z and duplicate DB barcode'
  );

  // Also test direct confirm endpoint rejects invalid rack & duplicate barcode
  const badConfirmRes = await fetch(`${BASE_URL}/inventory/import/confirm`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rows: [
        {
          rowNumber: 2,
          partNumber: `DIRECT-BAD-${suffix}`,
          mpn: 'MPN-1',
          trackingId: `TRK-DIRECTBAD-${suffix}`,
          program: 'Tata',
          quantity: 5,
          minStockThreshold: 2,
          rack: 'Custom Rack',
          bin: 'BIN-01',
        },
        {
          rowNumber: 3,
          partNumber: `DIRECT-DUPBC-${suffix}`,
          mpn: 'MPN-2',
          trackingId: `TRK-DIRECTDUP-${suffix}`,
          program: 'Tata',
          quantity: 5,
          minStockThreshold: 2,
          rack: 'Rack A',
          bin: 'BIN-01',
          barcode: existingBarcodeToCollide,
        },
      ],
    }),
  });
  const badConfirmData = await badConfirmRes.json();
  assert(
    badConfirmData.summary.imported === 0 && badConfirmData.summary.failed === 2,
    'Import confirm rejected direct invalid rack and duplicate barcode payloads'
  );
  console.log('');

  // 5 & 6 & 7. Test Create Part with Rack A-D, Auto Barcode, and Manual Barcode Override Prevention
  console.log('👉 [5-7] Testing Rack A-D Save, Auto Barcode Generation & Manual Override Prevention...');
  let manualCreatedItem = null;
  for (const [idx, rackOpt] of ['Rack A', 'Rack B', 'Rack C', 'Rack D'].entries()) {
    const cRes = await fetch(`${BASE_URL}/inventory`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partNumber: `PART-RK-${suffix}-${idx}`,
        mpn: `MPN-RK-${suffix}-${idx}`,
        trackingId: `TRK-RK-${suffix}-${idx}`,
        barcode: 'FORGED-MANUAL-BARCODE-999', // Must be ignored by backend!
        program: 'Renault Nissan',
        quantity: 20,
        minStockThreshold: 5,
        rack: rackOpt,
        bin: `BIN-1${idx}`,
        remarks: `Created with ${rackOpt}`,
      }),
    });
    const cData = await cRes.json();
    assert(cRes.status === 201 && cData.success, `Created part in ${rackOpt}`);
    assert(
      cData.item.barcode !== 'FORGED-MANUAL-BARCODE-999' && cData.item.barcode.startsWith('VIS-BC-'),
      `Manual barcode input ignored; backend auto-generated unique barcode: ${cData.item.barcode}`
    );
    assert(
      cData.item.rack === rackOpt.toUpperCase() && cData.item.storageBox === `${rackOpt.toUpperCase()} / BIN-1${idx}`,
      `Rack '${cData.item.rack}' and storageBox '${cData.item.storageBox}' saved accurately`
    );
    if (idx === 0) manualCreatedItem = cData.item;
  }

  // Verify PATCH /api/inventory/:id cannot modify barcode
  const originalBarcode = manualCreatedItem.barcode;
  const patchRes = await fetch(`${BASE_URL}/inventory/${manualCreatedItem._id}`, {
    method: 'PATCH',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      barcode: 'TAMPERED-BARCODE-000',
      rack: 'Rack B',
      bin: 'BIN-99',
      remarks: 'Updated metadata keeping barcode intact',
    }),
  });
  const patchData = await patchRes.json();
  assert(patchRes.ok && patchData.success, 'Metadata update succeeded');
  assert(
    patchData.item.barcode === originalBarcode,
    `Existing barcode preserved during PATCH update (${originalBarcode})`
  );
  console.log('');

  // 8 & 9. Existing Barcodes Remain Unchanged During Stock Updates & Bulk Imports
  console.log('👉 [8-9] Testing Existing Barcode Preservation on Stock Inward & Bulk Import Update...');
  const inwardRes = await fetch(`${BASE_URL}/stock/inward`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      inventoryRecordId: manualCreatedItem._id,
      quantity: 10,
      rack: 'Rack C',
      bin: 'BIN-55',
      remarks: 'Stock replenishment test',
    }),
  });
  const inwardData = await inwardRes.json();
  assert(
    inwardRes.ok && inwardData.item.barcode === originalBarcode && inwardData.item.availableQuantity === 30,
    `Stock inward incremented qty to 30 while preserving original barcode ${originalBarcode}`
  );

  // Import UPDATE_METADATA & IMPORT_AS_INWARD_RECEIPT on existing record with attempted barcode overwrite
  const updConfirmRes = await fetch(`${BASE_URL}/inventory/import/confirm`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'UPDATE_METADATA',
      rows: [
        {
          rowNumber: 2,
          partNumber: manualCreatedItem.partNumber,
          mpn: manualCreatedItem.mpn,
          trackingId: manualCreatedItem.trackingId,
          program: manualCreatedItem.program,
          quantity: 999,
          minStockThreshold: 12,
          rack: 'Rack D',
          bin: 'BIN-88',
          barcode: 'VIS-BC-ATTEMPTED-OVERWRITE',
          remarks: 'Bulk metadata update test',
        },
      ],
    }),
  });
  const updConfirmData = await updConfirmRes.json();
  assert(updConfirmData.success && updConfirmData.summary.updated === 1, 'Bulk UPDATE_METADATA succeeded');

  const checkAfterUpdRes = await fetch(`${BASE_URL}/inventory/${manualCreatedItem._id}`, { headers: authHeaders });
  const checkAfterUpdData = await checkAfterUpdRes.json();
  assert(
    checkAfterUpdData.item.barcode === originalBarcode,
    `Bulk UPDATE_METADATA did NOT overwrite existing barcode (${originalBarcode})`
  );
  assert(
    checkAfterUpdData.item.availableQuantity === 30,
    'Bulk UPDATE_METADATA did NOT alter stock quantity (remained 30)'
  );
  assert(
    checkAfterUpdData.item.storageBox === 'RACK D / BIN-88',
    `Bulk UPDATE_METADATA synced storageBox to ${checkAfterUpdData.item.storageBox}`
  );
  console.log('');

  // 11. Verify Pre-existing Seeded Records Intact
  console.log('👉 [11] Verifying Pre-existing Inventory Records Intact...');
  if (sampleExistingRecord) {
    const checkExistingRes = await fetch(`${BASE_URL}/inventory/${sampleExistingRecord._id}`, {
      headers: authHeaders,
    });
    const checkExistingData = await checkExistingRes.json();
    assert(
      checkExistingRes.ok &&
        checkExistingData.item.barcode === sampleExistingRecord.barcode &&
        checkExistingData.item.rack === sampleExistingRecord.rack &&
        checkExistingData.item.availableQuantity === sampleExistingRecord.availableQuantity,
      `Existing record ${sampleExistingRecord.trackingId} remains completely intact (Rack: ${checkExistingData.item.rack}, Barcode: ${checkExistingData.item.barcode})`
    );
  }

  console.log('\n==================================================================');
  console.log('🎉 ALL INWARD IMPROVEMENT TESTS PASSED SUCCESSFULLY!');
  console.log('==================================================================');
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
