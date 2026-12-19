const IST_TIMEZONE = 'Asia/Kolkata';

const parseValidDate = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Formats a UTC Date / ISO timestamp once into Indian Standard Time (Asia/Kolkata).
 * Never applies a second offset conversion.
 */
export const formatDateTimeIST = (value, { includeSeconds = true } = {}) => {
  const date = parseValidDate(value);
  if (!date) return '—';
  return `${date.toLocaleString('en-IN', {
    timeZone: IST_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  })} IST`;
};

export const formatDateIST = (value) => {
  const date = parseValidDate(value);
  if (!date) return '—';
  return date.toLocaleDateString('en-IN', {
    timeZone: IST_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export const formatTimeIST = (value, { includeSeconds = true } = {}) => {
  const date = parseValidDate(value);
  if (!date) return '—';
  return `${date.toLocaleTimeString('en-IN', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  })} IST`;
};

/**
 * Returns today's calendar date (YYYY-MM-DD) in Indian Standard Time (Asia/Kolkata).
 */
export const getTodayISTDateInput = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

/**
 * Converts a UTC Date / ISO timestamp into YYYY-MM-DD in Asia/Kolkata for read-only date inputs.
 */
export const formatISTDateInput = (value) => {
  const date = parseValidDate(value);
  if (!date) return getTodayISTDateInput();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
};
