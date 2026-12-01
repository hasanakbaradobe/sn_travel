import { HotelBooking, HotelStaySegment, HotelBookingGuest } from '../types';

export interface HotelPaymentStep {
  amount: number;
  rawSegment: string;
  note?: string;
}

export interface ParsedHotelPrice {
  raw: string;
  cleanExpression: string | null;
  total: number | null;
  steps: HotelPaymentStep[];
  hasMultiplePayments: boolean;
}

/**
 * Parses a hotel price string that may contain '+' separated payments
 * (e.g. "200 + 100 + 50" or "200 + 100 (2 nights ext)")
 * and calculates the total amount paid and individual payment steps.
 */
export function parseHotelPriceInput(input: string | number | null | undefined): ParsedHotelPrice {
  if (input === null || input === undefined) {
    return {
      raw: '',
      cleanExpression: null,
      total: null,
      steps: [],
      hasMultiplePayments: false,
    };
  }

  const raw = String(input);
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      raw,
      cleanExpression: null,
      total: null,
      steps: [],
      hasMultiplePayments: false,
    };
  }

  // Split by '+' to trace each individual payment
  const segments = trimmed.split('+');
  const steps: HotelPaymentStep[] = [];

  for (const seg of segments) {
    const cleanSeg = seg.trim();
    if (!cleanSeg) continue;
    // Match the first number in this segment (supports decimals like 150.50 or comma-formatted 1,200)
    const normalizedSeg = cleanSeg.replace(/,/g, '');
    const match = normalizedSeg.match(/-?\d+(\.\d+)?/);
    if (match) {
      const amount = parseFloat(match[0]);
      if (!isNaN(amount)) {
        // Extract any optional note after the number
        const remainder = cleanSeg.replace(match[0], '').trim().replace(/^\(|\)$/g, '').trim();
        steps.push({
          amount: Math.round(amount * 100) / 100,
          rawSegment: cleanSeg,
          note: remainder || undefined,
        });
      }
    }
  }

  if (steps.length === 0) {
    return {
      raw,
      cleanExpression: trimmed,
      total: null,
      steps: [],
      hasMultiplePayments: false,
    };
  }

  const sum = steps.reduce((acc, s) => acc + s.amount, 0);
  const total = Math.round(sum * 100) / 100;
  const cleanExpression = steps.map((s) => s.rawSegment).join(' + ');

  return {
    raw,
    cleanExpression,
    total,
    steps,
    hasMultiplePayments: steps.length > 1 || trimmed.includes('+'),
  };
}

/**
 * Returns the editable price string for a HotelBooking, preferring price_details
 * (which preserves the "200 + 100" history) and falling back to total_price.
 */
export function getBookingPriceString(booking?: Partial<HotelBooking> | null): string {
  if (!booking) return '';
  if (booking.price_details && String(booking.price_details).trim()) {
    return String(booking.price_details).trim();
  }
  if (booking.total_price !== null && booking.total_price !== undefined) {
    return String(booking.total_price);
  }
  return '';
}

export function calculateStayNights(checkIn: string, checkOut: string): number {
  if (!checkIn || !checkOut) return 0;
  const diff = new Date(checkOut).getTime() - new Date(checkIn).getTime();
  const days = Math.round(diff / (1000 * 60 * 60 * 24));
  return days >= 0 ? days : 0;
}

/**
 * Returns normalized chronological hotel stay segments for a booking card.
 * Always returns at least 1 segment representing the booking's stay.
 */
export function getBookingStaySegments(booking?: Partial<HotelBooking> | null): HotelStaySegment[] {
  if (!booking) return [];
  let raw: any[] = [];
  if (booking.stay_segments) {
    if (Array.isArray(booking.stay_segments)) {
      raw = booking.stay_segments;
    } else if (typeof booking.stay_segments === 'string') {
      try {
        const parsed = JSON.parse(booking.stay_segments);
        if (Array.isArray(parsed)) raw = parsed;
      } catch {
        raw = [];
      }
    }
  }

  const valid = raw
    .filter((s) => s && s.hotel_id && s.check_in_date && s.check_out_date)
    .map((s, idx) => ({
      id: s.id ? String(s.id) : `seg-${booking.id || 0}-${idx + 1}`,
      hotel_id: Number(s.hotel_id),
      hotel_name: s.hotel_name || booking.hotel_name || 'Hotel',
      hotel_city: s.hotel_city ?? booking.hotel_city ?? null,
      room_type_id: s.room_type_id ? Number(s.room_type_id) : null,
      room_type_name: s.room_type_name || null,
      check_in_date: String(s.check_in_date).slice(0, 10),
      check_out_date: String(s.check_out_date).slice(0, 10),
      price: s.price ? String(s.price).trim() : null,
      note: s.note ? String(s.note).trim() : null,
    }))
    .sort((a, b) => {
      const cmp = a.check_in_date.localeCompare(b.check_in_date);
      return cmp !== 0 ? cmp : a.check_out_date.localeCompare(b.check_out_date);
    });

  if (valid.length > 0) return valid;

  return [
    {
      id: `seg-${booking.id || 0}-1`,
      hotel_id: Number(booking.hotel_id || 0),
      hotel_name: booking.hotel_name || 'Hotel',
      hotel_city: booking.hotel_city || null,
      room_type_id: booking.room_type_id || null,
      room_type_name: booking.room_type_name || null,
      check_in_date: String(booking.check_in_date || '').slice(0, 10),
      check_out_date: String(booking.check_out_date || '').slice(0, 10),
      price: null,
      note: null,
    },
  ];
}

