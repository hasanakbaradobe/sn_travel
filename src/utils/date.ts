/**
 * Local-timezone date formatting utilities.
 * Prevents off-by-one-day bugs caused by UTC `.toISOString().split('T')[0]` in non-UTC timezones.
 */

export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysLocal(days: number, from: Date = new Date()): string {
  const next = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  return getLocalDateString(next);
}

export const MALAYSIA_TIMEZONE = 'Asia/Kuala_Lumpur';

/**
 * Parses timestamps from MySQL (`YYYY-MM-DD HH:mm:ss` stored in UTC) or ISO strings
 * reliably as UTC before converting to display timezones.
 */
export function parseServerTimestamp(value: string | Date): Date {
  if (value instanceof Date) return value;
  const raw = String(value || '').trim();
  if (!raw) return new Date();
  // MySQL DATETIME/TIMESTAMP string without timezone offset -> treat as UTC
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw)) {
    return new Date(raw.replace(' ', 'T') + 'Z');
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw)) {
    return new Date(raw + 'Z');
  }
  return new Date(raw);
}

export function formatMalaysiaTime(value: string | Date): string {
  const date = parseServerTimestamp(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-MY', {
    timeZone: MALAYSIA_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatMalaysiaDateTime(value: string | Date): string {
  const date = parseServerTimestamp(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-MY', {
    timeZone: MALAYSIA_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}
