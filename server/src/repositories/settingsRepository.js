const { sql, newUuid, executeQuery } = require('../config/db');
const { PREDEFINED_PROGRAMS, USER_ROLES, DEFAULT_PROGRAM } = require('../config/constants');
const { mapSettings } = require('./mappers');

const ensureProgramsSeeded = async (programs = PREDEFINED_PROGRAMS, tx = null) => {
  for (const rawName of programs) {
    const clean = String(rawName || '').trim();
    if (!clean) continue;
    const norm = clean.toUpperCase();
    await executeQuery(
      `IF NOT EXISTS (SELECT 1 FROM dbo.Programs WHERE normalized_name = @norm)
       INSERT INTO dbo.Programs (id, name, normalized_name, is_default, is_predefined, active)
       VALUES (@id, @name, @norm, @isDefault, @isPredef, 1)`,
      {
        id: { type: sql.UniqueIdentifier, value: newUuid() },
        name: { type: sql.NVarChar(120), value: clean },
        norm: { type: sql.NVarChar(120), value: norm },
        isDefault: { type: sql.Bit, value: norm === DEFAULT_PROGRAM.toUpperCase() ? 1 : 0 },
        isPredef: { type: sql.Bit, value: PREDEFINED_PROGRAMS.includes(clean) ? 1 : 0 },
      },
      tx
    );
  }
};

const ensureProgram = async (programName, tx = null) => {
  const clean = String(programName || '').trim();
  if (!clean) return null;
  const norm = clean.toUpperCase();
  const id = newUuid();
  await executeQuery(
    `IF NOT EXISTS (SELECT 1 FROM dbo.Programs WHERE normalized_name = @norm)
     INSERT INTO dbo.Programs (id, name, normalized_name, is_default, is_predefined, active)
     VALUES (@id, @name, @norm, @isDefault, @isPredef, 1)`,
    {
      id: { type: sql.UniqueIdentifier, value: id },
      name: { type: sql.NVarChar(120), value: clean },
      norm: { type: sql.NVarChar(120), value: norm },
      isDefault: { type: sql.Bit, value: norm === DEFAULT_PROGRAM.toUpperCase() ? 1 : 0 },
      isPredef: { type: sql.Bit, value: PREDEFINED_PROGRAMS.includes(clean) ? 1 : 0 },
    },
    tx
  );
  return clean;
};

const ensureSupplier = async (supplierName, supplierLocation = '', tx = null) => {
  const cleanName = String(supplierName || '').trim();
  if (!cleanName) return null;
  const norm = cleanName.toUpperCase();
  const cleanLoc = String(supplierLocation || '').trim();

  const existing = await executeQuery(
    `SELECT TOP 1 id, location FROM dbo.Suppliers WHERE normalized_name = @norm`,
    { norm: { type: sql.NVarChar(200), value: norm } },
    tx
  );

  if (existing.recordset[0]) {
    if (cleanLoc && existing.recordset[0].location !== cleanLoc) {
      await executeQuery(
        `UPDATE dbo.Suppliers SET location = @loc, updated_at = SYSUTCDATETIME() WHERE id = @id`,
        {
          id: { type: sql.UniqueIdentifier, value: existing.recordset[0].id },
          loc: { type: sql.NVarChar(255), value: cleanLoc },
        },
        tx
      );
    }
    return existing.recordset[0].id;
  }

  const id = newUuid();
  try {
    await executeQuery(
      `INSERT INTO dbo.Suppliers (id, name, normalized_name, location) VALUES (@id, @name, @norm, @loc)`,
      {
        id: { type: sql.UniqueIdentifier, value: id },
        name: { type: sql.NVarChar(200), value: cleanName },
        norm: { type: sql.NVarChar(200), value: norm },
        loc: { type: sql.NVarChar(255), value: cleanLoc },
      },
      tx
    );
    return id;
  } catch {
    const retry = await executeQuery(
      `SELECT TOP 1 id FROM dbo.Suppliers WHERE normalized_name = @norm`,
      { norm: { type: sql.NVarChar(200), value: norm } },
      tx
    );
    return retry.recordset[0]?.id || null;
  }
};

