import { ClientProfileDetails, CustomField } from '../types';

export interface EmailTemplateVariable {
  key: string;
  token: string;
  label: string;
  group: 'client' | 'visa' | 'custom';
  sampleValue: string;
}

export const EMAIL_TEMPLATE_CATEGORIES = [
  'General',
  'Visa Update',
  'Documents',
  'Collection',
  'Hotel',
  'Billing',
] as const;

export const STANDARD_EMAIL_VARIABLES: EmailTemplateVariable[] = [
  // Client Details
  { key: 'client_name', token: '{{client_name}}', label: 'Client Name', group: 'client', sampleValue: 'Muhammad Ali' },
  { key: 'passport_number', token: '{{passport_number}}', label: 'Passport Number', group: 'client', sampleValue: 'A98765432' },
  { key: 'client_id', token: '{{client_id}}', label: 'Client ID', group: 'client', sampleValue: 'CL-000105' },
  { key: 'country', token: '{{country}}', label: 'Nationality / Country', group: 'client', sampleValue: 'Malaysia' },
  { key: 'phone', token: '{{phone}}', label: 'Phone', group: 'client', sampleValue: '+60 12 345 6789' },
  { key: 'whatsapp', token: '{{whatsapp}}', label: 'WhatsApp', group: 'client', sampleValue: '+60 12 345 6789' },
  { key: 'email', token: '{{email}}', label: 'Email', group: 'client', sampleValue: 'client@example.com' },
  { key: 'date_of_birth', token: '{{date_of_birth}}', label: 'Date of Birth', group: 'client', sampleValue: '1990-05-15' },
  { key: 'address', token: '{{address}}', label: 'Address', group: 'client', sampleValue: 'Kuala Lumpur, Malaysia' },
  { key: 'occupation', token: '{{occupation}}', label: 'Occupation', group: 'client', sampleValue: 'Business Director' },

  // Visa, Hotel & Agency Details
  { key: 'application_id', token: '{{application_id}}', label: 'Application ID', group: 'visa', sampleValue: 'APP-000210' },
  { key: 'visa_type', token: '{{visa_type}}', label: 'Visa Category', group: 'visa', sampleValue: 'M Visa (Business)' },
  { key: 'visa_status', token: '{{visa_status}}', label: 'Visa Status', group: 'visa', sampleValue: 'Pending Collection' },
  { key: 'delivery_date', token: '{{delivery_date}}', label: 'Collection / Delivery Date', group: 'visa', sampleValue: '2026-12-22' },
  { key: 'hotel_name', token: '{{hotel_name}}', label: 'Hotel Name', group: 'visa', sampleValue: 'Empire Bukit Bintang' },
  { key: 'hotel_checkin', token: '{{hotel_checkin}}', label: 'Hotel Check-In', group: 'visa', sampleValue: '2026-12-18' },
  { key: 'hotel_checkout', token: '{{hotel_checkout}}', label: 'Hotel Check-Out', group: 'visa', sampleValue: '2026-12-23' },
  { key: 'today_date', token: '{{today_date}}', label: "Today's Date", group: 'visa', sampleValue: new Date().toISOString().slice(0, 10) },
  { key: 'company_name', token: '{{company_name}}', label: 'Agency Name', group: 'visa', sampleValue: 'SN Travels Agency' },
];

export function buildCustomFieldVariables(customFields: CustomField[] = []): EmailTemplateVariable[] {
  return customFields
    .filter((f) => f.is_active === 1)
    .map((f) => ({
      key: `custom.${f.field_name}`,
      token: `{{custom.${f.field_name}}}`,
      label: f.field_label,
      group: 'custom' as const,
      sampleValue: `[${f.field_label}]`,
    }));
}

export function getAllEmailVariables(customFields: CustomField[] = []): EmailTemplateVariable[] {
  return [...STANDARD_EMAIL_VARIABLES, ...buildCustomFieldVariables(customFields)];
}

function formatReadableDate(val?: string | null): string {
  if (!val) return '';
  const clean = String(val).slice(0, 10);
  return clean;
}

export interface RenderedTemplateResult {
  text: string;
  missingFields: string[];
}

/**
 * Replaces dynamic {{variable}} placeholders with real client profile values.
 * Pure plain-text substitution — safe for display in textareas/JSX without HTML injection.
 */
