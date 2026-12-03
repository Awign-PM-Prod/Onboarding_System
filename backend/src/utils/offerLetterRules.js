/**
 * Pure offer-letter rules: placeholder catalogue, values, CTC, send gates,
 * change detection, content hash and signability.
 * Spec: docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md §6.4, §7.1, §8, §10.1
 */
import { createHash } from 'node:crypto';
import { solveSalaryFromNetPay } from './salaryCalculator.js';
import { kycUnverifiedDocs } from './kycNameMismatch.js';

export const OFFER_LETTER_VALIDITY_MS = 24 * 60 * 60 * 1000;
export const SIGNATURE_PNG_MAX_BYTES = 300 * 1024;

export const OFFER_LETTER_PLACEHOLDERS = [
  { name: 'letter_date', required: false, mayBeEmpty: false, description: 'Date the letter is sent (e.g. 23-November-2026)' },
  { name: 'salutation', required: false, mayBeEmpty: true, description: 'Mr. / Ms. from Aadhaar gender' },
  { name: 'employee_name', required: true, mayBeEmpty: false, description: 'Employee name as on Aadhaar' },
  { name: 'designation', required: false, mayBeEmpty: false, description: 'Designation' },
  { name: 'city', required: false, mayBeEmpty: false, description: 'City from the onboarding form' },
  { name: 'date_of_joining', required: false, mayBeEmpty: false, description: 'Date of joining' },
  { name: 'contract_end_date', required: false, mayBeEmpty: false, description: 'Client contract end date, or "Open-ended"' },
  { name: 'contract_tenure', required: false, mayBeEmpty: false, description: '"<DOJ> to <end date>" or "<DOJ> onwards"' },
  { name: 'client_name', required: false, mayBeEmpty: false, description: 'Client legal entity name' },
  { name: 'annual_ctc', required: true, mayBeEmpty: false, description: 'Annual CTC, e.g. 254568.00' },
  { name: 'monthly_ctc', required: false, mayBeEmpty: false, description: 'Monthly CTC, e.g. 21214' },
  { name: 'employee_signature', required: true, mayBeEmpty: true, description: "Employee's e-signature image (filled at signing)" },
  { name: 'signed_date', required: false, mayBeEmpty: true, description: 'Date the employee signed (filled at signing)' }
];

const PLACEHOLDER_BY_NAME = new Map(OFFER_LETTER_PLACEHOLDERS.map((p) => [p.name, p]));

/** Fixed values for Super Admin template previews. */
export const SAMPLE_OFFER_LETTER_VALUES = Object.freeze({
  letter_date: '23-November-2026',
  salutation: 'Mr.',
  employee_name: 'Amit Das',
  designation: 'BDE',
  city: 'Chanchal',
  date_of_joining: '23-November-2026',
  contract_end_date: '31-July-2027',
  contract_tenure: '23-November-2026 to 31-July-2027',
  client_name: 'NYKAA E- RETAIL LIMITED',
  annual_ctc: '254568.00',
  monthly_ctc: '21214',
  employee_signature: '',
  signed_date: ''
});

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function str(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

/** `23-November-2026`. Date-only strings are formatted as-is; timestamps are converted to IST first. */
export function formatLetterDate(input) {
  if (typeof input === 'string') {
    const m = DATE_ONLY.exec(input.trim());
    if (m) return `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1]}`;
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'long', year: 'numeric' })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return `${parts.day}-${parts.month}-${parts.year}`;
}

export function salutationFromGender(gender) {
  const g = str(gender).toUpperCase();
  if (g === 'M' || g === 'MALE') return 'Mr.';
  if (g === 'F' || g === 'FEMALE') return 'Ms.';
  return '';
}

/** Annual/monthly CTC for the letter: entered CTC as-is, or calculated from monthly Net Pay. */
export function computeLetterCtc({ employee, client, minWage }) {
  const payType = str(employee?.pay_type).toUpperCase();
  const value = Number(employee?.ctc_value);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, error: 'Salary is not set for this employee' };
  }
  if (payType === 'CTC') {
    const period = str(employee?.ctc_type).toUpperCase();
    if (period !== 'MONTHLY' && period !== 'ANNUAL') {
      return { ok: false, error: 'CTC period (monthly/annual) is not set for this employee' };
    }
    const ctcAnnual = period === 'MONTHLY' ? value * 12 : value;
    const ctcMonthly = period === 'MONTHLY' ? value : Math.round(value / 12);
    return { ok: true, ctcAnnual, ctcMonthly, source: 'ENTERED', breakdown: null, inputs: { ctcValue: value, ctcType: period } };
  }
  if (payType === 'NET_PAY') {
    if (minWage === null || minWage === undefined || !Number.isFinite(Number(minWage))) {
      return {
        ok: false,
        error: `Minimum wage not configured for ${str(employee?.state) || 'this state'} — needed to calculate CTC from Net Pay`
      };
    }
    const inputs = {
      netPayMonthly: Math.round(value),
      minWage: Number(minWage),
      gratuityApplicable: client?.gratuity_applicable === true,
      insuranceMonthly: client?.insurance_applicable === true ? Math.max(0, Math.round(Number(client?.insurance_amount) || 0)) : 0
    };
    const solved = solveSalaryFromNetPay({
      netPay: inputs.netPayMonthly,
      minWage: inputs.minWage,
      gratuityApplicable: inputs.gratuityApplicable,
      insuranceMonthly: inputs.insuranceMonthly
    });
    if (!solved.ok) return { ok: false, error: solved.error };
    return {
      ok: true,
      ctcAnnual: solved.breakdown.ctc * 12,
      ctcMonthly: solved.breakdown.ctc,
      source: 'CALCULATED',
      breakdown: solved.breakdown,
      inputs
    };
  }
  return { ok: false, error: 'Pay type is not set for this employee' };
}