const ensurePurchaseOrder = async (poNumber, supplierName = '', program = '', userId = null, tx = null) => {
  const cleanPo = String(poNumber || '').trim().toUpperCase();
  if (!cleanPo) return;
  await executeQuery(
    `IF NOT EXISTS (SELECT 1 FROM dbo.PurchaseOrders WHERE po_number = @po)
     INSERT INTO dbo.PurchaseOrders (id, po_number, supplier_name, program, created_by)
     VALUES (@id, @po, @sup, @prog, @userId)`,
    {
      id: { type: sql.UniqueIdentifier, value: newUuid() },
      po: { type: sql.NVarChar(100), value: cleanPo },
      sup: { type: sql.NVarChar(200), value: String(supplierName || '').trim() },
      prog: { type: sql.NVarChar(120), value: String(program || '').trim() },
      userId: { type: sql.UniqueIdentifier, value: userId || null },
    },
    tx
  );
};

const recordAuditLog = async (
  {
    category,
    operation,
    actorId = null,
    actorRole = '',
    actorName = '',
    entityType = '',
    entityId = '',
    partNumber = '',
    quantityChange = null,
    sourceTeam = '',
    destinationTeam = '',
    details = {},
    requestId = '',
  },
  tx = null
) => {
  try {
    await executeQuery(
      `INSERT INTO dbo.AuditLogs (
        id, category, operation, actor_id, actor_role, actor_name, entity_type, entity_id,
        part_number, quantity_change, source_team, destination_team, details_json, request_id
      ) VALUES (
        @id, @cat, @op, @actorId, @actorRole, @actorName, @entityType, @entityId,
        @partNumber, @qtyChange, @srcTeam, @dstTeam, @detailsJson, @reqId
      )`,
      {
        id: { type: sql.UniqueIdentifier, value: newUuid() },
        cat: { type: sql.NVarChar(64), value: String(category || 'SYSTEM') },
        op: { type: sql.NVarChar(64), value: String(operation || 'EVENT') },
        actorId: { type: sql.UniqueIdentifier, value: actorId || null },
        actorRole: { type: sql.NVarChar(32), value: String(actorRole || '') },
        actorName: { type: sql.NVarChar(150), value: String(actorName || '') },
        entityType: { type: sql.NVarChar(64), value: String(entityType || '') },
        entityId: { type: sql.NVarChar(120), value: String(entityId || '') },
        partNumber: { type: sql.NVarChar(120), value: String(partNumber || '') },
        qtyChange: { type: sql.Int, value: quantityChange === null || quantityChange === undefined ? null : Number(quantityChange) },
        srcTeam: { type: sql.NVarChar(32), value: String(sourceTeam || '') },
        dstTeam: { type: sql.NVarChar(32), value: String(destinationTeam || '') },
        detailsJson: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(details || {}) },
        reqId: { type: sql.NVarChar(100), value: String(requestId || '') },
      },
      tx
    );
  } catch {
    // Non-fatal: audit log write error never crashes an API flow
  }
};

const getSettings = async (tx = null) => {
  const res = await executeQuery('SELECT TOP 1 * FROM dbo.Settings ORDER BY created_at ASC', {}, tx);
  return mapSettings(res.recordset[0]);
};