export function renderEmailTemplateForClient(
  templateText: string,
  client: ClientProfileDetails,
  companyName: string = 'SN Travels Agency'
): RenderedTemplateResult {
  if (!templateText) return { text: '', missingFields: [] };

  const activeApp =
    (client.applications || []).find((a) => a.status !== 'Returned' && a.status !== 'Rejected') ||
    (client.applications || [])[0] ||
    null;

  const activeHotel =
    (client.hotel_bookings || []).find((h) => h.status === 'Confirmed' || h.status === 'Checked In') ||
    (client.hotel_bookings || [])[0] ||
    null;

  const valueMap: Record<string, { value: string; label: string }> = {
    client_name: { value: client.full_name || '', label: 'Client Name' },
    passport_number: { value: client.passport_number || '', label: 'Passport Number' },
    client_id: { value: client.client_id || '', label: 'Client ID' },
    country: { value: client.country || '', label: 'Nationality / Country' },
    phone: { value: client.phone || '', label: 'Phone' },
    whatsapp: { value: client.whatsapp || client.phone || '', label: 'WhatsApp' },
    email: { value: client.email || '', label: 'Email' },
    date_of_birth: { value: formatReadableDate(client.date_of_birth), label: 'Date of Birth' },
    address: { value: client.address || '', label: 'Address' },
    occupation: { value: client.occupation || '', label: 'Occupation' },
    application_id: { value: activeApp?.application_id || '', label: 'Application ID' },
    visa_type: { value: activeApp?.visa_type_name || '', label: 'Visa Category' },
    visa_status: { value: activeApp?.status || '', label: 'Visa Status' },
    delivery_date: { value: formatReadableDate(activeApp?.delivery_date), label: 'Collection / Delivery Date' },
    hotel_name: { value: activeHotel?.hotel_name || '', label: 'Hotel Name' },
    hotel_checkin: { value: formatReadableDate(activeHotel?.check_in_date), label: 'Hotel Check-In' },
    hotel_checkout: { value: formatReadableDate(activeHotel?.check_out_date), label: 'Hotel Check-Out' },
    today_date: { value: new Date().toISOString().slice(0, 10), label: "Today's Date" },
    company_name: { value: companyName || 'SN Travels Agency', label: 'Agency Name' },
  };

  for (const cv of client.custom_values || []) {
    if (cv.field_name) {
      valueMap[`custom.${cv.field_name.toLowerCase()}`] = {
        value: cv.field_value || '',
        label: cv.field_label || cv.field_name,
      };
    }
  }

  const missingSet = new Set<string>();

  const rendered = templateText.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, rawKey) => {
    const key = String(rawKey).toLowerCase();
    const entry = valueMap[key];
    if (!entry) {
      // Check if it's a custom field token whose value wasn't saved for this client yet
      if (key.startsWith('custom.')) {
        const pretty = key.slice(7).replace(/_/g, ' ');
        missingSet.add(pretty);
        return '';
      }
      return match;
    }
    if (!entry.value.trim()) {
      missingSet.add(entry.label);
      return '';
    }
    return entry.value;
  });

  return {
    text: rendered,
    missingFields: Array.from(missingSet),
  };
}

/**
 * Renders a live preview using sample client data inside Settings.
 */
export function renderSampleEmailPreview(
  templateText: string,
  customFields: CustomField[] = [],
  companyName: string = 'SN Travels Agency'
): string {
  if (!templateText) return '';
  const vars = getAllEmailVariables(customFields);
  const sampleMap: Record<string, string> = {};
  for (const v of vars) {
    sampleMap[v.key.toLowerCase()] = v.key === 'company_name' ? companyName : v.sampleValue;
  }

  return templateText.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, rawKey) => {
    const key = String(rawKey).toLowerCase();
    return sampleMap[key] !== undefined ? sampleMap[key] : match;
  });
}

/**
 * Builds a sanitized mailto: URL safe against header/control-character injection.
 */
export function buildSafeMailtoHref(
  recipientEmail: string | null | undefined,
  subject: string,
  body: string
): string {
  const cleanEmail = String(recipientEmail || '')
    .replace(/[\r\n\s]/g, '')
    .trim();
  const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);
  const target = isValidEmail ? encodeURIComponent(cleanEmail) : '';
  const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim();
  // Keep mailto body under conservative URL limit (~1800 chars encoded) to avoid client truncation errors
  const trimmedBody = body.length > 1500 ? `${body.slice(0, 1500)}\n...` : body;
  const params = new URLSearchParams();
  if (cleanSubject) params.set('subject', cleanSubject);
  if (trimmedBody) params.set('body', trimmedBody);
  // URLSearchParams uses '+' for spaces; mailto clients expect '%20'
  const query = params.toString().replace(/\+/g, '%20');
  return `mailto:${target}${query ? `?${query}` : ''}`;
}

/**
 * Builds a sanitized WhatsApp share link with prefilled personalized message text.
 */
export function buildSafeWhatsAppHref(
  phone: string | null | undefined,
  body: string
): string | null {
  if (!phone) return null;
  const digits = String(phone).replace(/[^\d]/g, '');
  if (digits.length < 6) return null;
  const trimmedBody = body.length > 2000 ? `${body.slice(0, 2000)}\n...` : body;
  return `https://wa.me/${digits}?text=${encodeURIComponent(trimmedBody)}`;
}
