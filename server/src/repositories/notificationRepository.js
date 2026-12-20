const { sql, newUuid, isValidUuid, executeQuery, isUniqueConstraintError } = require('../config/db');
const { SqlWhereBuilder, mapNotification } = require('./mappers');

const pruneExpiredReadNotifications = async (cutoffDate) => {
  await executeQuery(
    `DELETE FROM dbo.Notifications WHERE [read] = 1 AND read_at IS NOT NULL AND read_at <= @cutoff`,
    { cutoff: { type: sql.DateTime2(3), value: cutoffDate } }
  );
};

const createOrUpsertNotification = async (payload, tx = null) => {
  const dedupeKey = payload.dedupeKey ? String(payload.dedupeKey).trim() : null;

  if (dedupeKey) {
    const existing = await executeQuery(
      `SELECT TOP 1 * FROM dbo.Notifications WHERE dedupe_key = @dedupeKey`,
      { dedupeKey: { type: sql.NVarChar(200), value: dedupeKey } },
      tx
    );
    if (existing.recordset[0]) {
      return mapNotification(existing.recordset[0]);
    }
  }

  const id = newUuid();
  const now = new Date();
  try {
    await executeQuery(
      `INSERT INTO dbo.Notifications (
        id, recipient_team, recipient_team_label, recipient_user_id, type, title, message,
        inventory_record_id, item_name, part_number, mpn, tracking_id, barcode, program, po_number,
        quantity, created_by, created_by_name, created_by_team, created_by_team_label,
        destination_team, destination_team_label, supplier_name, supplier_location, storage_box,
        remarks, transfer_id, request_id, cancellation_reason, transaction_id, transaction_date,
        [read], read_at, read_by, dedupe_key, created_at, updated_at
      ) VALUES (
        @id, @recipientTeam, @recipientTeamLabel, @recipientUser, @type, @title, @message,
        @inventoryRecord, @itemName, @partNumber, @mpn, @trackingId, @barcode, @program, @poNumber,
        @quantity, @createdBy, @createdByName, @createdByTeam, @createdByTeamLabel,
        @destinationTeam, @destinationTeamLabel, @supplierName, @supplierLocation, @storageBox,
        @remarks, @transferId, @requestId, @cancellationReason, @transactionId, @transactionDate,
        0, NULL, NULL, @dedupeKey, @now, @now
      )`,
      {
        id: { type: sql.UniqueIdentifier, value: id },
        recipientTeam: { type: sql.NVarChar(32), value: payload.recipientTeam },
        recipientTeamLabel: { type: sql.NVarChar(64), value: payload.recipientTeamLabel },
        recipientUser: { type: sql.UniqueIdentifier, value: payload.recipientUser || null },
        type: { type: sql.NVarChar(64), value: payload.type || 'FLA_ITEM_ASSIGNED' },
        title: { type: sql.NVarChar(255), value: payload.title },
        message: { type: sql.NVarChar(sql.MAX), value: payload.message },
        inventoryRecord: { type: sql.UniqueIdentifier, value: payload.inventoryRecord || null },
        itemName: { type: sql.NVarChar(255), value: payload.itemName || '' },
        partNumber: { type: sql.NVarChar(120), value: payload.partNumber || '' },
        mpn: { type: sql.NVarChar(120), value: payload.mpn || '' },
        trackingId: { type: sql.NVarChar(120), value: payload.trackingId || '' },
        barcode: { type: sql.NVarChar(120), value: payload.barcode || '' },
        program: { type: sql.NVarChar(120), value: payload.program || '' },
        poNumber: { type: sql.NVarChar(100), value: payload.poNumber || '' },
        quantity: { type: sql.Int, value: Number(payload.quantity ?? 0) },
        createdBy: { type: sql.UniqueIdentifier, value: payload.createdBy || null },
        createdByName: { type: sql.NVarChar(150), value: payload.createdByName || 'FLA' },
        createdByTeam: { type: sql.NVarChar(32), value: payload.createdByTeam || 'FLA' },
        createdByTeamLabel: { type: sql.NVarChar(64), value: payload.createdByTeamLabel || 'FLA Central Inventory' },
        destinationTeam: { type: sql.NVarChar(32), value: payload.destinationTeam || '' },
        destinationTeamLabel: { type: sql.NVarChar(64), value: payload.destinationTeamLabel || '' },
        supplierName: { type: sql.NVarChar(200), value: payload.supplierName || '' },
        supplierLocation: { type: sql.NVarChar(200), value: payload.supplierLocation || '' },
        storageBox: { type: sql.NVarChar(250), value: payload.storageBox || '' },
        remarks: { type: sql.NVarChar(sql.MAX), value: payload.remarks || '' },
        transferId: { type: sql.NVarChar(100), value: payload.transferId || '' },
        requestId: { type: sql.NVarChar(100), value: String(payload.requestId || '').toUpperCase() },
        cancellationReason: { type: sql.NVarChar(sql.MAX), value: payload.cancellationReason || '' },
        transactionId: { type: sql.NVarChar(100), value: payload.transactionId || '' },
        transactionDate: { type: sql.DateTime2(3), value: payload.transactionDate || now },
        dedupeKey: { type: sql.NVarChar(200), value: dedupeKey },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );
  } catch (err) {
    if (dedupeKey && isUniqueConstraintError(err)) {
      const existing = await executeQuery(
        `SELECT TOP 1 * FROM dbo.Notifications WHERE dedupe_key = @dedupeKey`,
        { dedupeKey: { type: sql.NVarChar(200), value: dedupeKey } },
        tx
      );
      if (existing.recordset[0]) return mapNotification(existing.recordset[0]);
    }
    throw err;
  }

  const created = await executeQuery(
    `SELECT TOP 1 * FROM dbo.Notifications WHERE id = @id`,
    { id: { type: sql.UniqueIdentifier, value: id } },
    tx
  );
  return mapNotification(created.recordset[0]);
};

const findNotifications = async ({ recipientTeam = null, readFilter = 'ALL', q = '', page = 1, limit = 10 }) => {
  const scopeWhere = new SqlWhereBuilder();
  if (recipientTeam) {
    scopeWhere.addClause('recipient_team = @recipientTeam', {
      recipientTeam: { type: sql.NVarChar(32), value: recipientTeam },
    });
  }

  const dataWhere = new SqlWhereBuilder([...scopeWhere.clauses]);
  Object.assign(dataWhere.params, scopeWhere.params);

  if (readFilter === 'UNREAD') {
    dataWhere.addClause('[read] = 0');
  } else if (readFilter === 'READ') {
    dataWhere.addClause('[read] = 1');
  }

  if (q && String(q).trim()) {
    dataWhere.addLikeSearch(
      [
        'title',
        'message',
        'item_name',
        'part_number',
        'mpn',
        'barcode',
        'po_number',
        'request_id',
        'transaction_id',
        'transfer_id',
        'supplier_name',
        'supplier_location',
        'destination_team_label',
        'cancellation_reason',
        'created_by_team_label',
        'recipient_team_label',
        'remarks',
      ],
      q
    );
  }

  const unreadWhere = new SqlWhereBuilder([...scopeWhere.clauses, '[read] = 0']);
  Object.assign(unreadWhere.params, scopeWhere.params);

  const offset = (page - 1) * limit;
  const listSql = `
    SELECT * FROM dbo.Notifications
    ${dataWhere.toSql()}
    ORDER BY created_at DESC, id DESC
    OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
  `;
  const countSql = `SELECT COUNT(1) AS cnt FROM dbo.Notifications ${dataWhere.toSql()}`;
  const unreadSql = `SELECT COUNT(1) AS cnt FROM dbo.Notifications ${unreadWhere.toSql()}`;

  const [listRes, countRes, unreadRes] = await Promise.all([
    executeQuery(listSql, {
      ...dataWhere.params,
      offset: { type: sql.Int, value: offset },
      limit: { type: sql.Int, value: limit },
    }),
    executeQuery(countSql, dataWhere.params),
    executeQuery(unreadSql, unreadWhere.params),
  ]);

  return {
    notifications: listRes.recordset.map(mapNotification),
    totalItems: Number(countRes.recordset[0]?.cnt || 0),
    unreadCount: Number(unreadRes.recordset[0]?.cnt || 0),
  };
};

const findById = async (id) => {
  if (!isValidUuid(String(id || ''))) return null;
  const res = await executeQuery(
    `SELECT TOP 1 * FROM dbo.Notifications WHERE id = @id`,
    { id: { type: sql.UniqueIdentifier, value: String(id).trim() } }
  );
  return mapNotification(res.recordset[0]);
};

const markAsRead = async (id, userId) => {
  const now = new Date();
  await executeQuery(
    `UPDATE dbo.Notifications
     SET [read] = 1, read_at = @now, read_by = @userId, updated_at = @now
     WHERE id = @id AND [read] = 0`,
    {
      id: { type: sql.UniqueIdentifier, value: id },
      userId: { type: sql.UniqueIdentifier, value: userId || null },
      now: { type: sql.DateTime2(3), value: now },
    }
  );
  return findById(id);
};

const countUnread = async (recipientTeam = null) => {
  const where = recipientTeam ? 'WHERE recipient_team = @recipientTeam AND [read] = 0' : 'WHERE [read] = 0';
  const params = recipientTeam ? { recipientTeam: { type: sql.NVarChar(32), value: recipientTeam } } : {};
  const res = await executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.Notifications ${where}`, params);
  return Number(res.recordset[0]?.cnt || 0);
};

const markAllAsRead = async (recipientTeam = null, userId = null) => {
  const now = new Date();
  const where = recipientTeam ? 'WHERE recipient_team = @recipientTeam AND [read] = 0' : 'WHERE [read] = 0';
  await executeQuery(
    `UPDATE dbo.Notifications
     SET [read] = 1, read_at = @now, read_by = @userId, updated_at = @now
     ${where}`,
    {
      ...(recipientTeam ? { recipientTeam: { type: sql.NVarChar(32), value: recipientTeam } } : {}),
      userId: { type: sql.UniqueIdentifier, value: userId || null },
      now: { type: sql.DateTime2(3), value: now },
    }
  );
};

module.exports = {
  pruneExpiredReadNotifications,
  createOrUpsertNotification,
  findNotifications,
  findById,
  markAsRead,
  countUnread,
  markAllAsRead,
};
