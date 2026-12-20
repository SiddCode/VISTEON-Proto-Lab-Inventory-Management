const IST_TIMEZONE = 'Asia/Kolkata';

const istDateFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TIMEZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const istTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const istYmdFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Authoritative current server timestamp (UTC instant).
 */
const getAuthoritativeServerNow = () => new Date();

/**
 * Returns today's calendar date string (YYYY-MM-DD) in Indian Standard Time (Asia/Kolkata).
 */
const getTodayISTDateString = (referenceDate = new Date()) => {
  const d = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  return istYmdFormatter.format(Number.isNaN(d.getTime()) ? new Date() : d);
};

/**
 * Returns a Date representing today's IST calendar date anchored at 12:00:00 UTC.
 * Anchoring at noon UTC ensures both SQL DATE storage and Asia/Kolkata formatting
 * resolve to the exact same IST calendar date without UTC-midnight off-by-one drift.
 */
const getAuthoritativeISTCalendarDate = (referenceDate = new Date()) => {
  const [year, month, day] = getTodayISTDateString(referenceDate).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
};

const formatDateIST = (dateVal) => {
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '—';
  return istDateFormatter.format(d);
};

const formatIstParts = (dateVal) => {
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) {
    return { issuedAtUtc: null, issueDateIst: '—', issueTimeIst: '—', issueDateTimeIst: '—' };
  }
  const issueDateIst = istDateFormatter.format(d);
  const issueTimeIst = `${istTimeFormatter.format(d).toUpperCase()} IST`;
  return {
    issuedAtUtc: d.toISOString(),
    issueDateIst,
    issueTimeIst,
    issueDateTimeIst: `${issueDateIst}, ${issueTimeIst}`,
  };
};

const formatIstDateTime = (dateVal) => {
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return 'N/A';
  const datePart = istDateFormatter.format(d);
  const timePart = `${istTimeFormatter.format(d).toUpperCase()} IST`;
  return `${datePart}, ${timePart}`;
};

module.exports = {
  IST_TIMEZONE,
  getAuthoritativeServerNow,
  getTodayISTDateString,
  getAuthoritativeISTCalendarDate,
  formatDateIST,
  formatIstParts,
  formatIstDateTime,
};
