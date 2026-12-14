const ExcelJS = require('exceljs');

const BASE_URL = 'http://127.0.0.1:5000/api';

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
  console.log(`   ✅ PASS: ${msg}`);
}

async function apiCall(path, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

async function login(email, password) {
  const res = await apiCall('/auth/login', { method: 'POST', body: { email, password } });
  if (!res.ok || !res.data?.token) {
    throw new Error(`Login failed for ${email}: ${JSON.stringify(res.data)}`);
  }
  return res.data;
}

async function uploadBuffer({ path, token, buffer, filename, mimeType, extraFields = {} }) {
  const form = new FormData();
  const blob = new Blob([buffer], { type: mimeType });
  form.append('file', blob, filename);
  Object.entries(extraFields).forEach(([k, v]) => form.append(k, String(v)));

  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

async function buildXlsxBuffer(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('REQUEST');
  ws.addRow(['S.No', 'Part Number', 'MPN', 'Required Quantity', 'Purpose / Remarks']);
  rows.forEach((r) => ws.addRow(r));
  return await wb.xlsx.writeBuffer();
}

async function runTests() {
  console.log('==================================================================================');
  console.log('VISTEON EXCEL/CSV BULK REQUEST UPLOAD & THRESHOLD WARNINGS — 15-POINT TEST SUITE');
  console.log('==================================================================================\n');

  const suffix = Date.now().toString().slice(-6);
  const flaAuth = await login('fla@visteon.com', 'fla@2026');
  const protoAuth = await login('wip.proto@visteon.com', 'wip_proto@2026');
  const vipraAuth = await login('wip.vipra@visteon.com', 'wip_vipra@2026');
  const warrantyAuth = await login('wip.warranty@visteon.com', 'wip_warranty@2026');

  // Helper to create FLA Central components
  const createPart = async (label, qty, threshold, prog = 'Skoda') => {
    const res = await apiCall('/inventory', {
      method: 'POST',
      token: flaAuth.token,
      body: {
        partNumber: `UPL-${label}-${suffix}`,
        mpn: `MPN-UPL-${label}-${suffix}`,
        trackingId: `TRK-UPL-${label}-${suffix}`,
        program: prog,
        quantity: qty,
        minStockThreshold: threshold,
        rack: 'Rack B',
        bin: 'BIN-05',
      },
    });
    assert(res.status === 201, `Created FLA part ${res.data.item.partNumber} (Qty=${qty}, MinThreshold=${threshold})`);
    return res.data.item;
  };

  console.log('👉 [Setup] Creating Test Components in FLA Central Inventory...');
  // Ex1 Normal: Avail=100, Thresh=20, Req=30 -> Rem=70 (AVAILABLE)
  const partNorm = await createPart('NORM', 100, 20, 'Skoda');
  // Ex2 Threshold Warning: Avail=100, Thresh=80, Req=30 -> Rem=70 <= 80 (LOW_STOCK_WARNING)
  const partWarn = await createPart('WARN', 100, 80, 'Tata');
  // Ex3 Insufficient: Avail=20, Thresh=5, Req=30 -> INSUFFICIENT_STOCK
  const partInsuf = await createPart('INSUF', 20, 5, 'Honda');
  // Ex4 Out of Stock: Avail=0, Thresh=5 -> OUT_OF_STOCK
  const partOos = await createPart('OOS', 0, 5, 'TVS');
  // Component for VIPRA / WARRANTY + Concurrent stock check
  const partConc = await createPart('CONC', 40, 5, 'PSA');
  console.log('');

  // TEST 3: Sample Request Template Download
  console.log('👉 [3] Testing Sample Request Template Download...');
  const sampleRes = await fetch(`${BASE_URL}/requests/upload/sample`, {
    headers: { Authorization: `Bearer ${protoAuth.token}` },
  });
  assert(sampleRes.status === 200, 'Sample request template returned HTTP 200');
  const sampleBuf = Buffer.from(await sampleRes.arrayBuffer());
  const sampleWb = new ExcelJS.Workbook();
  await sampleWb.xlsx.load(sampleBuf);
  const sampleSheet = sampleWb.worksheets[0];
  const hValues = sampleSheet.getRow(1).values.slice(1).map((x) => String(x).trim());
  assert(
    JSON.stringify(hValues) ===
      JSON.stringify(['S.No', 'Part Number', 'MPN', 'Required Quantity', 'Purpose / Remarks']),
    `Sample template has exact 5 columns: ${hValues.join(' | ')}`
  );
  console.log('');

  // TESTS 1, 4, 5, 6, 7, 8, 10: Excel (.xlsx) upload with Normal, Threshold Warning, Insufficient, Out of Stock, Not Found, Blank & Invalid rows
  console.log('👉 [1, 4-8, 10] Testing .xlsx Preview Validation, Threshold Warnings & Error Rows...');
  const xlsxBuf = await buildXlsxBuffer([
    [1, partNorm.partNumber, '', 30, 'Example 1 Normal'], // MPN omitted intentionally -> match by Part Number alone
    [2, partWarn.partNumber, partWarn.mpn, 30, 'Example 2 Threshold Warn'],
    [3, partInsuf.partNumber, '', 30, 'Example 3 Insufficient'],
    [4, partOos.partNumber, '', 10, 'Out of Stock check'],
    [5, `UNKNOWN-${suffix}`, '', 5, 'Missing component'],
    ['', '', '', '', ''], // Blank row (should skip cleanly)
    [6, partNorm.partNumber, '', 2.5, 'Invalid decimal qty'],
    [7, partNorm.partNumber, '', -4, 'Invalid negative qty'],
  ]);

  const xlsxPrev = await uploadBuffer({
    path: '/requests/upload/preview',
    token: protoAuth.token,
    buffer: xlsxBuf,
    filename: 'proto_mixed_bom.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  assert(xlsxPrev.status === 200 && xlsxPrev.data.success, '.xlsx file parsed cleanly');
  const pRows = xlsxPrev.data.rows;
  const rNorm = pRows.find((r) => r.partNumber === partNorm.partNumber && r.requiredQuantity === 30);
  const rWarn = pRows.find((r) => r.partNumber === partWarn.partNumber);
  const rInsuf = pRows.find((r) => r.partNumber === partInsuf.partNumber);
  const rOos = pRows.find((r) => r.partNumber === partOos.partNumber);
  const rNotFound = pRows.find((r) => r.partNumber === `UNKNOWN-${suffix}`);
  const rInvRows = pRows.filter((r) => r.status === 'INVALID_ROW');

  assert(
    rNorm?.status === 'AVAILABLE' && rNorm.remainingAfterRequest === 70 && rNorm.canSubmit === true,
    'Example 1: Avail 100 - Req 30 = Rem 70 (> Thresh 20) -> AVAILABLE'
  );
  assert(
    rWarn?.status === 'LOW_STOCK_WARNING' &&
      rWarn.remainingAfterRequest === 70 &&
      rWarn.thresholdWarning === true &&
      rWarn.canSubmit === true &&
      rWarn.message === 'Warning: This request will reduce stock below the minimum stock threshold of 80 units. Remaining stock will be 70 units.',
    `Example 2: Exact Low Stock Warning message -> "${rWarn?.message}"`
  );
  assert(
    rInsuf?.status === 'INSUFFICIENT_STOCK' &&
      rInsuf.canSubmit === false &&
      rInsuf.message === 'Only 20 units are available. You requested 30 units.',
    `Example 3: Exact Insufficient Stock message -> "${rInsuf?.message}"`
  );
  assert(rOos?.status === 'OUT_OF_STOCK' && rOos.canSubmit === false, 'Out of Stock detected & blocked from silent submit');
  assert(rNotFound?.status === 'COMPONENT_NOT_FOUND' && rNotFound.canSubmit === false, 'Component Not Found detected');
  assert(rInvRows.length === 2, 'Decimal (2.5) and negative (-4) quantities flagged as INVALID_ROW; blank row skipped');

  // Verify invalid extensions & empty files rejected
  const badExt = await uploadBuffer({
    path: '/requests/upload/preview',
    token: protoAuth.token,
    buffer: Buffer.from('hello'),
    filename: 'legacy_file.xls',
    mimeType: 'application/vnd.ms-excel',
  });
  assert(badExt.status === 400, 'Disallowed .xls extension rejected cleanly (400)');

  const emptyCsv = await uploadBuffer({
    path: '/requests/upload/preview',
    token: protoAuth.token,
    buffer: Buffer.from(''),
    filename: 'empty.csv',
    mimeType: 'text/csv',
  });
  assert(emptyCsv.status === 400, 'Empty 0-byte CSV file rejected cleanly (400)');

  // Test Download Validation Report
  const repRes = await fetch(`${BASE_URL}/requests/upload/report`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${protoAuth.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: pRows, uploadedFilename: 'proto_mixed_bom.xlsx' }),
  });
  assert(repRes.status === 200, 'Download Validation Report (.xlsx) returned HTTP 200');
  console.log('');

  // TEST 9: Duplicate Part Numbers handling (Flag vs Explicit Combine)
  console.log('👉 [9] Testing Duplicate Part Numbers Warning & Explicit Combine Mode...');
  const dupCsv = [
    'S.No,Part Number,MPN,Required Quantity,Purpose / Remarks',
    `1,${partWarn.partNumber},,15,Batch 1`,
    `2,${partWarn.partNumber},,15,Batch 2`,
  ].join('\n');

  const dupPrev1 = await uploadBuffer({
    path: '/requests/upload/preview',
    token: protoAuth.token,
    buffer: Buffer.from(dupCsv, 'utf8'),
    filename: 'duplicates.csv',
    mimeType: 'text/csv',
    extraFields: { combineDuplicates: 'false' },
  });
  assert(
    dupPrev1.status === 200 &&
      dupPrev1.data.hasDuplicates === true &&
      dupPrev1.data.summary.duplicateRowCount === 2 &&
      dupPrev1.data.summary.validCount === 0,
    'Duplicate Part Numbers detected cleanly and NOT silently created/combined (canSubmit=false)'
  );

  const dupPrev2 = await uploadBuffer({
    path: '/requests/upload/preview',
    token: protoAuth.token,
    buffer: Buffer.from(dupCsv, 'utf8'),
    filename: 'duplicates.csv',
    mimeType: 'text/csv',
    extraFields: { combineDuplicates: 'true' },
  });
  assert(
    dupPrev2.status === 200 &&
      dupPrev2.data.rows.length === 1 &&
      dupPrev2.data.rows[0].requiredQuantity === 30 &&
      dupPrev2.data.rows[0].status === 'LOW_STOCK_WARNING' &&
      dupPrev2.data.rows[0].remainingAfterRequest === 70,
    'Explicit combineDuplicates=true merges quantities (15+15=30) & recalculates Low Stock Warning (Rem=70 <= 80)'
  );
  console.log('');

  // TEST 2 & 11 & 12: Valid CSV upload, Preview did NOT deduct stock, Explicit Confirm creates Bulk Request visible to FLA
  console.log('👉 [2, 11, 12] Testing Valid CSV Preview + Explicit Confirmation (PROTO)...');
  const csvContent = [
    'S.No,Part Number,MPN,Required Quantity,Purpose / Remarks',
    `1,${partNorm.partNumber},,30,CSV Normal Line`,
    `2,${partWarn.partNumber},,30,CSV Warning Line`,
  ].join('\n');

  const csvPrev = await uploadBuffer({
    path: '/requests/upload/preview',
    token: protoAuth.token,
    buffer: Buffer.from(csvContent, 'utf8'),
    filename: 'proto_request.csv',
    mimeType: 'text/csv',
  });
  assert(csvPrev.status === 200 && csvPrev.data.summary.validCount === 2, 'Valid CSV preview returned 2 valid items');

  // Verify stock untouched after preview
  const preConfirmStock = (await apiCall(`/availability?q=${partNorm.trackingId}`, { token: flaAuth.token })).data.items[0].availableQuantity;
  assert(preConfirmStock === 100, 'FLA stock remains untouched (100) after upload preview');

  // Confirm & Submit for WIP PROTO
  const confirmProto = await apiCall('/requests/upload/confirm', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      uploadedFilename: 'proto_request.csv',
      requiredDate: '2026-12-31',
      purpose: 'CSV Upload PROTO Test',
      items: csvPrev.data.rows.map((r) => ({
        inventoryRecordId: r.inventoryRecordId,
        requestedQuantity: r.requiredQuantity,
        purpose: r.purpose,
      })),
    },
  });
  assert(
    confirmProto.status === 201 &&
      confirmProto.data.request.requestSource === 'FILE_UPLOAD' &&
      confirmProto.data.request.uploadedFilename === 'proto_request.csv' &&
      confirmProto.data.request.requestingTeam === 'WIP PROTO' &&
      confirmProto.data.request.items[1].thresholdWarning === true,
    `Confirmed CSV request ${confirmProto.data.request.requestId} (FILE_UPLOAD, filename saved, thresholdWarning=true recorded)`
  );
  const protoUploadReq = confirmProto.data.request;

  // Duplicate file re-submission guard within 5s
  const dupSubmitRes = await apiCall('/requests/upload/confirm', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      uploadedFilename: 'proto_request.csv',
      requiredDate: '2026-12-31',
      purpose: 'CSV Upload PROTO Test',
      items: csvPrev.data.rows.map((r) => ({
        inventoryRecordId: r.inventoryRecordId,
        requestedQuantity: r.requiredQuantity,
      })),
    },
  });
  assert(dupSubmitRes.status === 409, 'Duplicate file re-submission prevented (409)');

  // Verify FLA sees uploadedFilename and thresholdWarning in Request Window
  const flaViewReq = (await apiCall(`/requests/${protoUploadReq._id}`, { token: flaAuth.token })).data.request;
  assert(
    flaViewReq.uploadedFilename === 'proto_request.csv' &&
      flaViewReq.items.some((x) => x.thresholdWarning === true && x.flaAvailableAtRequest === 100),
    'FLA Request Window sees uploadedFilename, stock availability at request time, and threshold warning'
  );
  console.log('');

  // TESTS 13 & 14: Accept doesn't deduct stock; Issue transfers strictly to PROTO, and VIPRA & WARRANTY CSV uploads go only to their inventories!
  console.log('👉 [13, 14] Testing PROTO, VIPRA & WARRANTY File Upload -> FLA Issue -> Isolated Team Inventories...');
  await apiCall(`/requests/${protoUploadReq._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  const afterAcceptStock = (await apiCall(`/availability?q=${partNorm.trackingId}`, { token: flaAuth.token })).data.items[0].availableQuantity;
  assert(afterAcceptStock === 100, 'Accepting uploaded bulk request did NOT deduct FLA stock');

  const issProto = await apiCall(`/requests/${protoUploadReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true },
  });
  assert(issProto.status === 200 && issProto.data.request.status === 'ISSUED', 'FLA issued PROTO upload request (30 NORM + 30 WARN)');

  const matNorm = (await apiCall(`/team-inventory/consolidated?q=${partNorm.trackingId}`, { token: flaAuth.token })).data.items[0];
  assert(
    matNorm.flaCentral === 70 && matNorm.wipProto === 30 && matNorm.wipVipra === 0 && matNorm.wipWarranty === 0,
    'PROTO file-upload issue deducted FLA (70) and added ONLY to WIP_PROTO (30)'
  );

  // Confirm WIP VIPRA upload ONLY matches FLA Central Inventory (70), NOT PROTO's 30 units, and goes only to WIP_VIPRA
  const vipraXlsx = await buildXlsxBuffer([[1, partNorm.partNumber, '', 15, 'VIPRA upload']]);
  const vipraPrev = await uploadBuffer({
    path: '/requests/upload/preview',
    token: vipraAuth.token,
    buffer: vipraXlsx,
    filename: 'vipra_bom.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  assert(
    vipraPrev.data.rows[0].flaAvailable === 70,
    'File upload checks ONLY FLA Central Inventory (70), ignoring WIP_PROTO stock (30)'
  );
  const confVipra = await apiCall('/requests/upload/confirm', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      uploadedFilename: 'vipra_bom.xlsx',
      requiredDate: '2026-12-31',
      items: [{ inventoryRecordId: partNorm._id, requestedQuantity: 15, purpose: 'VIPRA upload' }],
    },
  });
  assert(confVipra.data.request.requestingTeam === 'WIP VIPRA', 'VIPRA upload tagged as WIP VIPRA');
  await apiCall(`/requests/${confVipra.data.request._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  await apiCall(`/requests/${confVipra.data.request._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true },
  });

  // WIP WARRANTY CSV upload
  const wCsv = `S.No,Part Number,MPN,Required Quantity,Purpose / Remarks\n1,${partNorm.partNumber},,10,WARRANTY batch\n`;
  const wPrev = await uploadBuffer({
    path: '/requests/upload/preview',
    token: warrantyAuth.token,
    buffer: Buffer.from(wCsv, 'utf8'),
    filename: 'warranty_bom.csv',
    mimeType: 'text/csv',
  });
  assert(wPrev.data.rows[0].flaAvailable === 55, 'WARRANTY upload sees FLA Central=55 after PROTO(30) & VIPRA(15) issues');
  const confWarr = await apiCall('/requests/upload/confirm', {
    method: 'POST',
    token: warrantyAuth.token,
    body: {
      uploadedFilename: 'warranty_bom.csv',
      requiredDate: '2026-12-31',
      items: [{ inventoryRecordId: partNorm._id, requestedQuantity: 10, purpose: 'WARRANTY batch' }],
    },
  });
  await apiCall(`/requests/${confWarr.data.request._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  await apiCall(`/requests/${confWarr.data.request._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true },
  });

  const finalNorm = (await apiCall(`/team-inventory/consolidated?q=${partNorm.trackingId}`, { token: flaAuth.token })).data.items[0];
  assert(
    finalNorm.flaCentral === 45 && finalNorm.wipProto === 30 && finalNorm.wipVipra === 15 && finalNorm.wipWarranty === 10,
    'Final balances across all 4 teams: FLA=45, PROTO=30, VIPRA=15, WARRANTY=10'
  );
  console.log('');

  // TEST 15: Concurrent stock change revalidated before issue!
  console.log('👉 [15] Testing Stock Revalidation at Issue Time After Concurrent Stock Depletion...');
  // partConc starts with 40 units. PROTO uploads & confirms a request for 30, VIPRA requests & gets issued 25 -> only 15 left in FLA!
  const confConcProto = (await apiCall('/requests/upload/confirm', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      uploadedFilename: 'conc_proto.xlsx',
      requiredDate: '2026-12-31',
      items: [{ inventoryRecordId: partConc._id, requestedQuantity: 30 }],
    },
  })).data.request;
  await apiCall(`/requests/${confConcProto._id}/accept`, { method: 'PATCH', token: flaAuth.token });

  // Concurrent VIPRA request depletes 25 of the 40 units -> leaving 15 in FLA Central!
  const confConcVipra = (await apiCall('/requests/upload/confirm', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      uploadedFilename: 'conc_vipra.xlsx',
      requiredDate: '2026-12-31',
      items: [{ inventoryRecordId: partConc._id, requestedQuantity: 25 }],
    },
  })).data.request;
  await apiCall(`/requests/${confConcVipra._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  await apiCall(`/requests/${confConcVipra._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true },
  });

  // Now FLA tries to issue PROTO's previously-accepted 30 units when only 15 remain -> MUST be rejected (400)!
  const staleIssueRes = await apiCall(`/requests/${confConcProto._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true },
  });
  assert(
    staleIssueRes.status === 400 && staleIssueRes.data.availableQuantity === 15,
    `Issue rejected stale stock (30 requested vs 15 left): "${staleIssueRes.data.message}"`
  );

  console.log('\n==================================================================================');
  console.log('🎉 ALL 15 EXCEL/CSV BULK REQUEST UPLOAD & THRESHOLD WARNING TESTS PASSED!');
  console.log('==================================================================================');
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