export type SegmentTimingState = 'past' | 'current' | 'upcoming';

export function getSegmentTimingState(
  seg: HotelStaySegment,
  todayStr: string,
  isLastSegment: boolean
): SegmentTimingState {
  if (seg.check_out_date < todayStr || (!isLastSegment && seg.check_out_date === todayStr)) {
    return 'past';
  }
  if (seg.check_in_date <= todayStr && seg.check_out_date >= todayStr) {
    return 'current';
  }
  return 'upcoming';
}

/**
 * Returns all clients (primary + additional room-sharing clients) assigned to a hotel booking room.
 */
export function getBookingGuests(booking?: Partial<HotelBooking> | null): HotelBookingGuest[] {
  if (!booking) return [];
  if (Array.isArray(booking.guests) && booking.guests.length > 0) {
    return booking.guests;
  }
  if (!booking.client_id) return [];
  return [
    {
      client_id: booking.client_id,
      client_name: booking.client_name || 'Client',
      client_code: booking.client_code || '',
      passport_number: booking.passport_number || '',
      client_photo_url: booking.client_photo_url || null,
      is_primary: true,
    },
  ];
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats an ISO YYYY-MM-DD date string into a clean, scannable format like "30 Nov" or "30 Nov 2026".
 */
export function formatHotelDateShort(dateStr: string | null | undefined, includeYear: boolean = false): string {
  if (!dateStr) return '—';
  const clean = String(dateStr).slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return clean;
  const [y, m, d] = parts;
  const monthName = SHORT_MONTHS[m - 1] || '';
  if (!monthName) return clean;
  const dayStr = String(d).padStart(2, '0');
  return includeYear ? `${dayStr} ${monthName} ${y}` : `${dayStr} ${monthName}`;
}

export function addDaysToHotelDate(dateStr: string, days: number): string {
  if (!dateStr) return '';
  const clean = String(dateStr).slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return clean;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export type CheckoutCountdownTone =
  | 'today'
  | 'tomorrow'
  | 'overdue'
  | 'soon'
  | 'active'
  | 'upcoming'
  | 'done'
  | 'cancelled';

export interface CheckoutCountdownInfo {
  label: string;
  shortLabel: string;
  tone: CheckoutCountdownTone;
  daysUntilCheckout: number;
}

/**
 * Computes operator-friendly urgency & countdown telemetry for a hotel booking.
 */
export function getCheckoutCountdownInfo(
  checkInDate: string,
  checkOutDate: string,
  todayStr: string,
  status: string
): CheckoutCountdownInfo {
  if (status === 'Cancelled') {
    return { label: 'Cancelled', shortLabel: 'Cancelled', tone: 'cancelled', daysUntilCheckout: 0 };
  }
  if (status === 'Checked Out') {
    return { label: 'Checked Out', shortLabel: 'Checked Out', tone: 'done', daysUntilCheckout: 0 };
  }

  const cleanIn = String(checkInDate || '').slice(0, 10);
  const cleanOut = String(checkOutDate || '').slice(0, 10);
  const cleanToday = String(todayStr || '').slice(0, 10);

  const daysUntilCheckout = calculateStayNights(cleanToday, cleanOut);
  const isPastCheckout = cleanOut < cleanToday;

  if (isPastCheckout) {
    const overdueDays = calculateStayNights(cleanOut, cleanToday);
    return {
      label: `Overdue by ${overdueDays} ${overdueDays === 1 ? 'day' : 'days'}`,
      shortLabel: `${overdueDays}d Overdue`,
      tone: 'overdue',
      daysUntilCheckout: -overdueDays,
    };
  }

  if (cleanOut === cleanToday) {
    return {
      label: 'Checks Out Today',
      shortLabel: 'Due Today',
      tone: 'today',
      daysUntilCheckout: 0,
    };
  }

  if (daysUntilCheckout === 1) {
    return {
      label: 'Checks Out Tomorrow',
      shortLabel: 'Tomorrow (1d)',
      tone: 'tomorrow',
      daysUntilCheckout: 1,
    };
  }

  if (cleanIn > cleanToday) {
    const daysUntilCheckIn = calculateStayNights(cleanToday, cleanIn);
    return {
      label: daysUntilCheckIn === 1 ? 'Arrives Tomorrow' : `Arrives in ${daysUntilCheckIn}d`,
      shortLabel: `In ${daysUntilCheckIn}d`,
      tone: 'upcoming',
      daysUntilCheckout,
    };
  }

  if (daysUntilCheckout <= 3) {
    return {
      label: `${daysUntilCheckout} days left`,
      shortLabel: `${daysUntilCheckout}d left`,
      tone: 'soon',
      daysUntilCheckout,
    };
  }

  return {
    label: `${daysUntilCheckout} days remaining`,
    shortLabel: `${daysUntilCheckout}d left`,
    tone: 'active',
    daysUntilCheckout,
  };
}
