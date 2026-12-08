/**
 * Flight Departure & Arrival Date/Time Utilities for "Upcoming" Visa Applications.
 * Embeds and parses optional flight departure/arrival schedules inside application notes
 * while keeping user remarks clean and synchronizing the Arrival Date as the Upcoming Client Date.
 */

export interface FlightScheduleData {
  departureDate: string;
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  cleanNotes: string;
  hasFlightInfo: boolean;
}

const FLIGHT_TAG_REGEX = /\[FLIGHT_DEP:([^|\]]*)(?:\|([^\]]*))?\][\s]*|\[FLIGHT_ARR:([^|\]]*)(?:\|([^\]]*))?\][\s]*/gi;
const SINGLE_DEP_REGEX = /\[FLIGHT_DEP:([^|\]]*)(?:\|([^\]]*))?\]/i;
const SINGLE_ARR_REGEX = /\[FLIGHT_ARR:([^|\]]*)(?:\|([^\]]*))?\]/i;

export function stripFlightScheduleTags(notes: string | null | undefined): string {
  if (!notes) return '';
  return String(notes).replace(FLIGHT_TAG_REGEX, '').trim();
}

export function parseFlightSchedule(
  notes: string | null | undefined,
  fallbackArrivalDate?: string | null
): FlightScheduleData {
  const raw = String(notes || '');
  const depMatch = raw.match(SINGLE_DEP_REGEX);
  const arrMatch = raw.match(SINGLE_ARR_REGEX);
  const hasExplicitTags = Boolean(depMatch || arrMatch);

  const departureDate = depMatch?.[1]?.trim() || '';
  const departureTime = depMatch?.[2]?.trim() || '';

  let arrivalDate = arrMatch?.[1]?.trim() || '';
  const arrivalTime = arrMatch?.[2]?.trim() || '';

  if (!hasExplicitTags && !arrivalDate && fallbackArrivalDate) {
    arrivalDate = String(fallbackArrivalDate).slice(0, 10);
  }

  const cleanNotes = stripFlightScheduleTags(raw);
  const hasFlightInfo = Boolean(departureDate || arrivalDate);

  return {
    departureDate,
    departureTime,
    arrivalDate,
    arrivalTime,
    cleanNotes,
    hasFlightInfo,
  };
}

export function buildNotesWithFlightSchedule(
  cleanNotes: string,
  schedule?: {
    departureDate?: string;
    departureTime?: string;
    arrivalDate?: string;
    arrivalTime?: string;
  } | null
): string {
  const baseNotes = stripFlightScheduleTags(cleanNotes);
  if (!schedule) return baseNotes;

  const depDate = (schedule.departureDate || '').trim();
  const depTime = (schedule.departureTime || '').trim();
  const arrDate = (schedule.arrivalDate || '').trim();
  const arrTime = (schedule.arrivalTime || '').trim();

  if (!depDate && !arrDate) {
    return baseNotes;
  }

  const tags: string[] = [];
  if (depDate) {
    tags.push(`[FLIGHT_DEP:${depDate}${depTime ? `|${depTime}` : ''}]`);
  }
  if (arrDate) {
    tags.push(`[FLIGHT_ARR:${arrDate}${arrTime ? `|${arrTime}` : ''}]`);
  }

  return [tags.join(''), baseNotes].filter(Boolean).join(' ').trim();
}

export function formatFlightDate(dateStr?: string): string {
  const cleanDate = (dateStr || '').trim().slice(0, 10);
  if (!cleanDate) return '';

  const parts = cleanDate.split('-');
  if (parts.length === 3) {
    const year = Number(parts[0]);
    const month = Number(parts[1]) - 1;
    const day = Number(parts[2]);
    const d = new Date(year, month, day);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    }
  }
  return cleanDate;
}

/**
 * Formats time strictly in 24-hour format (HH:mm, e.g. "09:05" or "18:30").
 */
export function formatFlightTime24(timeStr?: string): string {
  const cleanTime = (timeStr || '').trim();
  if (!cleanTime) return '';

  // Handle cases if AM/PM was ever passed or standard HH:mm
  const ampmMatch = cleanTime.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (ampmMatch) {
    let h = Number(ampmMatch[1]);
    const m = Number(ampmMatch[2]);
    const period = ampmMatch[3].toUpperCase();
    if (period === 'PM' && h < 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  const [hStr, mStr] = cleanTime.split(':');
  const hNum = Number(hStr);
  const mNum = Number(mStr);
  if (!Number.isNaN(hNum) && !Number.isNaN(mNum)) {
    const paddedHour = String(hNum).padStart(2, '0');
    const paddedMin = String(mNum).padStart(2, '0');
    return `${paddedHour}:${paddedMin}`;
  }

  return cleanTime;
}

export function formatFlightDateTime(dateStr?: string, timeStr?: string): string {
  const formattedDate = formatFlightDate(dateStr);
  if (!formattedDate) return '';

  const formattedTime = formatFlightTime24(timeStr);
  if (!formattedTime) return formattedDate;

  return `${formattedDate} • ${formattedTime}`;
}
