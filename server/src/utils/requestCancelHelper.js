const { ROLE_TO_TEAM, REQUEST_STATUSES } = require('../config/constants');

const istDateFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const istTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const formatIstDateTime = (dateVal) => {
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return 'N/A';
  const datePart = istDateFormatter.format(d);
  const timePart = `${istTimeFormatter.format(d).toUpperCase()} IST`;
  return `${datePart}, ${timePart}`;
};

/**
 * Builds consistent FLA notification metadata and message for a cancelled request
 * across both MongoDB and DEMO modes.
 */
const buildCancellationNotificationData = ({
  requestDoc,
  actorUser,
  userTeam,
  cancellationReason = '',
  cancelledAt = new Date(),
}) => {
  const items = Array.isArray(requestDoc.items) ? requestDoc.items : [];
  const cancelledItems = items.filter((it) => it.status === REQUEST_STATUSES.CANCELLED);
  const summarySource = cancelledItems.length > 0 ? cancelledItems : items;

  const partSummary =
    summarySource.length > 0
      ? summarySource
          .map((it) => `${it.partNumber}${it.mpn ? ` (${it.mpn})` : ''} ×${it.requestedQuantity || 0}`)
          .join(', ')
      : `${requestDoc.partNumber || 'Component'}${requestDoc.mpn ? ` (${requestDoc.mpn})` : ''} ×${requestDoc.requestedQuantity || 0}`;

  const totalCancelledQty =
    summarySource.length > 0
      ? summarySource.reduce((sum, it) => sum + (Number(it.requestedQuantity) || 0), 0)
      : Number(requestDoc.requestedQuantity) || 0;

  const firstItem = summarySource[0] || requestDoc;
  const cleanReason = String(cancellationReason || '').trim();
  const istTimestamp = formatIstDateTime(cancelledAt);
  const reqTeam = requestDoc.requestingTeam || userTeam || ROLE_TO_TEAM[actorUser?.role] || 'WIP Team';
  const actorLabel =
    actorUser?.role === 'ADMIN' && reqTeam !== 'ADMIN'
      ? `ADMIN (on behalf of ${reqTeam})`
      : reqTeam;

  const reasonText = cleanReason ? `Reason: "${cleanReason}"` : 'Reason: Not specified';

  const message = `${actorLabel} cancelled request ${requestDoc.requestId} for ${partSummary} (Total Qty: ${totalCancelledQty}). ${reasonText}. Cancelled at ${istTimestamp}.`;

  const inventoryRecordSummary = {
    _id: firstItem.inventoryRecord || requestDoc.inventoryRecord || null,
    partNumber:
      summarySource.length > 1
        ? summarySource.map((it) => it.partNumber).filter(Boolean).join(', ')
        : firstItem.partNumber || requestDoc.partNumber || '',
    mpn: summarySource.length > 1 ? 'Multiple' : firstItem.mpn || requestDoc.mpn || '',
    trackingId: summarySource.length > 1 ? 'Multiple' : firstItem.trackingId || requestDoc.trackingId || '',
    barcode: summarySource.length === 1 ? firstItem.barcode || requestDoc.barcode || '' : '',
    program: summarySource.length === 1 ? firstItem.program || requestDoc.program || '' : requestDoc.program || '',
    poNumber: '',
    remarks: partSummary,
  };

  return {
    inventoryRecordSummary,
    totalCancelledQty,
    cleanReason,
    title: `Request Cancelled (${requestDoc.requestId})`,
    message,
    dedupeKey: `REQ_CANCELLED_${requestDoc._id}_${requestDoc.requestId}`,
    sourceTeamKey: actorUser?.role || 'WIP_PROTO',
    requestingTeam: reqTeam,
  };
};

module.exports = {
  formatIstDateTime,
  buildCancellationNotificationData,
};
