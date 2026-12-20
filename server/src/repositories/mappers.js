const { sql } = require('../config/db');

const escapeSqlLike = (val) =>
  String(val || '').replace(/[\\%_\[\]]/g, (ch) => `\\${ch}`);

const parseJsonSafe = (raw, fallback) => {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

class SqlWhereBuilder {
  constructor(initialClauses = []) {
    this.clauses = [...initialClauses];
    this.params = {};
    this._seq = 0;
  }

  addClause(clause, params = {}) {
    if (clause) this.clauses.push(clause);
    Object.assign(this.params, params);
    return this;
  }

  nextParam(prefix, value, type = null) {
    this._seq += 1;
    const key = `${prefix}_${this._seq}`;
    this.params[key] = type ? { type, value } : value;
    return `@${key}`;
  }

  addLikeSearch(columns, rawTerm) {
    if (!rawTerm || !String(rawTerm).trim()) return this;
    const p = this.nextParam('q', `%${escapeSqlLike(String(rawTerm).trim())}%`, sql.NVarChar(sql.MAX));
    const orParts = columns.map((col) => `${col} LIKE ${p} ESCAPE N'\\'`);
    this.clauses.push(`(${orParts.join(' OR ')})`);
    return this;
  }

  toSql() {
    return this.clauses.length > 0 ? `WHERE ${this.clauses.join(' AND ')}` : '';
  }
}

const mapUserStub = (id, name, email, team, role) => {
  if (!id) return null;
  return {
    _id: id,
    id,
    ...(name !== undefined ? { name } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(team !== undefined ? { team } : {}),
    ...(role !== undefined ? { role } : {}),
  };
};

const mapUser = (row, { includePassword = false } = {}) => {
  if (!row) return null;
  const user = {
    _id: row.id,
    id: row.id,
    accountKey: row.account_key || row.role,
    name: row.name,
    email: row.email,
    role: row.role,
    team: row.team,
    teamKey: row.team_key || row.role,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includePassword) {
    user.password = row.password_hash;
  }
  return user;
};

const mapSettings = (row) => {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    companyName: row.company_name,
    companyLogo: row.company_logo || '',
    allowedPrograms: parseJsonSafe(row.allowed_programs_json, []),
    defaultBoxPrefix: row.default_box_prefix || 'BOX-',
    lowStockThreshold: Number(row.low_stock_threshold ?? 10),
    permittedRoles: parseJsonSafe(row.permitted_roles_json, []),
    flaFixedRacksProvisioned: Boolean(row.fla_fixed_racks_provisioned),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const mapPin = (row) => ({
  _id: row.id,
  id: row.id,
  rackId: row.rack_id,
  code: row.code,
  normalizedCode: row.normalized_code,
  active: Boolean(row.active),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapRack = (row, pins = []) => {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    owningTeam: row.owning_team,
    name: row.name,
    normalizedName: row.normalized_name,
    description: row.description || '',
    pins: pins.map(mapPin),
    active: Boolean(row.active),
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const mapInventoryRecord = (row) => {
  if (!row) return null;
  const obj = {
    _id: row.id,
    id: row.id,
    partNumber: row.part_number,
    mpn: row.mpn,
    supplierId: row.supplier_id || null,
    supplierName: row.supplier_name || '',
    supplierDetails: row.supplier_details || '',
    supplierLocation: row.supplier_location || '',
    trackingId: row.tracking_id || '',
    barcode: row.barcode,
    program: row.program,
    destinationTeam: row.destination_team || '',
    destinationTeamLabel: row.destination_team_label || '',
    poNumber: row.po_number || '',
    trackingMode: row.tracking_mode || 'QUANTITY',
    availableQuantity: Number(row.available_quantity ?? 0),
    minStockThreshold: Number(row.min_stock_threshold ?? 10),
    rack: row.rack,
    bin: row.bin,
    storageBox: row.storage_box,
    remarks: row.remarks || '',
    lastInwardDate: row.last_inward_date,
    active: Boolean(row.active),
    createdBy: row.created_by_name
      ? mapUserStub(row.created_by, row.created_by_name, row.created_by_email, row.created_by_team, row.created_by_role)
      : row.created_by || null,
    updatedBy: row.updated_by_name
      ? mapUserStub(row.updated_by, row.updated_by_name, row.updated_by_email, row.updated_by_team, row.updated_by_role)
      : row.updated_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  return obj;
};

const mapTeamInventory = (row, locationHistory = []) => {
  if (!row) return null;
  const hasMaster = Boolean(row.inv_part_number);
  return {
    _id: row.id,
    id: row.id,
    inventoryRecord: hasMaster
      ? {
          _id: row.inventory_record_id,
          id: row.inventory_record_id,
          partNumber: row.inv_part_number,
          mpn: row.inv_mpn,
          trackingId: row.inv_tracking_id || '',
          barcode: row.inv_barcode || '',
          program: row.inv_program,
          poNumber: row.inv_po_number || '',
          trackingMode: row.inv_tracking_mode || 'QUANTITY',
          minStockThreshold: Number(row.inv_min_stock_threshold ?? 10),
          rack: row.inv_rack || '',
          bin: row.inv_bin || '',
          storageBox: row.inv_storage_box || '',
          remarks: row.inv_remarks || '',
        }
      : row.inventory_record_id,
    owningTeam: row.owning_team,
    availableQuantity: Number(row.available_quantity ?? 0),
    receivedQuantity: Number(row.received_quantity ?? 0),
    lastRequestId: row.last_request_id || '',
    lastTransferId: row.last_transfer_id || '',
    assignedLocation: row.assigned_location || 'Location Pending',
    rack: row.rack || 'Location Pending',
    pin: row.pin || 'Location Pending',
    bin: row.bin || row.pin || 'Location Pending',
    locationStatus: row.location_status || 'LOCATION_PENDING',
    locationAssignedAt: row.location_assigned_at || null,
    locationAssignedBy: row.loc_by_name
      ? mapUserStub(row.location_assigned_by, row.loc_by_name, row.loc_by_email, row.loc_by_team)
      : row.location_assigned_by || null,
    locationAssignedByName: row.location_assigned_by_name || '',
    locationHistory: locationHistory.map((h) => ({
      action: h.action,
      fromRack: h.from_rack || '',
      fromPin: h.from_pin || '',
      toRack: h.to_rack || '',
      toPin: h.to_pin || '',
      remarks: h.remarks || '',
      changedBy: h.changed_by || null,
      changedByName: h.changed_by_name || 'System',
      changedAt: h.changed_at,
    })),
    receivedDate: row.received_date,
    lastTransferredBy: row.trf_by_name
      ? mapUserStub(row.last_transferred_by, row.trf_by_name, row.trf_by_email, row.trf_by_team)
      : row.last_transferred_by || null,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const mapStockTransaction = (row) => {
  if (!row) return null;
  const hasMaster = Boolean(row.inv_part_number);
  const hasDestBal = Boolean(row.dest_bal_owning_team);
  return {
    _id: row.id,
    id: row.id,
    transactionId: row.transaction_id,
    type: row.type,
    inventoryRecord: hasMaster
      ? {
          _id: row.inventory_record_id,
          id: row.inventory_record_id,
          partNumber: row.inv_part_number,
          mpn: row.inv_mpn,
          trackingId: row.inv_tracking_id || '',
          barcode: row.inv_barcode || '',
          program: row.inv_program,
          availableQuantity: Number(row.inv_available_quantity ?? 0),
          minStockThreshold: Number(row.inv_min_stock_threshold ?? 10),
          rack: row.inv_rack || '',
          bin: row.inv_bin || '',
          storageBox: row.inv_storage_box || '',
        }
      : row.inventory_record_id,
    partNumber: row.part_number,
    mpn: row.mpn,
    trackingId: row.tracking_id || '',
    barcode: row.barcode || '',
    program: row.program,
    rack: row.rack,
    bin: row.bin,
    storageBox: row.storage_box,
    quantity: Number(row.quantity ?? 0),
    previousQuantity: row.previous_quantity !== null && row.previous_quantity !== undefined ? Number(row.previous_quantity) : null,
    newQuantity: row.new_quantity !== null && row.new_quantity !== undefined ? Number(row.new_quantity) : null,
    transactionDate: row.transaction_date,
    recipient: row.recipient || '',
    referenceNumber: row.reference_number || '',
    remarks: row.remarks || '',
    processedBy: row.proc_by_name
      ? mapUserStub(row.processed_by, row.proc_by_name, row.proc_by_email, row.proc_by_team)
      : row.processed_by || null,
    processedByName: row.processed_by_name || 'System',
    requestId: row.request_id || '',
    componentRequest: row.component_request_id || null,
    requestingTeam: row.requesting_team || '',
    transferId: row.transfer_id || '',
    sourceTeam: row.source_team || '',
    destinationTeam: row.destination_team || '',
    linkedTransactionId: row.linked_transaction_id || '',
    previousTeamStock: row.previous_team_stock !== null && row.previous_team_stock !== undefined ? Number(row.previous_team_stock) : null,
    totalStockAfterIssue: row.total_stock_after_issue !== null && row.total_stock_after_issue !== undefined ? Number(row.total_stock_after_issue) : null,
    purpose: row.purpose || '',
    destinationBalance: hasDestBal
      ? {
          _id: row.destination_balance_id,
          id: row.destination_balance_id,
          owningTeam: row.dest_bal_owning_team,
          rack: row.dest_bal_rack,
          pin: row.dest_bal_pin,
          bin: row.dest_bal_bin,
          locationStatus: row.dest_bal_location_status,
          availableQuantity: Number(row.dest_bal_available_quantity ?? 0),
        }
      : row.destination_balance_id || null,
    destinationRack: row.destination_rack || 'Location Pending',
    destinationPin: row.destination_pin || 'Location Pending',
    destinationLocationStatus: row.destination_location_status || 'LOCATION_PENDING',
    poNumber: row.po_number || '',
    supplierName: row.supplier_name || '',
    supplierDetails: row.supplier_details || '',
    supplierLocation: row.supplier_location || '',
    idempotencyKey: row.idempotency_key || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const mapNotification = (row) => {
  if (!row) return null;
  return {
    _id: row.id,
    id: row.id,
    recipientTeam: row.recipient_team,
    recipientTeamLabel: row.recipient_team_label,
    recipientUser: row.recipient_user_id || null,
    type: row.type,
    title: row.title,
    message: row.message,
    inventoryRecord: row.inventory_record_id || null,
    itemName: row.item_name || '',
    partNumber: row.part_number || '',
    mpn: row.mpn || '',
    trackingId: row.tracking_id || '',
    barcode: row.barcode || '',
    program: row.program || '',
    poNumber: row.po_number || '',
    quantity: Number(row.quantity ?? 0),
    createdBy: row.created_by || null,
    createdByName: row.created_by_name || 'FLA',
    createdByTeam: row.created_by_team || 'FLA',
    createdByTeamLabel: row.created_by_team_label || 'FLA Central Inventory',
    destinationTeam: row.destination_team || '',
    destinationTeamLabel: row.destination_team_label || '',
    supplierName: row.supplier_name || '',
    supplierLocation: row.supplier_location || '',
    storageBox: row.storage_box || '',
    remarks: row.remarks || '',
    transferId: row.transfer_id || '',
    requestId: row.request_id || '',
    cancellationReason: row.cancellation_reason || '',
    transactionId: row.transaction_id || '',
    transactionDate: row.transaction_date || null,
    read: Boolean(row.read),
    readAt: row.read_at || null,
    readBy: row.read_by || null,
    dedupeKey: row.dedupe_key || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

module.exports = {
  escapeSqlLike,
  parseJsonSafe,
  SqlWhereBuilder,
  mapUserStub,
  mapUser,
  mapSettings,
  mapPin,
  mapRack,
  mapInventoryRecord,
  mapTeamInventory,
  mapStockTransaction,
  mapNotification,
};