const createOrGetSettings = async (defaults = {}, tx = null) => {
  const existing = await getSettings(tx);
  if (existing) return existing;

  const id = newUuid();
  const allowedPrograms = Array.isArray(defaults.allowedPrograms) ? defaults.allowedPrograms : PREDEFINED_PROGRAMS;
  const permittedRoles = Array.isArray(defaults.permittedRoles) ? defaults.permittedRoles : USER_ROLES;

  await executeQuery(
    `INSERT INTO dbo.Settings (
      id, company_name, company_logo, allowed_programs_json, default_box_prefix,
      low_stock_threshold, permitted_roles_json, fla_fixed_racks_provisioned
    ) VALUES (
      @id, @companyName, @companyLogo, @allowedPrograms, @boxPrefix,
      @threshold, @permittedRoles, @flaProvisioned
    )`,
    {
      id: { type: sql.UniqueIdentifier, value: id },
      companyName: { type: sql.NVarChar(120), value: defaults.companyName || 'VISTEON' },
      companyLogo: { type: sql.NVarChar(sql.MAX), value: defaults.companyLogo || '' },
      allowedPrograms: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(allowedPrograms) },
      boxPrefix: { type: sql.NVarChar(32), value: defaults.defaultBoxPrefix || 'BOX-' },
      threshold: { type: sql.Int, value: Number(defaults.lowStockThreshold ?? 10) },
      permittedRoles: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(permittedRoles) },
      flaProvisioned: { type: sql.Bit, value: defaults.flaFixedRacksProvisioned ? 1 : 0 },
    },
    tx
  );
  await ensureProgramsSeeded([DEFAULT_PROGRAM, ...allowedPrograms], tx);
  return getSettings(tx);
};

const updateSettings = async (fields = {}, tx = null) => {
  const current = await createOrGetSettings({}, tx);
  const nextPrograms = Array.isArray(fields.allowedPrograms) ? fields.allowedPrograms : current.allowedPrograms;
  await executeQuery(
    `UPDATE dbo.Settings
     SET company_name = @companyName,
         company_logo = @companyLogo,
         default_box_prefix = @boxPrefix,
         low_stock_threshold = @threshold,
         allowed_programs_json = @allowedPrograms,
         fla_fixed_racks_provisioned = @flaProvisioned,
         updated_at = SYSUTCDATETIME()
     WHERE id = @id`,
    {
      id: { type: sql.UniqueIdentifier, value: current._id },
      companyName: { type: sql.NVarChar(120), value: fields.companyName !== undefined ? fields.companyName : current.companyName },
      companyLogo: { type: sql.NVarChar(sql.MAX), value: fields.companyLogo !== undefined ? fields.companyLogo : current.companyLogo },
      boxPrefix: { type: sql.NVarChar(32), value: fields.defaultBoxPrefix !== undefined ? fields.defaultBoxPrefix : current.defaultBoxPrefix },
      threshold: { type: sql.Int, value: fields.lowStockThreshold !== undefined ? Number(fields.lowStockThreshold) : current.lowStockThreshold },
      allowedPrograms: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(nextPrograms) },
      flaProvisioned: {
        type: sql.Bit,
        value: (fields.flaFixedRacksProvisioned !== undefined ? fields.flaFixedRacksProvisioned : current.flaFixedRacksProvisioned) ? 1 : 0,
      },
    },
    tx
  );
  if (Array.isArray(fields.allowedPrograms)) {
    await ensureProgramsSeeded(fields.allowedPrograms, tx);
  }
  return getSettings(tx);
};

const addAllowedProgram = async (programName, tx = null) => {
  const current = await createOrGetSettings({}, tx);
  const exists = current.allowedPrograms.some((p) => p.toLowerCase() === String(programName).trim().toLowerCase());
  if (!exists) {
    const updated = [...current.allowedPrograms, String(programName).trim()];
    await updateSettings({ allowedPrograms: updated }, tx);
  }
  await ensureProgram(programName, tx);
};

const purgeSettings = async (tx = null) => {
  await executeQuery('DELETE FROM dbo.Settings', {}, tx);
};

module.exports = {
  getSettings,
  createOrGetSettings,
  updateSettings,
  addAllowedProgram,
  ensureProgram,
  ensureProgramsSeeded,
  ensureSupplier,
  ensurePurchaseOrder,
  recordAuditLog,
  purgeSettings,
};