export function buildOfferLetterValues({ employee, form, client, ctc, now }) {
  const doj = str(employee?.date_of_joining) ? formatLetterDate(str(employee.date_of_joining)) : '';
  const openEnded = client?.open_ended_contract === true || !str(client?.contract_end_date);
  const end = openEnded ? '' : formatLetterDate(str(client.contract_end_date));
  let tenure = '';
  if (doj) tenure = openEnded ? `${doj} onwards` : `${doj} to ${end}`;
  const annual = Number(ctc?.ctcAnnual);
  const monthly = Number(ctc?.ctcMonthly);
  return {
    letter_date: formatLetterDate(now),
    salutation: salutationFromGender(form?.aad_gender),
    employee_name: str(form?.aad_name),
    designation: str(employee?.designation),
    city: str(form?.pd_city),
    date_of_joining: doj,
    contract_end_date: openEnded ? 'Open-ended' : end,
    contract_tenure: tenure,
    client_name: str(client?.entity),
    annual_ctc: Number.isFinite(annual) ? annual.toFixed(2) : '',
    monthly_ctc: Number.isFinite(monthly) ? String(Math.round(monthly)) : '',
    employee_signature: '',
    signed_date: ''
  };
}

/** Placeholders used by the template whose value is empty (and must not be). */
export function findMissingValues(values, templatePlaceholders) {
  return (templatePlaceholders ?? []).filter((name) => {
    const def = PLACEHOLDER_BY_NAME.get(name);
    if (def?.mayBeEmpty) return false;
    return !str(values?.[name]);
  });
}

export function checkSendGates({ employee, form, activeTemplate }) {
  const problems = [];
  const approved =
    str(form?.review_status).toUpperCase() === 'APPROVED' &&
    str(form?.payroll_review_status).toUpperCase() === 'PAYROLL_APPROVED';
  if (!approved) problems.push('Form must be approved by PM and PL first');
  if (str(employee?.onboarding_status).toUpperCase() === 'EXITED') problems.push('Employee has exited');
  if (!activeTemplate) problems.push('No offer letter template uploaded yet');
  if (!str(employee?.email)) problems.push('Employee email is missing');
  if (form && kycUnverifiedDocs(form).length > 0) problems.push('KYC name mismatch is not resolved');
  return problems;
}

/** Stored with each letter; compared on listing to flag "Details changed since sent". */
export function changeDetectionInputs({ employee, form, client }) {
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    pay_type: str(employee?.pay_type).toUpperCase(),
    ctc_value: num(employee?.ctc_value),
    ctc_type: str(employee?.ctc_type).toUpperCase(),
    designation: str(employee?.designation),
    date_of_joining: str(employee?.date_of_joining),
    aad_name: str(form?.aad_name),
    aad_gender: str(form?.aad_gender).toUpperCase(),
    pd_city: str(form?.pd_city),
    client_entity: str(client?.entity),
    contract_end_date: str(client?.contract_end_date),
    open_ended_contract: client?.open_ended_contract === true,
    gratuity_applicable: client?.gratuity_applicable === true,
    insurance_applicable: client?.insurance_applicable === true,
    insurance_amount: client?.insurance_applicable === true ? num(client?.insurance_amount) : null
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function detailsChanged(stored, current) {
  if (!stored || !current) return false;
  return canonicalJson(stored) !== canonicalJson(current);
}

export function contentHash({ templateId, values }) {
  return createHash('sha256').update(canonicalJson({ templateId, values })).digest('hex');
}

export function letterState(letter, now) {
  if (!letter || letter.status === 'SUPERSEDED') return 'NONE';
  if (letter.status === 'SIGNED') return 'SIGNED';
  const expires = new Date(letter.expires_at).getTime();
  return Number.isFinite(expires) && now.getTime() >= expires ? 'EXPIRED' : 'SENT';
}

export function assertSignable(letter, now) {
  const state = letterState(letter, now);
  if (state === 'NONE') return 'No offer letter to sign';
  if (state === 'SIGNED') return 'This offer letter is already signed';
  if (state === 'EXPIRED') return 'This offer has expired. Please contact your Program Manager.';
  return null;
}

const PNG_PREFIX = 'data:image/png;base64,';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function parseSignaturePng(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX)) {
    return { ok: false, error: 'Signature must be a PNG image' };
  }
  const b64 = dataUrl.slice(PNG_PREFIX.length);
  if (b64.length > Math.ceil((SIGNATURE_PNG_MAX_BYTES * 4) / 3) + 4) {
    return { ok: false, error: 'Signature image is too large' };
  }
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0) return { ok: false, error: 'Signature is empty' };
  if (buffer.length > SIGNATURE_PNG_MAX_BYTES) return { ok: false, error: 'Signature image is too large' };
  if (buffer.length < PNG_MAGIC.length || !buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return { ok: false, error: 'Signature must be a PNG image' };
  }
  return { ok: true, buffer };
}

/**
 * Check and consume an e-sign OTP synchronously (no await between check and delete), so two
 * concurrent sign requests can never both pass. A wrong guess keeps the OTP; expiry removes it.
 * @param {Map<string, { otp: string, expires: number, letterId: string }>} store
 */
export function consumeSignOtp(store, key, otpIn, now = Date.now()) {
  const entry = store.get(key);
  if (!entry || now > entry.expires) {
    store.delete(key);
    return { ok: false, error: 'OTP expired or not found. Request a new OTP.' };
  }
  if (entry.otp !== otpIn) return { ok: false, error: 'Invalid OTP' };
  store.delete(key);
  return { ok: true, letterId: entry.letterId };
}

export function maskMobile(mobile) {
  const digits = str(mobile).replace(/\D/g, '');
  if (!digits) return '';
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}
