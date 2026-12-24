import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import UanWorkflowGuide from '../components/UanWorkflowGuide';
import { api } from '../lib/api';
import { aadhaarDigits, aadhaarNumberError, formatAadhaarInput, hasAadhaarNumber } from '../lib/aadhaarNumber';
import {
  clientRequiresStatutoryCompliance,
  isStatutoryOnboardingField
} from '../lib/clientType';

const MOBILE_DIGITS_REGEX = /\D/g;
const TEN_DIGIT_REGEX = /^\d{10}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TWELVE_DIGIT_REGEX = /^\d{12}$/;
const SIX_DIGIT_REGEX = /^\d{6}$/;

const MARITAL_OPTIONS = ['Single', 'Married', 'Divorced', 'Widowed'];
const RELATION_OPTIONS = [
  'Father',
  'Mother',
  'Spouse',
  'Husband',
  'Wife',
  'Brother',
  'Sister',
  'Son',
  'Daughter',
  'Friend',
  'Other',
];
const DRIVING_OPTIONS = ['Yes', 'No'];
const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
const DRIVING_LICENSE_MAX_BYTES = UPLOAD_MAX_BYTES;
const QUALIFICATION_MAX_BYTES = UPLOAD_MAX_BYTES;
const KYC_IMAGE_MAX_BYTES = UPLOAD_MAX_BYTES;
const KYC_IMAGE_HINT = 'Only JPG, JPEG, PNG, WEBP · max 5MB upload · stored optimized to ~150 KB';
const BP_MAX_BYTES = UPLOAD_MAX_BYTES;
const PAN_NUMBER_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_CODE_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCOUNT_NUMBER_REGEX = /^[0-9]{9,18}$/;
const PLACEHOLDER_ACCOUNT_REGEX = /^0+$/;
const PLACEHOLDER_IFSC_REGEX = /^[A-Z]{4}0{7}$/;
const PINCODE_REGEX = /^[0-9]{6}$/;

const HIGHEST_QUALIFICATION_OPTIONS = [
  '10th Pass',
  '12th Pass',
  'Diploma',
  'ITI',
  'Graduate',
  'Post Graduate',
  'Professional Degree',
  'Others',
];

function normalizeMobile(raw) {
  const digits = String(raw ?? '').replace(MOBILE_DIGITS_REGEX, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function normalizeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

function normalizeAadhaar(raw) {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 12);
}

function normalizeOtp(raw) {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 6);
}

function formatAadDob(isoDate) {
  if (!isoDate) return '—';
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return String(isoDate);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatAadGender(code) {
  const c = String(code ?? '').trim().toUpperCase();
  if (c === 'M') return 'Male';
  if (c === 'F') return 'Female';
  if (c === 'T' || c === 'X') return 'Other';
  return code || '—';
}

function aadhaarKycFromForm(form) {
  const mapped = {
    aad_profile_photo: String(form?.aad_profile_photo ?? ''),
    aad_name: String(form?.aad_name ?? ''),
    aad_care_of: String(form?.aad_care_of ?? ''),
    aad_dob: form?.aad_dob ?? null,
    aad_gender: String(form?.aad_gender ?? ''),
    aad_address: String(form?.aad_address ?? ''),
    aad_state: String(form?.aad_state ?? ''),
    aad_district: String(form?.aad_district ?? ''),
    aad_pincode: String(form?.aad_pincode ?? ''),
  };
  const hasDetails = Object.values(mapped).some((v) => (typeof v === 'string' ? v.trim() : Boolean(v)));
  return hasDetails ? mapped : null;
}

function ageFromIsoDob(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  const t = new Date();
  let a = t.getFullYear() - d.getFullYear();
  const m = t.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && t.getDate() < d.getDate())) a -= 1;
  return String(a);
}

function buildPersonalDraft(f) {
  const sameRaw = f.pd_current_address_same_as_aadhaar;
  const sameAsAadhaar =
    sameRaw === true || String(sameRaw).toLowerCase() === 'true'
      ? 'yes'
      : sameRaw === false || String(sameRaw).toLowerCase() === 'false'
        ? 'no'
        : '';
  return {
    email: f.email ?? '',
    pd_secondary_mobile: f.pd_secondary_mobile ? String(f.pd_secondary_mobile) : '',
    pd_alternate_number: f.pd_alternate_number ? String(f.pd_alternate_number) : '',
    pd_emergency_contact_name: f.pd_emergency_contact_name ?? '',
    pd_emergency_contact_relation: f.pd_emergency_contact_relation ?? '',
    pd_current_address_same_as_aadhaar: sameAsAadhaar,
    pd_current_address: f.pd_current_address ?? '',
    pd_current_state: f.pd_current_state ?? '',
    pd_current_city: f.pd_current_city ?? '',
    pd_current_pincode: f.pd_current_pincode ? String(f.pd_current_pincode).replace(/\D/g, '').slice(0, 6) : '',
    pd_father_name: f.pd_father_name ?? '',
    pd_mother_name: f.pd_mother_name ?? '',
    pd_spouse_name: f.pd_spouse_name ?? '',
    pd_marital_status: f.pd_marital_status ?? '',
    pd_driving_license: f.pd_driving_license ?? '',
  };
}

function spouseLabelForGender(code) {
  const c = String(code ?? '').trim().toUpperCase();
  if (c === 'F') return "Husband's Name";
  return "Spouse's Name";
}

function clientRequiresLicenseUpload(form) {
  return form?.require_license_upload !== false;
}

function clientRequiresQualificationCertificateUpload(form) {
  return form?.require_qualification_certificate_upload !== false;
}

function clientShowsStatutoryCompliance(form) {
  return clientRequiresStatutoryCompliance(form);
}

function cityFromJobForm(f) {
  return (f.pd_city ?? f.aad_district ?? '').trim() || '—';
}

function fieldClass(readOnly) {
  return readOnly
    ? 'box-border w-full max-w-full min-w-0 cursor-not-allowed rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-base text-slate-800 select-none sm:text-sm'
    : 'box-border w-full max-w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3.5 py-3 text-base text-slate-900 sm:text-sm';
}

/**
 * Custom dropdown — native <select> popups ignore CSS width and overflow the mobile form.
 * Menu is locked to the trigger width (left-0 right-0 / w-full).
 */
function FormSelect({
  id,
  value = '',
  onChange,
  options = [],
  placeholder = 'Select',
  disabled = false,
  allowEmpty = true,
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const autoId = useId();
  const fieldId = id || autoId;
  const listId = `${fieldId}-listbox`;

  const baseOptions = options.map((o) =>
    typeof o === 'string' ? { value: o, label: o } : { value: String(o.value), label: String(o.label ?? o.value) }
  );
  const current = String(value ?? '');
  const normalized =
    current && !baseOptions.some((o) => o.value === current)
      ? [...baseOptions, { value: current, label: current }]
      : baseOptions;

  const selected = normalized.find((o) => o.value === current);
  const display = selected?.label || placeholder;

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (next) => {
    onChange?.(next);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative w-full max-w-full min-w-0">
      <button
        type="button"
        id={fieldId}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={`${fieldClass(disabled)} flex items-center justify-between gap-2 text-left ${
          selected ? '' : 'text-slate-500'
        }`}
      >
        <span className="min-w-0 flex-1 truncate">{display}</span>
        <svg
          className={`h-4 w-4 shrink-0 text-slate-500 transition ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {open && !disabled && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 z-50 mt-1 max-h-56 w-full max-w-full overflow-y-auto overflow-x-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {allowEmpty && (
            <li role="option" aria-selected={!current}>
              <button
                type="button"
                className={`block w-full max-w-full truncate px-3.5 py-2.5 text-left text-sm ${
                  !current ? 'bg-indigo-50 font-medium text-indigo-900' : 'text-slate-500 hover:bg-slate-50'
                }`}
                onClick={() => pick('')}
              >
                {placeholder}
              </button>
            </li>
          )}
          {normalized.map((opt) => {
            const active = opt.value === current;
            return (
              <li key={opt.value} role="option" aria-selected={active}>
                <button
                  type="button"
                  className={`block w-full max-w-full truncate px-3.5 py-2.5 text-left text-sm ${
                    active ? 'bg-indigo-50 font-medium text-indigo-900' : 'text-slate-900 hover:bg-slate-50'
                  }`}
                  onClick={() => pick(opt.value)}
                >
                  {opt.label}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const NAV_BTN_PREV =
  'inline-flex w-full min-h-[48px] items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50';
const NAV_BTN_NEXT =
  'inline-flex w-full min-h-[48px] items-center justify-center gap-1 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60';
const NAV_BTN_SUBMIT =
  'inline-flex w-full min-h-[48px] items-center justify-center gap-1 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60';
const NAV_ROW = 'grid grid-cols-2 gap-3 border-t border-slate-200 pt-6';
const FORM_SHELL = 'mx-auto w-full max-w-3xl min-w-0 overflow-x-hidden px-4 py-5 sm:py-8';
const SECTION_DIVIDER = 'border-t border-slate-200 pt-6';
const FIELD_WRAP = 'min-w-0 max-w-full';

/** Lists incomplete required fields / OTP so Next can explain what is still pending. */
function FormPendingAlert({ pending, message }) {
  const items = Array.isArray(pending) ? pending.filter(Boolean) : [];
  if (items.length > 0) {
    return (
      <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800">
        <p className="font-semibold">Please complete the following before continuing:</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-rose-600">
      {message}
    </p>
  );
}

function fileNameFromStorageUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  try {
    const base = decodeURIComponent(new URL(raw).pathname.split('/').filter(Boolean).pop() || '');
    return base || '';
  } catch {
    const path = raw.split('?')[0];
    const base = path.split('/').filter(Boolean).pop() || '';
    try {
      return decodeURIComponent(base);
    } catch {
      return base;
    }
  }
}

function displayUploadedFileName(fileName, url) {
  const fromClient = String(fileName ?? '').trim();
  if (fromClient) return fromClient;
  const fromUrl = fileNameFromStorageUrl(url);
  if (fromUrl) return fromUrl;
  return 'Uploaded document';
}

function UploadedFileBanner({ href, fileName = '', onRemove, removing = false }) {
  if (!href) return null;
  const displayName = displayUploadedFileName(fileName, href);
  return (
    <div
      className="mt-3 flex items-center gap-3 rounded-xl border-2 border-emerald-200 bg-emerald-50 p-4"
      role="status"
    >
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-100">
        <IconCheckCircle className="h-6 w-6 text-emerald-600" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-emerald-900" title={displayName}>
          {displayName}
        </p>
        <p className="mt-0.5 text-xs text-emerald-700">Document uploaded</p>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 inline-block text-xs font-medium text-indigo-600 underline underline-offset-2 hover:text-indigo-800"
        >
          View
        </a>
      </div>
      {typeof onRemove === 'function' && (
        <button
          type="button"
          onClick={onRemove}
          disabled={removing}
          className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {removing ? 'Removing…' : 'Remove'}
        </button>
      )}
    </div>
  );
}

const FILE_INPUT_CLASS =
  'block w-full cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-indigo-700 hover:file:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60';

const FILE_INPUT_DASHED_CLASS =
  'mx-auto block max-w-full cursor-pointer text-sm text-slate-700 file:mr-2 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-4 file:py-2 file:text-sm file:font-semibold file:text-slate-700 hover:file:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60';

function DocUploadField({
  label,
  required = false,
  inputId,
  accept,
  uploading = false,
  uploadingLabel = 'Uploading…',
  error,
  hint,
  url,
  uploadedFileName = '',
  onRemove,
  removing = false,
  onChange,
  children,
}) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-slate-800" htmlFor={inputId}>
        {label}
        {required && <span className="text-rose-500"> *</span>}
      </label>
      {!url && !uploading && (
        <>
          <input
            id={inputId}
            type="file"
            accept={accept}
            onChange={onChange}
            className={`${FILE_INPUT_CLASS} ${error ? 'border-rose-500' : ''}`}
          />
          {hint && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
        </>
      )}
      {children}
      {uploading && <p className="mt-2 text-sm text-slate-600">{uploadingLabel}</p>}
      {error && <p className="mt-2 text-sm text-rose-600">{error}</p>}
      {url && !uploading && (
        <UploadedFileBanner
          href={url}
          fileName={uploadedFileName}
          onRemove={onRemove}
          removing={removing}
        />
      )}
    </div>
  );
}

function parseAdditionalCertificateUrls(form) {
  const v = form?.qual_additional_certificates_url;
  if (Array.isArray(v)) return v.filter((u) => typeof u === 'string' && u.trim()).map((u) => u.trim());
  if (typeof v === 'string' && v.trim()) {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? parseAdditionalCertificateUrls({ qual_additional_certificates_url: p }) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function isEmptyForCorrection(v) {
  if (v == null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x.trim()).length === 0;
  return false;
}

const STEP_ORDER = ['personal', 'qualification', 'kyc', 'photo'];

/** 12-digit Aadhaar number box shown before (and after a mismatch from) DigiLocker. */
function DigilockerAadhaarInput({ value, onChange, error }) {
  const showError = Boolean(error) && aadhaarDigits(value).length === 12;
  return (
    <div className="mb-4">
      <label htmlFor="digilocker-aadhaar-number" className="block text-sm font-medium text-slate-700">
        Aadhaar Number <span className="text-rose-600">*</span>
      </label>
      <input
        id="digilocker-aadhaar-number"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="XXXX XXXX XXXX"
        value={value}
        onChange={(e) => onChange(formatAadhaarInput(e.target.value))}
        className={`mt-1 w-full rounded-xl border px-3 py-3 text-base tracking-widest text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 ${
          showError ? 'border-rose-400' : 'border-slate-300'
        }`}
      />
      {showError && <p className="mt-1 text-xs text-rose-600">{error}</p>}
    </div>
  );
}
const STEP_PREFIX_RULES = {
  personal: ['email', 'pd_'],
  qualification: ['qual_'],
  kyc: ['kyc_'],
  photo: ['bp_']
};
const STEP_OPTIONAL_FIELDS = {
  personal: [],
  qualification: ['qual_additional_certificates_url'],
  kyc: [],
  photo: ['bp_esic_number', 'bp_police_verification_url']
};
const STEP_ALL_FIELDS = {
  personal: [
    'email',
    'pd_secondary_mobile',
    'pd_father_name',
    'pd_mother_name',
    'pd_spouse_name',
    'pd_emergency_contact_name',
    'pd_emergency_contact_relation',
    'pd_alternate_number',
    'pd_current_address_same_as_aadhaar',
    'pd_current_address',
    'pd_current_state',
    'pd_current_city',
    'pd_current_pincode',
    'pd_marital_status',
    'pd_driving_license',
    'pd_driving_license_url'
  ],
  qualification: [
    'qual_highest_qualification',
    'qual_highest_qualification_doc_url',
    'qual_education_certificate_url',
    'qual_additional_certificates_url'
  ],
  kyc: [
    'kyc_aadhar_front_url',
    'kyc_aadhar_back_url',
    'kyc_pan_number',
    'kyc_pan_card_url',
    'kyc_account_holder_name',
    'kyc_account_number',
    'kyc_ifsc_code',
    'kyc_bank_passbook_url'
  ],
  photo: [
    'bp_passport_photo_url',
    'bp_esic_number',
    'bp_pf_uan_number',
    'bp_pf_uan_face_auth_screenshot_url',
    'bp_police_verification_url',
    'bp_nominee_name',
    'bp_nominee_relation',
    'bp_nominee_mobile',
  ],
};

function isAllowedQualificationFile(file) {
  const m = String(file?.type || '').toLowerCase();
  if (m.startsWith('image/')) return true;
  if (m === 'application/pdf') return true;
  if (m === 'application/msword') return true;
  if (m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return true;
  const name = String(file?.name || '').toLowerCase();
  return /\.(pdf|doc|docx|jpe?g|png|gif|webp|heic|heif|bmp)$/.test(name);
}

function IconCheckCircle({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

function ContactVerificationField({
  label,
  required = false,
  value,
  onValueChange,
  verified,
  inputType = 'text',
  inputMode,
  maxLength,
  placeholder,
  hint,
  otp,
  onOtpChange,
  otpSent,
  onSendOtp,
  onVerifyOtp,
  sendingOtp,
  verifyingOtp,
  error,
  normalizeInput,
  showDemoOtpHint = false,
  otpSentHint = '',
}) {
  const displayValue = value ?? '';
  const normalizedValue = typeof normalizeInput === 'function' ? normalizeInput(displayValue) : String(displayValue).trim();
  const valueValid =
    inputType === 'email' ? EMAIL_REGEX.test(normalizedValue) : TEN_DIGIT_REGEX.test(normalizedValue);

  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-slate-700">
        {label} {required && <span className="text-rose-500">*</span>}
      </label>
      {hint && <p className="mb-2 text-xs text-slate-500">{hint}</p>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="relative min-w-0 flex-1">
          <input
            type={inputType}
            inputMode={inputMode}
            maxLength={maxLength}
            autoComplete={inputType === 'email' ? 'email' : 'tel'}
            className={`${fieldClass(false)} ${verified ? 'pr-11' : ''}`}
            placeholder={placeholder}
            value={displayValue}
            onChange={(e) => onValueChange(typeof normalizeInput === 'function' ? normalizeInput(e.target.value) : e.target.value)}
          />
          {verified && (
            <IconCheckCircle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-emerald-500" />
          )}
        </div>
        <button
          type="button"
          onClick={onSendOtp}
          disabled={!valueValid || sendingOtp || verified}
          className="min-h-[48px] shrink-0 rounded-lg border border-indigo-300 bg-indigo-50 px-4 py-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {sendingOtp ? 'Sending…' : verified ? 'Verified' : otpSent ? 'Resend OTP' : 'Send OTP'}
        </button>
      </div>
      {verified && (
        <div className="mt-2 flex items-center gap-2 text-sm font-medium text-emerald-700">
          <IconCheckCircle className="h-4 w-4 shrink-0 text-emerald-600" />
          Verified
        </div>
      )}
      {!verified && otpSent && (
        <div className="mt-4 space-y-3">
          <label className="block text-sm font-medium text-slate-700">Enter OTP</label>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoComplete="one-time-code"
              className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 text-center text-lg tracking-[0.25em] text-slate-900 tabular-nums sm:max-w-xs"
              placeholder="6-digit OTP"
              value={otp}
              onChange={(e) => onOtpChange(normalizeOtp(e.target.value))}
            />
            <button
              type="button"
              onClick={onVerifyOtp}
              disabled={!SIX_DIGIT_REGEX.test(otp) || verifyingOtp}
              className="min-h-[44px] rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {verifyingOtp ? 'Verifying…' : 'Verify OTP'}
            </button>
          </div>
          {otpSentHint ? (
            <p className="text-xs text-slate-500">{otpSentHint}</p>
          ) : showDemoOtpHint && import.meta.env.DEV ? (
            <p className="text-xs text-slate-500">In development, the demo OTP is 123123.</p>
          ) : null}
        </div>
      )}
      {error && <p className="mt-2 text-sm text-rose-600">{error}</p>}
    </div>
  );
}

function IconShield({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"
      />
    </svg>
  );
}

function IconArrowLeft({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
    </svg>
  );
}

function IconCamera({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.716-1.017H8.25a2.192 2.192 0 00-1.716 1.017l-.822 1.316a2.31 2.31 0 01-1.64 1.055z"
      />
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0zM18.75 10.5h.008v.008h-.008V10.5z"
      />
    </svg>
  );
}

function FormStepper({ currentStep }) {
  const steps = [
    { n: 1, label: 'Personal' },
    { n: 2, label: 'Qualification' },
    { n: 3, label: 'KYC' },
    { n: 4, label: 'Final Compliance Detail' },
  ];
  return (
    <nav className="mb-6" aria-label="Form progress">
      <ol className="flex w-full items-start">
        {steps.map((s, i) => {
          const done = currentStep > s.n;
          const active = currentStep === s.n;
          const lineDone = currentStep > s.n;
          return (
            <li key={s.n} className="relative flex min-w-0 flex-1 flex-col items-center">
              <div className="relative flex w-full items-center justify-center">
                {i > 0 && (
                  <span
                    className={`absolute right-1/2 left-0 top-1/2 h-0.5 -translate-y-1/2 ${
                      currentStep >= s.n ? 'bg-emerald-500' : 'bg-slate-200'
                    }`}
                    aria-hidden
                  />
                )}
                {i < steps.length - 1 && (
                  <span
                    className={`absolute left-1/2 right-0 top-1/2 h-0.5 -translate-y-1/2 ${
                      lineDone ? 'bg-emerald-500' : 'bg-slate-200'
                    }`}
                    aria-hidden
                  />
                )}
                <div
                  className={`relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold sm:h-10 sm:w-10 ${
                    done
                      ? 'bg-emerald-500 text-white'
                      : active
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  {done ? <IconCheckCircle className="h-5 w-5" /> : s.n}
                </div>
              </div>
              <span
                className={`mt-2 w-full px-0.5 text-center text-[9px] leading-tight break-words sm:text-xs ${
                  active ? 'font-semibold text-slate-900' : 'font-medium text-slate-500'
                }`}
              >
                {s.label}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-4 text-left text-xs text-slate-500 sm:text-sm">
        Step {currentStep} of 4 · {steps[currentStep - 1]?.label ?? ''}
      </p>
    </nav>
  );
}

function IconUser({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z"
      />
    </svg>
  );
}

function IconUploadCloud({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3.75 3.75 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z"
      />
    </svg>
  );
}

function IconDocument({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
      />
    </svg>
  );
}

function QualificationForm({ jobForm, mobile, employeeId, onPrevious, onSaveSuccess, correction }) {
  const requireQualificationCertificate = clientRequiresQualificationCertificateUpload(jobForm);
  const [highest, setHighest] = useState(() => jobForm.qual_highest_qualification ?? '');
  const [highestDocUrl, setHighestDocUrl] = useState(() => jobForm.qual_highest_qualification_doc_url ?? '');
  const [highestDocFileName, setHighestDocFileName] = useState(() =>
    fileNameFromStorageUrl(jobForm.qual_highest_qualification_doc_url ?? '')
  );
  const [eduUrl, setEduUrl] = useState(() => jobForm.qual_education_certificate_url ?? '');
  const [eduFileName, setEduFileName] = useState(() =>
    fileNameFromStorageUrl(jobForm.qual_education_certificate_url ?? '')
  );
  const [additionalUrls, setAdditionalUrls] = useState(() => parseAdditionalCertificateUrls(jobForm));
  const [additionalFileNames, setAdditionalFileNames] = useState(() =>
    parseAdditionalCertificateUrls(jobForm).map((u) => fileNameFromStorageUrl(u) || 'Certificate')
  );
  const [highestDocUploading, setHighestDocUploading] = useState(false);
  const [eduUploading, setEduUploading] = useState(false);
  const [addUploading, setAddUploading] = useState(false);
  const [highestDocRemoving, setHighestDocRemoving] = useState(false);
  const [eduRemoving, setEduRemoving] = useState(false);
  const [additionalRemoving, setAdditionalRemoving] = useState([]);
  const [highestDocError, setHighestDocError] = useState('');
  const [eduError, setEduError] = useState('');
  const [addError, setAddError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingRequirements, setPendingRequirements] = useState([]);
  useEffect(() => {
    const visible = correction?.active ? correction.visibleFields : null;
    setHighest(visible?.has('qual_highest_qualification') ? '' : (jobForm.qual_highest_qualification ?? ''));
    const nextHighestUrl = visible?.has('qual_highest_qualification_doc_url')
      ? ''
      : (jobForm.qual_highest_qualification_doc_url ?? '');
    setHighestDocUrl(nextHighestUrl);
    setHighestDocFileName(visible?.has('qual_highest_qualification_doc_url') ? '' : fileNameFromStorageUrl(nextHighestUrl));
    const nextEduUrl = visible?.has('qual_education_certificate_url') ? '' : (jobForm.qual_education_certificate_url ?? '');
    setEduUrl(nextEduUrl);
    setEduFileName(visible?.has('qual_education_certificate_url') ? '' : fileNameFromStorageUrl(nextEduUrl));
    const nextAdditional = visible?.has('qual_additional_certificates_url') ? [] : parseAdditionalCertificateUrls(jobForm);
    setAdditionalUrls(nextAdditional);
    setAdditionalFileNames(
      visible?.has('qual_additional_certificates_url')
        ? []
        : nextAdditional.map((u) => fileNameFromStorageUrl(u) || 'Certificate')
    );
    setHighestDocError('');
    setEduError('');
    setAddError('');
    setError('');
    setHighestDocRemoving(false);
    setEduRemoving(false);
    setAdditionalRemoving([]);
  }, [jobForm, correction]);

  const shouldShow = (field) => {
    if (field === 'qual_education_certificate_url' && !requireQualificationCertificate) return false;
    return !correction?.active || correction.visibleFields.has(field);
  };
  const isRequired = (field, fallbackRequired = false) => {
    if (field === 'qual_education_certificate_url' && !requireQualificationCertificate) return false;
    return correction?.active ? correction.requiredFields.has(field) : fallbackRequired;
  };
  const highestSelected = String(highest).trim();
  const effectiveHighestSelected = correction?.active
    ? (highestSelected || String(jobForm.qual_highest_qualification ?? '').trim())
    : highestSelected;
  const shouldShowHighestDoc = shouldShow('qual_highest_qualification_doc_url') && Boolean(effectiveHighestSelected);
  const canNext = (
    (!isRequired('qual_highest_qualification', true) || Boolean(String(highest).trim())) &&
    (!isRequired('qual_highest_qualification_doc_url', true) || Boolean(String(highestDocUrl).trim())) &&
    (!isRequired('qual_education_certificate_url', true) || Boolean(String(eduUrl).trim()))
  );

  const getPendingRequirements = () => {
    const pending = [];
    if (isRequired('qual_highest_qualification', true) && !String(highest).trim()) {
      pending.push('Highest qualification');
    }
    if (isRequired('qual_highest_qualification_doc_url', true) && !String(highestDocUrl).trim()) {
      pending.push('Highest qualification document upload');
    }
    if (isRequired('qual_education_certificate_url', true) && !String(eduUrl).trim()) {
      pending.push('Education certificate upload');
    }
    return pending;
  };

  const uploadIfValid = async (file, kind) => {
    if (!isAllowedQualificationFile(file)) {
      throw new Error('Use an image, PDF, or Word document (.doc / .docx).');
    }
    if (file.size > QUALIFICATION_MAX_BYTES) {
      throw new Error('File must be 5 MB or smaller.');
    }
    const { url } = await api.uploadQualificationCertificate({ mobile, employeeId, file, kind });
    return url ?? '';
  };

  const handleEducationFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEduError('');
    setEduUploading(true);
    try {
      const url = await uploadIfValid(file, 'iti_diploma_doc');
      setEduUrl(url);
      setEduFileName(file.name);
    } catch (err) {
      setEduError(err.message || 'Upload failed.');
    } finally {
      setEduUploading(false);
    }
  };

  const handleHighestDocFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setHighestDocError('');
    setHighestDocUploading(true);
    try {
      const url = await uploadIfValid(file, 'highest_qualification_doc');
      setHighestDocUrl(url);
      setHighestDocFileName(file.name);
    } catch (err) {
      setHighestDocError(err.message || 'Upload failed.');
    } finally {
      setHighestDocUploading(false);
    }
  };

  const handleAdditionalFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAddError('');
    setAddUploading(true);
    try {
      const url = await uploadIfValid(file, 'additional_doc');
      setAdditionalUrls((prev) => [...prev, url]);
      setAdditionalFileNames((prev) => [...prev, file.name]);
    } catch (err) {
      setAddError(err.message || 'Upload failed.');
    } finally {
      setAddUploading(false);
    }
  };

  const handleRemoveEducationFile = async () => {
    if (!eduUrl || eduRemoving) return;
    setEduError('');
    setEduRemoving(true);
    try {
      await api.deleteOnboardingDocument({
        mobile,
        employeeId,
        field: 'qual_education_certificate_url',
        url: eduUrl,
      });
      setEduUrl('');
      setEduFileName('');
    } catch (err) {
      setEduError(err.message || 'Could not remove file.');
    } finally {
      setEduRemoving(false);
    }
  };

  const handleRemoveHighestDocFile = async () => {
    if (!highestDocUrl || highestDocRemoving) return;
    setHighestDocError('');
    setHighestDocRemoving(true);
    try {
      await api.deleteOnboardingDocument({
        mobile,
        employeeId,
        field: 'qual_highest_qualification_doc_url',
        url: highestDocUrl,
      });
      setHighestDocUrl('');
      setHighestDocFileName('');
    } catch (err) {
      setHighestDocError(err.message || 'Could not remove file.');
    } finally {
      setHighestDocRemoving(false);
    }
  };

  const handleRemoveAdditionalFile = async (url, idx) => {
    if (!url) return;
    if (additionalRemoving.includes(url)) return;
    setAddError('');
    setAdditionalRemoving((prev) => [...prev, url]);
    try {
      await api.deleteOnboardingDocument({
        mobile,
        employeeId,
        field: 'qual_additional_certificates_url',
        url,
      });
      setAdditionalUrls((prev) => prev.filter((_, i) => i !== idx));
      setAdditionalFileNames((prev) => prev.filter((_, i) => i !== idx));
    } catch (err) {
      setAddError(err.message || 'Could not remove file.');
    } finally {
      setAdditionalRemoving((prev) => prev.filter((u) => u !== url));
    }
  };

  const handleNext = async () => {
    if (saving) return;
    const pending = getPendingRequirements();
    if (pending.length > 0) {
      setError('');
      setPendingRequirements(pending);
      return;
    }
    if (!canNext) return;
    setSaving(true);
    setError('');
    setPendingRequirements([]);
    try {
      const { form } = await api.patchJobAppForm({
        mobile,
        employee_id: employeeId || null,
        patch_step: 'qualification',
        qual_highest_qualification: String(highest).trim(),
        qual_highest_qualification_doc_url: String(highestDocUrl).trim(),
        qual_education_certificate_url: requireQualificationCertificate ? String(eduUrl).trim() : null,
        qual_additional_certificates_url: additionalUrls,
      });
      onSaveSuccess?.(form);
    } catch (err) {
      setPendingRequirements([]);
      setError(err.message || 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <FormStepper currentStep={2} />

      <div>
        <div className="flex items-center gap-2 text-slate-900">
          <IconDocument className="h-7 w-7 text-indigo-600" />
          <h2 className="text-xl font-bold sm:text-2xl">Qualification</h2>
        </div>
      </div>

      <div className="space-y-6">
        {shouldShow('qual_highest_qualification') && <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="qual-highest">
            Highest Qualification <span className="text-rose-500">*</span>
          </label>
          <FormSelect
            id="qual-highest"
            value={highest}
            placeholder="Select Highest Qualification"
            options={HIGHEST_QUALIFICATION_OPTIONS}
            onChange={(next) => {
              setHighest(next);
              setHighestDocUrl('');
              setHighestDocFileName('');
              setHighestDocError('');
            }}
          />
        </div>}

        {shouldShowHighestDoc && (
          <DocUploadField
            label={`Highest Qualification Certificate (${effectiveHighestSelected})`}
            required={isRequired('qual_highest_qualification_doc_url', true)}
            inputId="qual-highest-doc"
            accept="image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            uploading={highestDocUploading}
            error={highestDocError}
            hint="Max file size: 5MB. Supported: image, pdf, .docx"
            url={highestDocUrl}
            uploadedFileName={highestDocFileName}
            onRemove={handleRemoveHighestDocFile}
            removing={highestDocRemoving}
            onChange={handleHighestDocFile}
          />
        )}

        {shouldShow('qual_education_certificate_url') && (
          <DocUploadField
            label="ITI/Diploma Education Certificate"
            required={isRequired('qual_education_certificate_url', true)}
            inputId="qual-edu-cert"
            accept="image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            uploading={eduUploading}
            error={eduError}
            hint="Max file size: 5MB. Supported: image, pdf, .docx"
            url={eduUrl}
            uploadedFileName={eduFileName}
            onRemove={handleRemoveEducationFile}
            removing={eduRemoving}
            onChange={handleEducationFile}
          />
        )}

        {shouldShow('qual_additional_certificates_url') && <div className={SECTION_DIVIDER}>
          <label className="mb-1.5 block text-sm font-medium text-slate-700">Additional Certificates (Optional)</label>
          <div className="rounded-xl border-2 border-dashed border-slate-300 bg-white px-4 py-8 text-center">
            <IconUploadCloud className="mx-auto mb-3 h-8 w-8 text-slate-400" />
            <input
              type="file"
              accept="image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              disabled={addUploading}
              onChange={handleAdditionalFile}
              className={FILE_INPUT_DASHED_CLASS}
            />
            <p className="mt-2 text-xs text-slate-500">Max file size: 5MB. Supported: image, pdf, .docx</p>
          </div>
          {addUploading && <p className="mt-2 text-sm text-slate-600">Uploading…</p>}
          {addError && <p className="mt-2 text-sm text-rose-600">{addError}</p>}
          {additionalUrls.length > 0 && (
            <ul className="mt-3 space-y-2">
              {additionalUrls.map((u, idx) => (
                <li key={`${u}-${idx}`}>
                  <UploadedFileBanner
                    href={u}
                    fileName={additionalFileNames[idx] ?? fileNameFromStorageUrl(u)}
                    onRemove={() => handleRemoveAdditionalFile(u, idx)}
                    removing={additionalRemoving.includes(u)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>}
      </div>

      <FormPendingAlert pending={pendingRequirements} message={error} />

      <div className={NAV_ROW}>
        <button type="button" onClick={onPrevious} className={NAV_BTN_PREV}>
          <span aria-hidden>‹</span> Previous
        </button>
        <button type="button" disabled={saving} onClick={handleNext} className={NAV_BTN_NEXT}>
          {saving ? 'Saving…' : 'Next'} <span aria-hidden>›</span>
        </button>
      </div>
    </div>
  );
}

function isAllowedOcrImageFile(file) {
  const m = String(file?.type || '').toLowerCase();
  return m === 'image/jpeg' || m === 'image/jpg' || m === 'image/png' || m === 'image/webp';
}

/** Stored uploads keep an image extension (server re-encodes images to webp/jpg). */
function isImageFileName(nameOrUrl) {
  const safe = String(nameOrUrl ?? '').toLowerCase().split('#')[0].split('?')[0];
  return /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/.test(safe);
}

const PASSBOOK_PHOTO_REQUIRED_MSG =
  'Please upload a clear photo (JPG, PNG or WEBP) of your passbook front page or a cancelled cheque.';

function kycKindLabel(kind) {
  if (kind === 'aadhaar_front') return 'Aadhaar front';
  if (kind === 'aadhaar_back') return 'Aadhaar back';
  if (kind === 'pf_uan_face_auth') return 'PF UAN confirmation screenshot';
  return 'PAN';
}

function kycHintIsBlocking(hint) {
  return Boolean(hint?.blocking);
}

function kycHintTextClass(hint) {
  return hint?.tone === 'success' ? 'text-emerald-700' : 'text-rose-600';
}

function kycValidationHint(kind, validation) {
  const explicitWarnings = Array.isArray(validation?.warnings)
    ? validation.warnings.map((item) => String(item ?? '').trim()).filter(Boolean)
    : [];
  if (!validation?.checked) {
    return {
      tone: 'error',
      blocking: true,
      text:
        explicitWarnings[0] ||
        'Could not verify this document. Please upload a clear, correct image and try again.',
    };
  }

  const result = validation?.result ?? {};
  const docLabel = kycKindLabel(kind);
  if (result?.is_expected_kind === false) {
    return {
      tone: 'error',
      blocking: true,
      text: `This does not look like a ${docLabel} image. Please upload the correct image.`,
    };
  }

  if (kind === 'aadhaar_front' && result?.matches?.aadhaar_number_match === false) {
    return {
      tone: 'error',
      blocking: true,
      text: 'This does not seem to match the Aadhaar number added by you. Please upload the correct Aadhaar front.',
    };
  }
  if (kind === 'pan_card' && result?.matches?.pan_number_match === false) {
    return {
      tone: 'error',
      blocking: true,
      text: 'This does not seem to match the PAN number added by you. Please upload the correct PAN card.',
    };
  }
  if (kind === 'pf_uan_face_auth' && result?.matches?.uan_number_match === false) {
    return {
      tone: 'error',
      blocking: true,
      text: 'This does not seem to match the PF UAN number added by you. Please upload the correct screenshot.',
    };
  }
  if (kind === 'pf_uan_face_auth' && result?.matches?.uan_number_match !== true) {
    return {
      tone: 'error',
      blocking: true,
      text: 'Could not read a 12-digit UAN on this image. Please upload a clearer screenshot that shows your UAN.',
    };
  }

  if (result?.quality_ok === false) {
    return {
      tone: 'error',
      blocking: true,
      text: 'Image quality is too low. Please upload a clearer photo.',
    };
  }

  const modelWarnings = Array.isArray(result?.warnings)
    ? result.warnings.map((item) => String(item ?? '').trim()).filter(Boolean)
    : [];
  if (modelWarnings.length > 0) {
    return { tone: 'error', blocking: true, text: modelWarnings[0] };
  }

  if (kind === 'aadhaar_front') {
    return { tone: 'success', blocking: false, text: 'Aadhaar front verified.' };
  }
  if (kind === 'aadhaar_back') {
    return { tone: 'success', blocking: false, text: 'Aadhaar back verified.' };
  }
  if (kind === 'pan_card') {
    return { tone: 'success', blocking: false, text: 'PAN card verified.' };
  }
  if (kind === 'pf_uan_face_auth') {
    return { tone: 'success', blocking: false, text: 'PF UAN screenshot verified.' };
  }
  return { tone: 'success', blocking: false, text: `${docLabel} image looks correct.` };
}

function KycDocumentsForm({ jobForm, mobile, employeeId, onPrevious, onSaveSuccess, correction }) {
  const aadhaarVerified = Boolean(
    String(jobForm?.aadhaar_number ?? '').trim() || String(jobForm?.aad_name ?? '').trim()
  );

  const [aadhaarNumber, setAadhaarNumber] = useState(() => formatAadhaarInput(jobForm.aadhaar_number));
  const [aadhaarTouched, setAadhaarTouched] = useState(false);
  const [frontUrl, setFrontUrl] = useState(() => jobForm.kyc_aadhar_front_url ?? '');
  const [frontFileName, setFrontFileName] = useState(() => fileNameFromStorageUrl(jobForm.kyc_aadhar_front_url ?? ''));
  const [backUrl, setBackUrl] = useState(() => jobForm.kyc_aadhar_back_url ?? '');
  const [backFileName, setBackFileName] = useState(() => fileNameFromStorageUrl(jobForm.kyc_aadhar_back_url ?? ''));
  const [panCardUrl, setPanCardUrl] = useState(() => jobForm.kyc_pan_card_url ?? '');
  const [panCardFileName, setPanCardFileName] = useState(() => fileNameFromStorageUrl(jobForm.kyc_pan_card_url ?? ''));
  const [passbookUrl, setPassbookUrl] = useState(() => jobForm.kyc_bank_passbook_url ?? '');
  const [passbookFileName, setPassbookFileName] = useState(() => fileNameFromStorageUrl(jobForm.kyc_bank_passbook_url ?? ''));

  const [panNumber, setPanNumber] = useState(() =>
    String(jobForm.kyc_pan_number ?? '')
      .replace(/\s/g, '')
      .toUpperCase()
  );
  const [accountHolder, setAccountHolder] = useState(() => jobForm.kyc_account_holder_name ?? '');
  const [accountNumber, setAccountNumber] = useState(() =>
    String(jobForm.kyc_account_number ?? '').replace(/\s/g, '')
  );
  const [ifsc, setIfsc] = useState(() =>
    String(jobForm.kyc_ifsc_code ?? '')
      .replace(/\s/g, '')
      .toUpperCase()
  );

  const [frontUp, setFrontUp] = useState(false);
  const [backUp, setBackUp] = useState(false);
  const [panCardUp, setPanCardUp] = useState(false);
  const [passUp, setPassUp] = useState(false);
  const [frontRemoving, setFrontRemoving] = useState(false);
  const [backRemoving, setBackRemoving] = useState(false);
  const [panCardRemoving, setPanCardRemoving] = useState(false);
  const [passRemoving, setPassRemoving] = useState(false);
  const [frontErr, setFrontErr] = useState('');
  const [backErr, setBackErr] = useState('');
  const [panCardErr, setPanCardErr] = useState('');
  const [passErr, setPassErr] = useState('');
  const [frontHint, setFrontHint] = useState(null);
  const [backHint, setBackHint] = useState(null);
  const [panCardHint, setPanCardHint] = useState(null);

  const [panVerified, setPanVerified] = useState(false);
  // Bank exists but registered name differs from Aadhaar. Shown to the candidate
  // as plain "Verified"; only used to require a passbook photo (for PM OCR).
  // The mismatch itself is surfaced on the PM side only.
  const [bankNameMismatch, setBankNameMismatch] = useState(false);
  const [panVerifying, setPanVerifying] = useState(false);
  const [panVerifyMsg, setPanVerifyMsg] = useState('');
  const [bankVerified, setBankVerified] = useState(false);
  const [bankVerifying, setBankVerifying] = useState(false);
  const [bankVerifyMsg, setBankVerifyMsg] = useState('');
  const [bankBranchSummary, setBankBranchSummary] = useState(null);
  const [bankBranchConfirmed, setBankBranchConfirmed] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingRequirements, setPendingRequirements] = useState([]);

  useEffect(() => {
    const visible = correction?.active ? correction.visibleFields : null;
    setAadhaarNumber(formatAadhaarInput(jobForm.aadhaar_number));
    setAadhaarTouched(false);
    const nextFrontUrl = visible?.has('kyc_aadhar_front_url') ? '' : (jobForm.kyc_aadhar_front_url ?? '');
    setFrontUrl(nextFrontUrl);
    setFrontFileName(visible?.has('kyc_aadhar_front_url') ? '' : fileNameFromStorageUrl(nextFrontUrl));
    const nextBackUrl = visible?.has('kyc_aadhar_back_url') ? '' : (jobForm.kyc_aadhar_back_url ?? '');
    setBackUrl(nextBackUrl);
    setBackFileName(visible?.has('kyc_aadhar_back_url') ? '' : fileNameFromStorageUrl(nextBackUrl));
    const nextPanUrl = visible?.has('kyc_pan_card_url') ? '' : (jobForm.kyc_pan_card_url ?? '');
    setPanCardUrl(nextPanUrl);
    setPanCardFileName(visible?.has('kyc_pan_card_url') ? '' : fileNameFromStorageUrl(nextPanUrl));
    const nextPassbookUrl = visible?.has('kyc_bank_passbook_url') ? '' : (jobForm.kyc_bank_passbook_url ?? '');
    setPassbookUrl(nextPassbookUrl);
    setPassbookFileName(visible?.has('kyc_bank_passbook_url') ? '' : fileNameFromStorageUrl(nextPassbookUrl));
    setPanNumber(visible?.has('kyc_pan_number') ? '' : String(jobForm.kyc_pan_number ?? '').replace(/\s/g, '').toUpperCase());
    setAccountHolder(visible?.has('kyc_account_holder_name') ? '' : (jobForm.kyc_account_holder_name ?? ''));
    setAccountNumber(visible?.has('kyc_account_number') ? '' : String(jobForm.kyc_account_number ?? '').replace(/\s/g, ''));
    setIfsc(visible?.has('kyc_ifsc_code') ? '' : String(jobForm.kyc_ifsc_code ?? '').replace(/\s/g, '').toUpperCase());
    setFrontErr('');
    setBackErr('');
    setPanCardErr('');
    setPassErr('');
    setFrontHint(null);
    setBackHint(null);
    setPanCardHint(null);
    const panLoaded = visible?.has('kyc_pan_number')
      ? ''
      : String(jobForm.kyc_pan_number ?? '').replace(/\s/g, '').toUpperCase();
    const panFlagLoaded = !visible?.has('kyc_pan_verified') && jobForm?.kyc_pan_verified === true;
    setPanVerified(Boolean(panFlagLoaded || PAN_NUMBER_REGEX.test(panLoaded)));
    setPanVerifyMsg('');

    const hLoaded = visible?.has('kyc_account_holder_name') ? '' : String(jobForm.kyc_account_holder_name ?? '').trim();
    const acctLoaded = visible?.has('kyc_account_number') ? '' : String(jobForm.kyc_account_number ?? '').replace(/\s/g, '');
    const ifscLoaded = visible?.has('kyc_ifsc_code') ? '' : String(jobForm.kyc_ifsc_code ?? '').replace(/\s/g, '').toUpperCase();
    const bankFlagLoaded = !visible?.has('kyc_bank_verified') && jobForm?.kyc_bank_verified === true;
    const branchConfirmedLoaded = !visible?.has('kyc_bank_branch_confirmed') && jobForm?.kyc_bank_branch_confirmed === true;
    const placeholderBank =
      PLACEHOLDER_ACCOUNT_REGEX.test(acctLoaded) || PLACEHOLDER_IFSC_REGEX.test(ifscLoaded);
    const bankMismatchLoaded =
      !visible?.has('kyc_account_number') &&
      !visible?.has('kyc_ifsc_code') &&
      String(jobForm?.kyc_bank_verification_status ?? '').toUpperCase() === 'NAME_MISMATCH';
    setBankNameMismatch(Boolean(bankMismatchLoaded && !placeholderBank));
    setBankVerified(Boolean((bankFlagLoaded || bankMismatchLoaded) && !placeholderBank));
    setBankBranchConfirmed(
      Boolean((branchConfirmedLoaded || bankFlagLoaded || bankMismatchLoaded) && !placeholderBank)
    );
    setBankVerifyMsg('');
    const branchLoaded = !visible?.has('kyc_bank_ifsc_details')
      ? String(jobForm?.kyc_bank_ifsc_details ?? '').trim()
      : '';
    setBankBranchSummary(branchLoaded ? {
      bankName: '',
      branch: branchLoaded,
      state: ''
    } : null);
    setError('');
    setFrontRemoving(false);
    setBackRemoving(false);
    setPanCardRemoving(false);
    setPassRemoving(false);
  }, [jobForm, correction]);

  const aadhaarError = aadhaarNumberError(aadhaarNumber);

  const uploadKyc = async (kind, file) => {
    const { url } = await api.uploadKycDocument({ mobile, employeeId, file, kind });
    return url ?? '';
  };

  const validateKyc = async (kind, file) => {
    try {
      const validation = await api.validateKycDocument({
        mobile,
        employeeId,
        file,
        kind,
        aadhaarNumber: kind === 'aadhaar_front' ? aadhaarDigits(aadhaarNumber) : undefined,
      });
      return kycValidationHint(kind, validation);
    } catch {
      return {
        tone: 'error',
        blocking: true,
        text: 'Could not verify this document. Please upload a clear, correct image and try again.',
      };
    }
  };

  const acceptValidatedKycUpload = async ({ kind, file, setHint, setErr, setUrl, setFileName }) => {
    const hint = await validateKyc(kind, file);
    setHint(hint);
    if (kycHintIsBlocking(hint)) {
      setErr(hint.text);
      return false;
    }
    setUrl(await uploadKyc(kind, file));
    setFileName(file.name);
    return true;
  };

  const handleAadhaarFront = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (aadhaarError) {
      setAadhaarTouched(true);
      setFrontHint(null);
      setFrontErr('Please enter your Aadhaar number first, then upload the Aadhaar front image.');
      return;
    }
    if (!isAllowedOcrImageFile(file)) {
      setFrontHint(null);
      setFrontErr('Only JPG, JPEG, PNG, or WEBP images are allowed.');
      return;
    }
    if (file.size > KYC_IMAGE_MAX_BYTES) {
      setFrontHint(null);
      setFrontErr('File must be 5 MB or smaller.');
      return;
    }
    setFrontErr('');
    setFrontHint(null);
    setFrontUp(true);
    try {
      await acceptValidatedKycUpload({
        kind: 'aadhaar_front',
        file,
        setHint: setFrontHint,
        setErr: setFrontErr,
        setUrl: setFrontUrl,
        setFileName: setFrontFileName,
      });
    } catch (err) {
      setFrontErr(err.message || 'Upload failed.');
    } finally {
      setFrontUp(false);
    }
  };

  const handleAadhaarBack = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isAllowedOcrImageFile(file)) {
      setBackHint(null);
      setBackErr('Only JPG, JPEG, PNG, or WEBP images are allowed.');
      return;
    }
    if (file.size > KYC_IMAGE_MAX_BYTES) {
      setBackHint(null);
      setBackErr('File must be 5 MB or smaller.');
      return;
    }
    setBackErr('');
    setBackHint(null);
    setBackUp(true);
    try {
      await acceptValidatedKycUpload({
        kind: 'aadhaar_back',
        file,
        setHint: setBackHint,
        setErr: setBackErr,
        setUrl: setBackUrl,
        setFileName: setBackFileName,
      });
    } catch (err) {
      setBackErr(err.message || 'Upload failed.');
    } finally {
      setBackUp(false);
    }
  };

  const handlePanCard = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!panVerified || !PAN_NUMBER_REGEX.test(panNumber.trim())) {
      setPanCardHint(null);
      setPanCardErr('Please verify PAN number first, then upload PAN card image.');
      return;
    }
    if (!isAllowedOcrImageFile(file)) {
      setPanCardHint(null);
      setPanCardErr('Only JPG, JPEG, PNG, or WEBP images are allowed.');
      return;
    }
    if (file.size > KYC_IMAGE_MAX_BYTES) {
      setPanCardHint(null);
      setPanCardErr('File must be 5 MB or smaller.');
      return;
    }
    setPanCardErr('');
    setPanCardHint(null);
    setPanCardUp(true);
    try {
      await acceptValidatedKycUpload({
        kind: 'pan_card',
        file,
        setHint: setPanCardHint,
        setErr: setPanCardErr,
        setUrl: setPanCardUrl,
        setFileName: setPanCardFileName,
      });
    } catch (err) {
      setPanCardErr(err.message || 'Upload failed.');
    } finally {
      setPanCardUp(false);
    }
  };

  const handlePassbook = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isAllowedQualificationFile(file)) {
      setPassErr('Use an image, PDF, or Word document (.doc / .docx).');
      return;
    }
    if (bankNameMismatch && !isAllowedOcrImageFile(file)) {
      setPassErr(PASSBOOK_PHOTO_REQUIRED_MSG);
      return;
    }
    if (file.size > KYC_IMAGE_MAX_BYTES) {
      setPassErr('File must be 5 MB or smaller.');
      return;
    }
    setPassErr('');
    setPassUp(true);
    try {
      setPassbookUrl(await uploadKyc('bank_passbook', file));
      setPassbookFileName(file.name);
    } catch (err) {
      setPassErr(err.message || 'Upload failed.');
    } finally {
      setPassUp(false);
    }
  };

  const handleRemoveKycDocument = async ({ field, url, setUrl, setFileName, setErr, setRemoving, onRemoved }) => {
    if (!url) return;
    setErr?.('');
    setRemoving(true);
    try {
      await api.deleteOnboardingDocument({
        mobile,
        employeeId,
        field,
        url,
      });
      setUrl('');
      setFileName?.('');
      onRemoved?.();
    } catch (err) {
      setErr?.(err.message || 'Could not remove file.');
    } finally {
      setRemoving(false);
    }
  };

  const handleVerifyPan = () => {
    if (panVerifying) return;
    setPanVerifyMsg('');
    const p = panNumber.trim();
    if (!PAN_NUMBER_REGEX.test(p)) {
      setPanVerified(false);
      setPanVerifyMsg('Enter a valid PAN (e.g. ABCDE1234F).');
      return;
    }
    setPanVerifying(true);
    api
      .verifyPan({
        mobile,
        employeeId,
        panNumber: p,
      })
      .then((result) => {
        setPanNumber((result.pan_number ?? p).toUpperCase());
        setPanVerified(true);
        setPanVerifyMsg(
          result.manual_review
            ? result.warning ||
              'PAN saved for manual review. You can continue.'
            : ''
        );
      })
      .catch((err) => {
        setPanVerified(false);
        setPanVerifyMsg(err.message || 'PAN verification failed. Please check details and try again.');
      })
      .finally(() => {
        setPanVerifying(false);
      });
  };

  const handleVerifyBank = () => {
    if (bankVerifying) return;
    setBankVerifyMsg('');
    const h = String(accountHolder).trim();
    const acct = String(accountNumber).replace(/\s/g, '');
    const ifscNorm = String(ifsc)
      .replace(/\s/g, '')
      .toUpperCase();
    if (h.length < 2) {
      setBankVerified(false);
      setBankVerifyMsg('Enter the account holder name.');
      return;
    }
    if (!ACCOUNT_NUMBER_REGEX.test(acct) || PLACEHOLDER_ACCOUNT_REGEX.test(acct)) {
      setBankVerified(false);
      setBankVerifyMsg('Enter a valid account number (9–18 digits).');
      return;
    }
    if (!IFSC_CODE_REGEX.test(ifscNorm) || PLACEHOLDER_IFSC_REGEX.test(ifscNorm)) {
      setBankVerified(false);
      setBankVerifyMsg('Enter a valid IFSC (e.g. HDFC0001234).');
      return;
    }
    setBankVerifying(true);
    api
      .verifyBankAccount({
        mobile,
        employeeId,
        accountHolderName: h,
        accountNumber: acct,
        ifsc: ifscNorm,
      })
      .then((result) => {
        if (result?.name_mismatch) {
          setAccountHolder(result.account_holder_name ?? h);
          setAccountNumber(result.account_number ?? acct);
          setIfsc(result.ifsc ?? ifscNorm);
          setBankBranchSummary(null);
          setBankBranchConfirmed(true);
          setBankVerified(true);
          setBankNameMismatch(true);
          setBankVerifyMsg('');
          return;
        }
        setBankNameMismatch(false);
        if (!result?.verified || result.manual_review) {
          setBankVerified(false);
          setBankBranchSummary(null);
          setBankBranchConfirmed(false);
          setBankVerifyMsg(
            result?.warning ||
              'Bank account could not be verified. Please check details and try again.'
          );
          return;
        }
        setAccountHolder(result.account_holder_name ?? h);
        setAccountNumber(result.account_number ?? acct);
        setIfsc(result.ifsc ?? ifscNorm);
        const ifscDetails = result.ifsc_details ?? {};
        setBankBranchSummary({
          bankName: String(ifscDetails.bank_name ?? ifscDetails.bank ?? '').trim(),
          branch: String(ifscDetails.branch ?? '').trim(),
          state: String(ifscDetails.state ?? '').trim()
        });
        setBankBranchConfirmed(true);
        setBankVerified(true);
        setBankVerifyMsg('');
      })
      .catch((err) => {
        setBankVerified(false);
        setBankNameMismatch(false);
        setBankBranchSummary(null);
        setBankBranchConfirmed(false);
        setBankVerifyMsg(err.message || 'Bank verification failed. Please check details and try again.');
      })
      .finally(() => {
        setBankVerifying(false);
      });
  };

  const shouldShow = (field) => !correction?.active || correction.visibleFields.has(field);
  const isRequired = (field, fallbackRequired = false) =>
    correction?.active ? correction.requiredFields.has(field) : fallbackRequired;
  // The number is typed before DigiLocker now; here it is asked for only when it is still missing.
  const showAadhaarNumber = !hasAadhaarNumber(jobForm);
  const docsOk =
    (!showAadhaarNumber || !aadhaarError) &&
    (!isRequired('kyc_aadhar_front_url', true) || Boolean(String(frontUrl).trim())) &&
    (!isRequired('kyc_aadhar_back_url', true) || Boolean(String(backUrl).trim())) &&
    (!isRequired('kyc_pan_card_url', true) || Boolean(String(panCardUrl).trim())) &&
    (!isRequired('kyc_bank_passbook_url', true) || Boolean(String(passbookUrl).trim()));
  const panOk = !isRequired('kyc_pan_number', true) || (panVerified && PAN_NUMBER_REGEX.test(panNumber.trim()));
  const bankRequired =
    isRequired('kyc_account_holder_name', true) ||
    isRequired('kyc_account_number', true) ||
    isRequired('kyc_ifsc_code', true);
  const bankOk = !bankRequired || bankVerified;
  const bankFieldsVisible =
    shouldShow('kyc_account_holder_name') ||
    shouldShow('kyc_account_number') ||
    shouldShow('kyc_ifsc_code');
  const bankBranchOk = !bankFieldsVisible || !bankVerified || bankBranchConfirmed;
  const kycHintsOk =
    (!shouldShow('kyc_aadhar_front_url') || !kycHintIsBlocking(frontHint)) &&
    (!shouldShow('kyc_aadhar_back_url') || !kycHintIsBlocking(backHint)) &&
    (!shouldShow('kyc_pan_card_url') || !kycHintIsBlocking(panCardHint));
  const passbookPhotoNeeded =
    bankNameMismatch &&
    Boolean(String(passbookUrl).trim()) &&
    !isImageFileName(passbookUrl);
  const kycFieldErrorsOk =
    !passbookPhotoNeeded &&
    (!shouldShow('kyc_aadhar_front_url') || !frontErr) &&
    (!shouldShow('kyc_aadhar_back_url') || !backErr) &&
    (!shouldShow('kyc_pan_card_url') || !panCardErr) &&
    (!shouldShow('kyc_bank_passbook_url') || !passErr);
  const canNext = docsOk && panOk && bankOk && bankBranchOk && kycHintsOk && kycFieldErrorsOk;

  const getPendingRequirements = () => {
    const pending = [];
    if (showAadhaarNumber && aadhaarError) {
      pending.push('Valid 12-digit Aadhaar number');
    }
    if (isRequired('kyc_aadhar_front_url', true) && !String(frontUrl).trim()) {
      pending.push('Aadhaar front upload');
    } else if (shouldShow('kyc_aadhar_front_url') && (frontErr || kycHintIsBlocking(frontHint))) {
      pending.push('Valid Aadhaar front image (resolve warnings)');
    }
    if (isRequired('kyc_aadhar_back_url', true) && !String(backUrl).trim()) {
      pending.push('Aadhaar back upload');
    } else if (shouldShow('kyc_aadhar_back_url') && (backErr || kycHintIsBlocking(backHint))) {
      pending.push('Valid Aadhaar back image (resolve warnings)');
    }
    if (isRequired('kyc_pan_card_url', true) && !String(panCardUrl).trim()) {
      pending.push('PAN card upload');
    } else if (shouldShow('kyc_pan_card_url') && (panCardErr || kycHintIsBlocking(panCardHint))) {
      pending.push('Valid PAN card image (resolve warnings)');
    }
    if (isRequired('kyc_pan_number', true) && !(panVerified && PAN_NUMBER_REGEX.test(panNumber.trim()))) {
      pending.push(panNumber.trim() ? 'PAN number verification' : 'PAN number and verification');
    }
    if (bankRequired && !bankVerified) {
      pending.push('Bank account verification');
    }
    if (!bankBranchOk) {
      pending.push('Confirm bank branch details');
    }
    if (isRequired('kyc_bank_passbook_url', true) && !String(passbookUrl).trim()) {
      pending.push('Cheque / passbook / statement upload');
    } else if (shouldShow('kyc_bank_passbook_url') && passErr) {
      pending.push('Valid cheque / passbook / statement upload');
    } else if (passbookPhotoNeeded) {
      pending.push('Photo (JPG/PNG/WEBP) of passbook or cancelled cheque');
    }
    return pending;
  };

  const handleNext = async () => {
    if (saving) return;
    const pending = getPendingRequirements();
    if (pending.length > 0) {
      setError('');
      setPendingRequirements(pending);
      return;
    }
    if (!canNext) return;
    setSaving(true);
    setError('');
    setPendingRequirements([]);
    try {
      const { form } = await api.patchJobAppForm({
        mobile,
        employee_id: employeeId || null,
        patch_step: 'kyc',
        ...(showAadhaarNumber ? { aadhaar_number: aadhaarDigits(aadhaarNumber) } : {}),
        kyc_aadhar_front_url: String(frontUrl).trim(),
        kyc_aadhar_back_url: String(backUrl).trim(),
        kyc_pan_number: panNumber.trim(),
        kyc_pan_card_url: String(panCardUrl).trim(),
        kyc_account_holder_name: String(accountHolder).trim(),
        kyc_account_number: String(accountNumber).replace(/\s/g, ''),
        kyc_ifsc_code: String(ifsc)
          .replace(/\s/g, '')
          .toUpperCase(),
        kyc_bank_passbook_url: String(passbookUrl).trim(),
        kyc_bank_branch_confirmed: Boolean(bankVerified && bankBranchConfirmed),
      });
      onSaveSuccess?.(form);
    } catch (err) {
      setPendingRequirements([]);
      setError(err.message || 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <FormStepper currentStep={3} />

      <div>
        <div className="flex items-center gap-2 text-slate-900">
          <IconDocument className="h-7 w-7 text-indigo-600" />
          <h2 className="text-xl font-bold sm:text-2xl">KYC &amp; Documents</h2>
        </div>
        {aadhaarVerified && (
          <p className="mt-2 text-sm text-slate-600">
            Your Aadhaar is verified. Upload the required documents.
          </p>
        )}
      </div>

      {(showAadhaarNumber || shouldShow('kyc_aadhar_front_url') || shouldShow('kyc_aadhar_back_url')) && (
      <section className="space-y-5">
        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-800">Aadhaar Card</h3>
        {showAadhaarNumber && (
          <div>
            <label htmlFor="kyc-aadhaar-number" className="mb-1.5 block text-sm font-medium text-slate-800">
              Aadhaar Number <span className="text-rose-500">*</span>
            </label>
            <input
              id="kyc-aadhaar-number"
              inputMode="numeric"
              autoComplete="off"
              maxLength={14}
              placeholder="1234 5678 9012"
              value={aadhaarNumber}
              onChange={(e) => {
                setAadhaarNumber(formatAadhaarInput(e.target.value));
                setFrontErr('');
              }}
              onBlur={() => setAadhaarTouched(true)}
              aria-invalid={aadhaarTouched && Boolean(aadhaarError)}
              aria-describedby="kyc-aadhaar-number-help"
              className={`${fieldClass(false)} tabular-nums`}
            />
            <p
              id="kyc-aadhaar-number-help"
              className={`mt-1.5 text-sm ${aadhaarTouched && aadhaarError ? 'text-rose-600' : 'text-slate-500'}`}
            >
              {aadhaarTouched && aadhaarError
                ? aadhaarError
                : 'Enter the 12 digits printed on the same Aadhaar you verified through DigiLocker.'}
            </p>
          </div>
        )}
        <div className="grid gap-5">
          {shouldShow('kyc_aadhar_front_url') && (
            <DocUploadField
              label="Aadhaar Front"
              required={isRequired('kyc_aadhar_front_url', true)}
              inputId="kyc-aad-front"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
              uploading={frontUp}
              error={frontErr}
              hint={KYC_IMAGE_HINT}
              url={frontUrl}
              uploadedFileName={frontFileName}
              onRemove={() => handleRemoveKycDocument({
                field: 'kyc_aadhar_front_url',
                url: frontUrl,
                setUrl: setFrontUrl,
                setFileName: setFrontFileName,
                setErr: setFrontErr,
                setRemoving: setFrontRemoving,
                onRemoved: () => setFrontHint(null),
              })}
              removing={frontRemoving}
              onChange={handleAadhaarFront}
            >
              {frontHint && (frontHint.tone === 'success' || !frontErr) && (
                <p className={`mt-2 text-sm ${kycHintTextClass(frontHint)}`}>
                  {frontHint.text}
                </p>
              )}
            </DocUploadField>
          )}
          {shouldShow('kyc_aadhar_back_url') && (
            <DocUploadField
              label="Aadhaar Back"
              required={isRequired('kyc_aadhar_back_url', true)}
              inputId="kyc-aad-back"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
              uploading={backUp}
              error={backErr}
              hint={KYC_IMAGE_HINT}
              url={backUrl}
              uploadedFileName={backFileName}
              onRemove={() => handleRemoveKycDocument({
                field: 'kyc_aadhar_back_url',
                url: backUrl,
                setUrl: setBackUrl,
                setFileName: setBackFileName,
                setErr: setBackErr,
                setRemoving: setBackRemoving,
                onRemoved: () => setBackHint(null),
              })}
              removing={backRemoving}
              onChange={handleAadhaarBack}
            >
              {backHint && (backHint.tone === 'success' || !backErr) && (
                <p className={`mt-2 text-sm ${kycHintTextClass(backHint)}`}>
                  {backHint.text}
                </p>
              )}
            </DocUploadField>
          )}
        </div>
      </section>
      )}

      {(shouldShow('kyc_pan_number') || shouldShow('kyc_pan_card_url')) && (
      <section className={`${SECTION_DIVIDER} space-y-5`}>
        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-800">PAN Card</h3>
        {shouldShow('kyc_pan_number') && <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="kyc-pan-num">
            PAN Number {isRequired('kyc_pan_number', true) && <span className="text-rose-500">*</span>}
          </label>
          <div className="flex gap-2">
            <input
              id="kyc-pan-num"
              type="text"
              value={panNumber}
              onChange={(e) => {
                const v = e.target.value.replace(/\s/g, '').toUpperCase().slice(0, 10);
                setPanNumber(v);
                setPanVerified(false);
                        setPanVerifyMsg('');
              }}
              className={`${fieldClass(false)} min-w-0 flex-1`}
              placeholder="ABCDE1234F"
              maxLength={10}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={handleVerifyPan}
              disabled={panVerifying || panVerified}
              className={`min-h-[48px] shrink-0 rounded-lg px-4 py-3 text-sm font-semibold text-white ${
                panVerified
                  ? 'cursor-not-allowed bg-emerald-600'
                  : 'bg-slate-800 hover:bg-slate-900'
              }`}
            >
              {panVerifying ? 'Verifying…' : panVerified ? 'Verified' : 'Verify'}
            </button>
          </div>
        </div>}
        {shouldShow('kyc_pan_number') && panVerifyMsg && (
          <p className="text-sm text-rose-600">{panVerifyMsg}</p>
        )}
        {shouldShow('kyc_pan_card_url') && (
          <DocUploadField
            label="PAN Card Image"
            required={isRequired('kyc_pan_card_url', true)}
            inputId="kyc-pan-card"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
            uploading={panCardUp}
            error={panCardErr}
            hint={panVerified ? KYC_IMAGE_HINT : 'Verify PAN number above before uploading'}
            url={panCardUrl}
            uploadedFileName={panCardFileName}
            onRemove={() => handleRemoveKycDocument({
              field: 'kyc_pan_card_url',
              url: panCardUrl,
              setUrl: setPanCardUrl,
              setFileName: setPanCardFileName,
              setErr: setPanCardErr,
              setRemoving: setPanCardRemoving,
              onRemoved: () => setPanCardHint(null),
            })}
            removing={panCardRemoving}
            onChange={!panVerified ? undefined : handlePanCard}
          >
            {panCardHint && (panCardHint.tone === 'success' || !panCardErr) && (
              <p className={`mt-2 text-sm ${kycHintTextClass(panCardHint)}`}>
                {panCardHint.text}
              </p>
            )}
          </DocUploadField>
        )}
      </section>
      )}

      {(shouldShow('kyc_account_holder_name') || shouldShow('kyc_account_number') || shouldShow('kyc_ifsc_code') || shouldShow('kyc_bank_passbook_url')) && (
      <section className={`${SECTION_DIVIDER} space-y-5`}>
        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-800">Bank Account Details</h3>
        {shouldShow('kyc_account_holder_name') && <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="kyc-acc-name">
            Account Holder Name {isRequired('kyc_account_holder_name', true) && <span className="text-rose-500">*</span>}
          </label>
          <input
            id="kyc-acc-name"
            type="text"
            value={accountHolder}
            onChange={(e) => {
              setAccountHolder(e.target.value);
              setBankVerified(false);
              setBankNameMismatch(false);
              setBankVerifyMsg('');
              setBankBranchSummary(null);
              setBankBranchConfirmed(false);
            }}
            className={fieldClass(false)}
            placeholder="Name as on bank account"
            autoComplete="name"
          />
        </div>}
        {shouldShow('kyc_account_number') && <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="kyc-acc-no">
            Account Number {isRequired('kyc_account_number', true) && <span className="text-rose-500">*</span>}
          </label>
          <input
            id="kyc-acc-no"
            type="text"
            inputMode="numeric"
            value={accountNumber}
            onChange={(e) => {
              setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 18));
              setBankVerified(false);
              setBankNameMismatch(false);
              setBankVerifyMsg('');
              setBankBranchSummary(null);
              setBankBranchConfirmed(false);
            }}
            className={fieldClass(false)}
            placeholder="Enter bank account number"
            autoComplete="off"
          />
        </div>}
        {shouldShow('kyc_ifsc_code') && <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="kyc-ifsc">
            IFSC Code {isRequired('kyc_ifsc_code', true) && <span className="text-rose-500">*</span>}
          </label>
          <input
            id="kyc-ifsc"
            type="text"
            value={ifsc}
            onChange={(e) => {
              setIfsc(e.target.value.replace(/\s/g, '').toUpperCase().slice(0, 11));
              setBankVerified(false);
              setBankNameMismatch(false);
              setBankVerifyMsg('');
              setBankBranchSummary(null);
              setBankBranchConfirmed(false);
            }}
            className={fieldClass(false)}
            placeholder="Enter bank ifsc code"
            autoComplete="off"
          />
        </div>}
        {(shouldShow('kyc_account_holder_name') || shouldShow('kyc_account_number') || shouldShow('kyc_ifsc_code')) && <button
          type="button"
          onClick={handleVerifyBank}
          disabled={bankVerifying || bankVerified}
          className={`min-h-[48px] w-full rounded-lg px-4 py-3 text-sm font-semibold text-white sm:w-auto ${
            bankVerified
              ? 'cursor-not-allowed bg-emerald-600'
              : 'bg-indigo-600 hover:bg-indigo-700'
          }`}
        >
          {bankVerifying ? 'Verifying…' : bankVerified ? 'Verified' : 'Verify bank'}
        </button>}
        {(shouldShow('kyc_account_holder_name') || shouldShow('kyc_account_number') || shouldShow('kyc_ifsc_code')) && (
          <p className="text-xs text-slate-500">
            Bank verification may take up to 40 seconds. If it fails, re-enter account number and IFSC, then verify again.
          </p>
        )}
        {(shouldShow('kyc_account_holder_name') || shouldShow('kyc_account_number') || shouldShow('kyc_ifsc_code')) && bankVerifyMsg && (
          <p className="text-sm text-rose-600">{bankVerifyMsg}</p>
        )}
        {(shouldShow('kyc_account_holder_name') || shouldShow('kyc_account_number') || shouldShow('kyc_ifsc_code')) &&
          bankVerified &&
          (bankBranchSummary || bankBranchConfirmed) && (
            <div className="space-y-2">
              {(() => {
                const summaryParts = bankBranchSummary
                  ? [bankBranchSummary.bankName, bankBranchSummary.branch, bankBranchSummary.state]
                      .map((part) => String(part || '').trim())
                      .filter(Boolean)
                  : [];
                return summaryParts.length > 0 ? (
                  <p className="text-sm font-medium text-slate-800">{summaryParts.join(', ')}</p>
                ) : null;
              })()}
              <label className="inline-flex items-start gap-2 text-sm text-slate-800">
                <input
                  type="checkbox"
                  checked={bankBranchConfirmed}
                  onChange={(e) => setBankBranchConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>I confirm this is my bank branch.</span>
              </label>
              {!bankBranchConfirmed && (
                <p className="text-sm text-rose-600">
                  Please confirm the bank branch details to continue.
                </p>
              )}
            </div>
          )}
        {shouldShow('kyc_bank_passbook_url') && (
          <DocUploadField
            label="Cheque / Passbook / Statement"
            required={isRequired('kyc_bank_passbook_url', true)}
            inputId="kyc-passbook"
            accept={
              bankNameMismatch
                ? '.jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp'
                : 'image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            }
            uploading={passUp}
            error={passErr || (passbookPhotoNeeded ? PASSBOOK_PHOTO_REQUIRED_MSG : '')}
            hint={
              bankNameMismatch
                ? 'Upload a clear photo: JPG, PNG or WEBP · max 5MB'
                : 'Max file size: 5MB. Supported: image, pdf, .docx'
            }
            url={passbookUrl}
            uploadedFileName={passbookFileName}
            onRemove={() => handleRemoveKycDocument({
              field: 'kyc_bank_passbook_url',
              url: passbookUrl,
              setUrl: setPassbookUrl,
              setFileName: setPassbookFileName,
              setErr: setPassErr,
              setRemoving: setPassRemoving,
            })}
            removing={passRemoving}
            onChange={handlePassbook}
          />
        )}
      </section>
      )}

      <FormPendingAlert pending={pendingRequirements} message={error} />

      <div className={NAV_ROW}>
        <button type="button" onClick={onPrevious} className={NAV_BTN_PREV}>
          <span aria-hidden>‹</span> Previous
        </button>
        <button type="button" disabled={saving} onClick={handleNext} className={NAV_BTN_NEXT}>
          {saving ? 'Saving…' : 'Next'} <span aria-hidden>›</span>
        </button>
      </div>
    </div>
  );
}

function prettifyCorrectionFieldKey(key) {
  if (key === 'pd_emergency_contact_name') return 'Emergency Contact Name';
  if (key === 'pd_emergency_contact_relation') return 'Emergency Contact Relation';
  if (key === 'pd_alternate_number') return 'Emergency Contact Number';
  if (key === 'pd_secondary_mobile') return 'Alternate Mobile Number';
  if (key === 'bp_nominee_name') return 'Nominee Name';
  if (key === 'bp_nominee_relation') return 'Nominee Relation';
  if (key === 'bp_nominee_mobile') return 'Nominee Mobile Number';
  if (key === 'pd_current_address_same_as_aadhaar') return 'Same As Aadhaar Address';
  if (key === 'pd_current_address') return 'Current Address';
  if (key === 'bp_passport_photo_url') return 'Passport Size Photo';
  if (key === 'bp_pf_uan_face_auth_screenshot_url') return 'PF UAN Face Auth Screenshot';
  return String(key).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function BankPhotoForm({ jobForm, mobile, employeeId, onPrevious, onSubmitted, onGoToStatus, correction }) {
  const [photoUrl, setPhotoUrl] = useState(() => jobForm.bp_passport_photo_url ?? '');
  const [photoFileName, setPhotoFileName] = useState(() => fileNameFromStorageUrl(jobForm.bp_passport_photo_url ?? ''));
  const [esic, setEsic] = useState(() => jobForm.bp_esic_number ?? '');
  const [pfUan, setPfUan] = useState(() => String(jobForm.bp_pf_uan_number ?? '').replace(/\D/g, ''));
  const [hasPfUan, setHasPfUan] = useState(() => {
    const digits = String(jobForm.bp_pf_uan_number ?? '').replace(/\D/g, '');
    if (digits.length === 12) return 'yes';
    if (String(jobForm.bp_pf_uan_face_auth_screenshot_url ?? '').trim()) return 'yes';
    return '';
  });
  const [pfUanScreenshotUrl, setPfUanScreenshotUrl] = useState(
    () => jobForm.bp_pf_uan_face_auth_screenshot_url ?? ''
  );
  const [pfUanScreenshotFileName, setPfUanScreenshotFileName] = useState(() =>
    fileNameFromStorageUrl(jobForm.bp_pf_uan_face_auth_screenshot_url ?? '')
  );
  const [pfUanScreenshotUp, setPfUanScreenshotUp] = useState(false);
  const [pfUanScreenshotErr, setPfUanScreenshotErr] = useState('');
  const [pfUanScreenshotHint, setPfUanScreenshotHint] = useState(null);
  const [pfUanScreenshotRemoving, setPfUanScreenshotRemoving] = useState(false);
  const [policeUrl, setPoliceUrl] = useState(() => jobForm.bp_police_verification_url ?? '');
  const [policeFileName, setPoliceFileName] = useState(() => fileNameFromStorageUrl(jobForm.bp_police_verification_url ?? ''));
  const [nomineeName, setNomineeName] = useState(() => jobForm.bp_nominee_name ?? '');
  const [nomineeRelation, setNomineeRelation] = useState(() => jobForm.bp_nominee_relation ?? '');
  const [nomineeMobile, setNomineeMobile] = useState(() =>
    jobForm.bp_nominee_mobile ? normalizeMobile(jobForm.bp_nominee_mobile) : ''
  );
  const [photoUp, setPhotoUp] = useState(false);
  const [policeUp, setPoliceUp] = useState(false);
  const [photoRemoving, setPhotoRemoving] = useState(false);
  const [policeRemoving, setPoliceRemoving] = useState(false);
  const [photoErr, setPhotoErr] = useState('');
  const [policeErr, setPoliceErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingRequirements, setPendingRequirements] = useState([]);
  const [correctionsConfirmed, setCorrectionsConfirmed] = useState(false);
  const [submitted, setSubmitted] = useState(
    () => String(jobForm?.submission_status ?? '').trim() === 'Submitted'
  );
  const rejectedCorrectionFields = Array.isArray(jobForm?.editable_fields)
    ? jobForm.editable_fields.map((f) => String(f ?? '').trim()).filter(Boolean)
    : [];

  useEffect(() => {
    const visible = correction?.active ? correction.visibleFields : null;
    const nextPhotoUrl = visible?.has('bp_passport_photo_url') ? '' : (jobForm.bp_passport_photo_url ?? '');
    setPhotoUrl(nextPhotoUrl);
    setPhotoFileName(visible?.has('bp_passport_photo_url') ? '' : fileNameFromStorageUrl(nextPhotoUrl));
    setEsic(visible?.has('bp_esic_number') ? '' : (jobForm.bp_esic_number ?? ''));
    const nextPfUan = visible?.has('bp_pf_uan_number') ? '' : String(jobForm.bp_pf_uan_number ?? '').replace(/\D/g, '');
    const nextPfUanScreenshotUrl = visible?.has('bp_pf_uan_face_auth_screenshot_url')
      ? ''
      : (jobForm.bp_pf_uan_face_auth_screenshot_url ?? '');
    setPfUan(nextPfUan);
    setPfUanScreenshotUrl(nextPfUanScreenshotUrl);
    setHasPfUan(
      nextPfUan.length === 12 || String(nextPfUanScreenshotUrl).trim()
        ? 'yes'
        : ''
    );
    setPfUanScreenshotFileName(
      visible?.has('bp_pf_uan_face_auth_screenshot_url') ? '' : fileNameFromStorageUrl(nextPfUanScreenshotUrl)
    );
    const nextPoliceUrl = visible?.has('bp_police_verification_url') ? '' : (jobForm.bp_police_verification_url ?? '');
    setPoliceUrl(nextPoliceUrl);
    setPoliceFileName(visible?.has('bp_police_verification_url') ? '' : fileNameFromStorageUrl(nextPoliceUrl));
    setNomineeName(visible?.has('bp_nominee_name') ? '' : (jobForm.bp_nominee_name ?? ''));
    setNomineeRelation(visible?.has('bp_nominee_relation') ? '' : (jobForm.bp_nominee_relation ?? ''));
    setNomineeMobile(
      visible?.has('bp_nominee_mobile')
        ? ''
        : jobForm.bp_nominee_mobile
          ? normalizeMobile(jobForm.bp_nominee_mobile)
          : ''
    );
    setPhotoErr('');
    setPoliceErr('');
    setPfUanScreenshotErr('');
    setPfUanScreenshotHint(null);
    setPhotoRemoving(false);
    setPoliceRemoving(false);
    setPfUanScreenshotRemoving(false);
    setError('');
    setCorrectionsConfirmed(false);
    if (!correction?.active && String(jobForm.submission_status ?? '').trim() === 'Submitted') {
      setSubmitted(true);
    } else if (correction?.active) {
      setSubmitted(false);
    }
  }, [jobForm, correction]);

  const handlePassportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setPhotoErr('Only image files are allowed.');
      return;
    }
    if (file.size > BP_MAX_BYTES) {
      setPhotoErr('File must be 5 MB or smaller.');
      return;
    }
    setPhotoErr('');
    setPhotoUp(true);
    try {
      const { url } = await api.uploadBpDocument({ mobile, employeeId, file, kind: 'passport_photo' });
      setPhotoUrl(url ?? '');
      setPhotoFileName(file.name);
    } catch (err) {
      setPhotoErr(err.message || 'Upload failed.');
    } finally {
      setPhotoUp(false);
    }
  };

  const handlePoliceFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isAllowedQualificationFile(file)) {
      setPoliceErr('Use an image, PDF, or Word document (.doc / .docx).');
      return;
    }
    if (file.size > BP_MAX_BYTES) {
      setPoliceErr('File must be 5 MB or smaller.');
      return;
    }
    setPoliceErr('');
    setPoliceUp(true);
    try {
      const { url } = await api.uploadBpDocument({ mobile, employeeId, file, kind: 'police_verification' });
      setPoliceUrl(url ?? '');
      setPoliceFileName(file.name);
    } catch (err) {
      setPoliceErr(err.message || 'Upload failed.');
    } finally {
      setPoliceUp(false);
    }
  };

  const handleRemoveBankPhotoDocument = async ({ field, currentUrl, setUrl, setFileName, setErr, setRemoving }) => {
    if (!currentUrl) return;
    setErr?.('');
    setRemoving(true);
    try {
      await api.deleteOnboardingDocument({
        mobile,
        employeeId,
        field,
        url: currentUrl,
      });
      setUrl('');
      setFileName?.('');
    } catch (err) {
      setErr?.(err.message || 'Could not remove file.');
    } finally {
      setRemoving(false);
    }
  };

  const shouldShow = (field) => {
    if (isStatutoryOnboardingField(field) && !clientShowsStatutoryCompliance(jobForm)) return false;
    return !correction?.active || correction.visibleFields.has(field);
  };
  const isRequired = (field, fallbackRequired = false) => {
    if (isStatutoryOnboardingField(field) && !clientShowsStatutoryCompliance(jobForm)) return false;
    return correction?.active ? correction.requiredFields.has(field) : fallbackRequired;
  };
  const canSubmit =
    (!isRequired('bp_passport_photo_url', true) || Boolean(String(photoUrl).trim())) &&
    (!isRequired('bp_nominee_name', true) || String(nomineeName).trim().length >= 2) &&
    (!isRequired('bp_nominee_relation', true) || String(nomineeRelation).trim().length >= 2) &&
    (!isRequired('bp_nominee_mobile', true) || TEN_DIGIT_REGEX.test(normalizeMobile(nomineeMobile))) &&
    (!correction?.active || correctionsConfirmed);
  const pfUanRequired = isRequired('bp_pf_uan_number', true);
  const showPfUanWorkflow =
    clientShowsStatutoryCompliance(jobForm) &&
    (hasPfUan === 'yes' ||
      hasPfUan === 'no' ||
      (correction?.active &&
        (correction.visibleFields.has('bp_pf_uan_number') ||
          correction.visibleFields.has('bp_pf_uan_face_auth_screenshot_url'))));
  const hasPfUanChoiceError =
    pfUanRequired && !hasPfUan ? 'Please select whether you already have a PF UAN number.' : '';
  const pfUanError =
    showPfUanWorkflow && pfUan.length !== 12 ? 'PF UAN must be exactly 12 digits.' : '';
  const pfUanScreenshotError =
    showPfUanWorkflow && !String(pfUanScreenshotUrl).trim()
      ? 'Upload a screenshot showing completed PF UAN face authentication.'
      : '';

  const clearPfUanScreenshotLocal = () => {
    setPfUanScreenshotHint(null);
    setPfUanScreenshotErr('');
    setPfUanScreenshotUrl('');
    setPfUanScreenshotFileName('');
  };

  const clearPfUanScreenshot = (currentUrl) => {
    const urlToDelete = String(currentUrl ?? '').trim();
    clearPfUanScreenshotLocal();
    if (!urlToDelete) return;
    api.deleteOnboardingDocument({
      mobile,
      employeeId,
      field: 'bp_pf_uan_face_auth_screenshot_url',
      url: urlToDelete,
    }).catch(() => {});
  };

  const handlePfUanFaceAuthScreenshot = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!TWELVE_DIGIT_REGEX.test(pfUan)) {
      setPfUanScreenshotHint(null);
      setPfUanScreenshotErr('Enter your 12-digit PF UAN first, then upload the screenshot.');
      return;
    }
    if (!isAllowedOcrImageFile(file)) {
      setPfUanScreenshotHint(null);
      setPfUanScreenshotErr('Only JPG, JPEG, PNG, or WEBP images are allowed.');
      return;
    }
    if (file.size > BP_MAX_BYTES) {
      setPfUanScreenshotHint(null);
      setPfUanScreenshotErr('File must be 5 MB or smaller.');
      return;
    }
    setPfUanScreenshotErr('');
    setPfUanScreenshotHint(null);
    setPfUanScreenshotUp(true);
    try {
      let validation;
      try {
        validation = await api.validateKycDocument({
          mobile,
          employeeId,
          file,
          kind: 'pf_uan_face_auth',
          uanNumber: pfUan,
        });
      } catch {
        validation = {
          checked: false,
          warnings: ['Could not verify this document. Please upload a clear, correct image and try again.'],
        };
      }
      const hint = kycValidationHint('pf_uan_face_auth', validation);
      setPfUanScreenshotHint(hint);
      if (kycHintIsBlocking(hint)) {
        setPfUanScreenshotErr(hint.text);
        return;
      }
      const { url } = await api.uploadBpDocument({
        mobile,
        employeeId,
        file,
        kind: 'pf_uan_face_auth',
      });
      setPfUanScreenshotUrl(url ?? '');
      setPfUanScreenshotFileName(file.name);
    } catch (err) {
      setPfUanScreenshotErr(err.message || 'Upload failed.');
    } finally {
      setPfUanScreenshotUp(false);
    }
  };

  const getPendingRequirements = () => {
    const pending = [];
    if (isRequired('bp_passport_photo_url', true) && !String(photoUrl).trim()) {
      pending.push('Passport size photo upload');
    }
    if (hasPfUanChoiceError) pending.push(hasPfUanChoiceError);
    if (pfUanError) pending.push(pfUanError);
    if (pfUanScreenshotError) pending.push(pfUanScreenshotError);
    if (kycHintIsBlocking(pfUanScreenshotHint)) {
      pending.push('Valid PF UAN face auth screenshot (resolve warnings)');
    }
    const nomineeNameTrim = String(nomineeName).trim();
    const nomineeRelationTrim = String(nomineeRelation).trim();
    const nomineeMobileNorm = normalizeMobile(nomineeMobile);
    if (isRequired('bp_nominee_name', true) && nomineeNameTrim.length < 2) {
      pending.push('Nominee name');
    }
    if (isRequired('bp_nominee_relation', true) && nomineeRelationTrim.length < 2) {
      pending.push('Nominee relation');
    }
    if (isRequired('bp_nominee_mobile', true) && !TEN_DIGIT_REGEX.test(nomineeMobileNorm)) {
      pending.push('Nominee mobile number (10 digits)');
    }
    if (correction?.active && !correctionsConfirmed) {
      pending.push('Confirm that rejected fields have been corrected');
    }
    return pending;
  };

  const handleSubmit = async () => {
    if (saving) return;
    const pending = getPendingRequirements();
    if (pending.length > 0) {
      setError('');
      setPendingRequirements(pending);
      return;
    }
    if (!canSubmit) return;
    const nomineeNameTrim = String(nomineeName).trim();
    const nomineeRelationTrim = String(nomineeRelation).trim();
    const nomineeMobileNorm = normalizeMobile(nomineeMobile);
    setSaving(true);
    setError('');
    setPendingRequirements([]);
    try {
      const { form } = await api.patchJobAppForm({
        mobile,
        employee_id: employeeId || null,
        patch_step: 'bank_photo',
        bp_passport_photo_url: String(photoUrl).trim(),
        bp_esic_number: String(esic).trim() || null,
        bp_pf_uan_number: pfUan,
        bp_pf_uan_face_auth_screenshot_url: String(pfUanScreenshotUrl).trim(),
        bp_police_verification_url: String(policeUrl).trim() || null,
        bp_nominee_name: nomineeNameTrim,
        bp_nominee_relation: nomineeRelationTrim,
        bp_nominee_mobile: nomineeMobileNorm,
        ...(correction?.active ? { corrections_confirmed: true } : {}),
      });
      setSubmitted(true);
      onSubmitted?.(form);
    } catch (err) {
      setPendingRequirements([]);
      setError(err.message || 'Could not submit. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (submitted) {
    return (
      <div className="mx-auto max-w-lg py-6 text-center sm:py-10">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 ring-8 ring-emerald-50">
          <IconCheckCircle className="h-11 w-11 text-emerald-500" aria-hidden />
        </div>
        <h2 className="mt-6 text-2xl font-bold text-slate-900">Onboarding Form Submitted Successfully!</h2>
        <p className="mt-3 text-sm leading-relaxed text-slate-600 sm:text-base">
          Thanks for applying. Our HR team will review your application and contact you in 3-5 days.
        </p>
        <div className="mt-8 rounded-xl bg-amber-50 px-5 py-4 text-left">
          <p className="text-sm font-bold text-amber-800">Important Notice</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-amber-900">
            <li>Keep your phone accessible for verification or interview scheduling.</li>
            <li>Check your email to view further status.</li>
          </ul>
        </div>
        <button
          type="button"
          onClick={onGoToStatus}
          className="mt-8 w-full min-h-[48px] rounded-xl bg-indigo-600 px-5 py-3.5 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Check your status
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <FormStepper currentStep={4} />

      <div>
        <div className="flex items-center gap-2 text-slate-900">
          <IconCamera className="h-7 w-7 text-indigo-600" />
          <h2 className="text-xl font-bold sm:text-2xl">Photo / Final Compliance</h2>
        </div>
      </div>

      <div className="space-y-6">
        {shouldShow('bp_passport_photo_url') && (
          <DocUploadField
            label="Passport Size Photo"
            required={isRequired('bp_passport_photo_url', true)}
            inputId="bp-passport-photo"
            accept="image/*"
            uploading={photoUp}
            error={photoErr}
            hint="Max file size: 5MB. Supported: image/*"
            url={photoUrl}
            uploadedFileName={photoFileName}
            onRemove={() => handleRemoveBankPhotoDocument({
              field: 'bp_passport_photo_url',
              currentUrl: photoUrl,
              setUrl: setPhotoUrl,
              setFileName: setPhotoFileName,
              setErr: setPhotoErr,
              setRemoving: setPhotoRemoving,
            })}
            removing={photoRemoving}
            onChange={handlePassportFile}
          />
        )}

        {(shouldShow('bp_esic_number') ||
          shouldShow('bp_pf_uan_number') ||
          shouldShow('bp_police_verification_url') ||
          shouldShow('bp_nominee_name') ||
          shouldShow('bp_nominee_relation') ||
          shouldShow('bp_nominee_mobile')) && (
        <div className="space-y-5">
            {shouldShow('bp_esic_number') && <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="bp-esic">
                ESIC Number (Optional)
              </label>
              <input
                id="bp-esic"
                type="text"
                value={esic}
                onChange={(e) => setEsic(e.target.value)}
                className={fieldClass(false)}
                placeholder="Enter 17-digit ESIC number (Optional)"
                autoComplete="off"
              />
            </div>}
            {shouldShow('bp_pf_uan_number') && <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">
                Do you already have a PF UAN number? <span className="text-rose-500">*</span>
              </label>
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-5">
                <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-slate-800" htmlFor="bp-pf-uan-yes">
                  <input
                    id="bp-pf-uan-yes"
                    type="radio"
                    name="bp-has-pf-uan"
                    value="yes"
                    checked={hasPfUan === 'yes'}
                    onChange={() => setHasPfUan('yes')}
                    className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Yes, I have a UAN
                </label>
                <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-slate-800" htmlFor="bp-pf-uan-no">
                  <input
                    id="bp-pf-uan-no"
                    type="radio"
                    name="bp-has-pf-uan"
                    value="no"
                    checked={hasPfUan === 'no'}
                    onChange={() => {
                      setHasPfUan('no');
                      setPfUan('');
                      clearPfUanScreenshot(pfUanScreenshotUrl);
                    }}
                    className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  No, I need to create one
                </label>
              </div>
              {hasPfUanChoiceError && <p className="mt-1.5 text-sm text-rose-600">{hasPfUanChoiceError}</p>}
              {showPfUanWorkflow && (
                <div className="mt-4 rounded-xl bg-indigo-50/60 px-3 py-4 sm:px-4">
                  <UanWorkflowGuide
                    path={
                      hasPfUan === 'no' || (hasPfUan !== 'yes' && pfUan.length < 12) ? 'no' : 'yes'
                    }
                    uanNumberField={
                      <div>
                        <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="bp-pf-uan">
                          PF UAN number <span className="text-rose-500">*</span>
                        </label>
                        <input
                          id="bp-pf-uan"
                          type="text"
                          inputMode="numeric"
                          maxLength={12}
                          value={pfUan}
                          onChange={(e) => {
                            const next = e.target.value.replace(/\D/g, '').slice(0, 12);
                            if (next !== pfUan && (pfUanScreenshotUrl || pfUanScreenshotHint)) {
                              clearPfUanScreenshot(pfUanScreenshotUrl);
                            }
                            setPfUan(next);
                          }}
                          className={fieldClass(false)}
                          placeholder="Enter your 12-digit PF UAN no."
                          autoComplete="off"
                        />
                        {pfUanError && <p className="mt-1.5 text-sm text-rose-600">{pfUanError}</p>}
                      </div>
                    }
                    screenshotField={
                      <DocUploadField
                        label="Upload confirmation screenshot"
                        required
                        inputId="bp-pf-uan-face-auth"
                        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
                        uploading={pfUanScreenshotUp}
                        uploadingLabel="Checking screenshot…"
                        error={pfUanScreenshotErr || pfUanScreenshotError}
                        hint={
                          pfUan.length === 12
                            ? 'EPFO, UMANG, face-auth success, or any screenshot/photo that shows your UAN · JPG, JPEG, PNG, WEBP · max 5MB'
                            : 'Enter your 12-digit PF UAN first, then upload the screenshot.'
                        }
                        url={pfUanScreenshotUrl}
                        uploadedFileName={pfUanScreenshotFileName}
                        onRemove={() => {
                          setPfUanScreenshotHint(null);
                          handleRemoveBankPhotoDocument({
                            field: 'bp_pf_uan_face_auth_screenshot_url',
                            currentUrl: pfUanScreenshotUrl,
                            setUrl: setPfUanScreenshotUrl,
                            setFileName: setPfUanScreenshotFileName,
                            setErr: setPfUanScreenshotErr,
                            setRemoving: setPfUanScreenshotRemoving,
                          });
                        }}
                        removing={pfUanScreenshotRemoving}
                        onChange={pfUan.length === 12 ? handlePfUanFaceAuthScreenshot : undefined}
                      >
                        {pfUanScreenshotHint && (pfUanScreenshotHint.tone === 'success' || !pfUanScreenshotErr) && (
                          <p className={`mt-2 text-sm ${kycHintTextClass(pfUanScreenshotHint)}`}>
                            {pfUanScreenshotHint.text}
                          </p>
                        )}
                      </DocUploadField>
                    }
                  />
                </div>
              )}
            </div>}
            {shouldShow('bp_police_verification_url') && (
              <DocUploadField
                label="Police Verification Document (Optional)"
                required={false}
                inputId="bp-police"
                accept="image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                uploading={policeUp}
                error={policeErr}
                hint="Max file size: 5MB. Supported: Image, pdf, .docx"
                url={policeUrl}
                uploadedFileName={policeFileName}
                onRemove={() => handleRemoveBankPhotoDocument({
                  field: 'bp_police_verification_url',
                  currentUrl: policeUrl,
                  setUrl: setPoliceUrl,
                  setFileName: setPoliceFileName,
                  setErr: setPoliceErr,
                  setRemoving: setPoliceRemoving,
                })}
                removing={policeRemoving}
                onChange={handlePoliceFile}
              />
            )}
            {(shouldShow('bp_nominee_name') ||
              shouldShow('bp_nominee_relation') ||
              shouldShow('bp_nominee_mobile')) && (
              <div className="space-y-4 border-t border-slate-200 pt-5">
                <h4 className="text-sm font-semibold uppercase tracking-wide text-slate-700">E-Nomination</h4>
                {shouldShow('bp_nominee_name') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800" htmlFor="bp-nominee-name">
                      Nominee Name {isRequired('bp_nominee_name', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      id="bp-nominee-name"
                      type="text"
                      className={fieldClass(false)}
                      placeholder="Enter nominee full name"
                      value={nomineeName}
                      onChange={(e) => setNomineeName(e.target.value)}
                      autoComplete="name"
                    />
                  </div>
                )}
                {shouldShow('bp_nominee_relation') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      Relation with Nominee{' '}
                      {isRequired('bp_nominee_relation', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <FormSelect
                      value={nomineeRelation}
                      placeholder="Select Relation"
                      options={RELATION_OPTIONS}
                      onChange={setNomineeRelation}
                    />
                  </div>
                )}
                {shouldShow('bp_nominee_mobile') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800" htmlFor="bp-nominee-mobile">
                      Nominee Mobile Number{' '}
                      {isRequired('bp_nominee_mobile', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      id="bp-nominee-mobile"
                      type="text"
                      inputMode="numeric"
                      maxLength={10}
                      className={fieldClass(false)}
                      placeholder="10-digit nominee mobile number"
                      value={nomineeMobile}
                      onChange={(e) => setNomineeMobile(normalizeMobile(e.target.value))}
                      autoComplete="tel"
                    />
                  </div>
                )}
              </div>
            )}
        </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-4">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">Verification Status</h3>
        <ul className="mt-3 space-y-2.5">
          <li className="flex items-center gap-2 text-sm text-slate-800">
            <IconCheckCircle className="h-5 w-5 shrink-0 text-emerald-500" aria-hidden />
            Aadhaar Verified
          </li>
          <li className="flex items-center gap-2 text-sm text-slate-800">
            <IconCheckCircle className="h-5 w-5 shrink-0 text-emerald-500" aria-hidden />
            PAN Verified
          </li>
          <li className="flex items-center gap-2 text-sm text-slate-800">
            <IconCheckCircle className="h-5 w-5 shrink-0 text-emerald-500" aria-hidden />
            Bank Account Verified
          </li>
        </ul>
      </div>

      {correction?.active && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-4">
          <h3 className="text-sm font-semibold text-amber-950">Confirm your corrections</h3>
          <p className="mt-1 text-sm text-amber-900/80">
            Review the rejected fields below, then confirm before submitting.
          </p>
          {rejectedCorrectionFields.length > 0 && (
            <ul className="mt-3 list-inside list-disc space-y-1 text-sm text-amber-950">
              {rejectedCorrectionFields.map((fieldKey) => (
                <li key={fieldKey}>{prettifyCorrectionFieldKey(fieldKey)}</li>
              ))}
            </ul>
          )}
          <label
            htmlFor="corrections-confirmed"
            className="mt-4 flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-amber-950"
          >
            <input
              id="corrections-confirmed"
              type="checkbox"
              checked={correctionsConfirmed}
              onChange={(e) => setCorrectionsConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-amber-400 text-indigo-600 focus:ring-indigo-500"
            />
            <span>I confirm these corrections are complete and ready for review.</span>
          </label>
        </div>
      )}

      <FormPendingAlert pending={pendingRequirements} message={error} />

      <div className={NAV_ROW}>
        <button type="button" onClick={onPrevious} className={NAV_BTN_PREV}>
          <span aria-hidden>‹</span> Previous
        </button>
        <button type="button" disabled={saving} onClick={handleSubmit} className={NAV_BTN_SUBMIT}>
          {saving ? 'Submitting…' : 'Submit'}
        </button>
      </div>
    </div>
  );
}

function PersonalDetailsForm({ jobForm, mobile, employeeId, onSaveSuccess, correction }) {
  const requireLicenseUpload = clientRequiresLicenseUpload(jobForm);
  const [draft, setDraft] = useState(() => buildPersonalDraft(jobForm));
  const [licenseImageUrl, setLicenseImageUrl] = useState(() => jobForm.pd_driving_license_url ?? '');
  const [licenseFileName, setLicenseFileName] = useState(() => fileNameFromStorageUrl(jobForm.pd_driving_license_url ?? ''));
  const [licenseUploading, setLicenseUploading] = useState(false);
  const [licenseRemoving, setLicenseRemoving] = useState(false);
  const [licenseError, setLicenseError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingRequirements, setPendingRequirements] = useState([]);
  const [emailVerified, setEmailVerified] = useState(
    () => jobForm.email_verified === true && EMAIL_REGEX.test(normalizeEmail(jobForm.email))
  );
  const [emailOtp, setEmailOtp] = useState('');
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailSending, setEmailSending] = useState(false);
  const [emailVerifying, setEmailVerifying] = useState(false);
  const [emailVerifyError, setEmailVerifyError] = useState('');

  useEffect(() => {
    const base = buildPersonalDraft(jobForm);
    if (correction?.active) {
      const visible = correction.visibleFields;
      setDraft({
        email: visible.has('email') ? '' : base.email,
        pd_secondary_mobile: visible.has('pd_secondary_mobile') ? '' : base.pd_secondary_mobile,
        pd_father_name: visible.has('pd_father_name') ? '' : base.pd_father_name,
        pd_mother_name: visible.has('pd_mother_name') ? '' : base.pd_mother_name,
        pd_spouse_name: visible.has('pd_spouse_name') ? '' : base.pd_spouse_name,
        pd_emergency_contact_name: visible.has('pd_emergency_contact_name') ? '' : base.pd_emergency_contact_name,
        pd_emergency_contact_relation: visible.has('pd_emergency_contact_relation') ? '' : base.pd_emergency_contact_relation,
        pd_alternate_number: visible.has('pd_alternate_number') ? '' : base.pd_alternate_number,
        pd_current_address_same_as_aadhaar: visible.has('pd_current_address_same_as_aadhaar')
          ? ''
          : base.pd_current_address_same_as_aadhaar,
        pd_current_address: visible.has('pd_current_address') ? '' : base.pd_current_address,
        pd_current_state: visible.has('pd_current_state') ? '' : base.pd_current_state,
        pd_current_city: visible.has('pd_current_city') ? '' : base.pd_current_city,
        pd_current_pincode: visible.has('pd_current_pincode') ? '' : base.pd_current_pincode,
        pd_marital_status: visible.has('pd_marital_status') ? '' : base.pd_marital_status,
        pd_driving_license: visible.has('pd_driving_license') ? '' : base.pd_driving_license
      });
      const nextLicenseUrl = visible.has('pd_driving_license_url') ? '' : (jobForm.pd_driving_license_url ?? '');
      setLicenseImageUrl(nextLicenseUrl);
      setLicenseFileName(visible.has('pd_driving_license_url') ? '' : fileNameFromStorageUrl(nextLicenseUrl));
    } else {
      setDraft(base);
      const nextLicenseUrl = jobForm.pd_driving_license_url ?? '';
      setLicenseImageUrl(nextLicenseUrl);
      setLicenseFileName(fileNameFromStorageUrl(nextLicenseUrl));
    }
    setLicenseError('');
    setLicenseRemoving(false);
    setEmailOtp('');
    setEmailOtpSent(false);
    setEmailVerifyError('');
    setEmailVerified(
      jobForm.email_verified === true &&
        EMAIL_REGEX.test(normalizeEmail(base.email)) &&
        !(correction?.active && correction.visibleFields.has('email'))
    );
  }, [jobForm, correction]);

  const dobIso = jobForm.aad_dob ? String(jobForm.aad_dob).slice(0, 10) : '';
  const ageDisplay = ageFromIsoDob(dobIso) || (jobForm.pd_age != null ? String(jobForm.pd_age) : '');

  const dl = String(draft.pd_driving_license).trim();
  const needsLicenseImage = dl === 'Yes';
  const licenseImageOk = !needsLicenseImage || Boolean(String(licenseImageUrl).trim());
  const sameAsAadhaarChoice = String(draft.pd_current_address_same_as_aadhaar ?? '').toLowerCase();
  const sameAsAadhaarSelected = sameAsAadhaarChoice === 'yes' || sameAsAadhaarChoice === 'no';
  const currentAddressValue = String(draft.pd_current_address ?? '').trim();
  const currentStateValue = String(draft.pd_current_state ?? '').trim();
  const currentCityValue = String(draft.pd_current_city ?? '').trim();
  const currentPincodeValue = String(draft.pd_current_pincode ?? '').replace(/\D/g, '');
  const fatherName = String(draft.pd_father_name ?? '').trim();
  const motherName = String(draft.pd_mother_name ?? '').trim();
  const spouseName = String(draft.pd_spouse_name ?? '').trim();
  const isMarried = String(draft.pd_marital_status ?? '').trim().toLowerCase() === 'married';
  const spouseLabel = spouseLabelForGender(jobForm.aad_gender);
  const aadCurrentState = String(jobForm?.aad_state ?? '').trim();
  const aadCurrentCity = cityFromJobForm(jobForm);
  const aadCurrentPincode = String(jobForm?.aad_pincode ?? '').replace(/\D/g, '');
  const currentAddressOk =
    sameAsAadhaarChoice === 'yes'
      ? Boolean(String(jobForm?.aad_address ?? '').trim())
      : sameAsAadhaarChoice === 'no'
        ? currentAddressValue.length > 0
        : false;
  const currentStateOk =
    sameAsAadhaarChoice === 'yes'
      ? Boolean(aadCurrentState)
      : sameAsAadhaarChoice === 'no'
        ? currentStateValue.length > 0
        : false;
  const currentCityOk =
    sameAsAadhaarChoice === 'yes'
      ? Boolean(aadCurrentCity && aadCurrentCity !== '—')
      : sameAsAadhaarChoice === 'no'
        ? currentCityValue.length > 0
        : false;
  const currentPincodeOk =
    sameAsAadhaarChoice === 'yes'
      ? PINCODE_REGEX.test(aadCurrentPincode)
      : sameAsAadhaarChoice === 'no'
        ? PINCODE_REGEX.test(currentPincodeValue)
        : false;
  const shouldShow = (field) => {
    if ((field === 'pd_driving_license' || field === 'pd_driving_license_url') && !requireLicenseUpload) return false;
    return !correction?.active || correction.visibleFields.has(field);
  };
  const isRequired = (field, fallbackRequired = false) => {
    if ((field === 'pd_driving_license' || field === 'pd_driving_license_url') && !requireLicenseUpload) return false;
    return correction?.active ? correction.requiredFields.has(field) : fallbackRequired;
  };

  const requiredOk =
    (!isRequired('email', true) || (EMAIL_REGEX.test(normalizeEmail(draft.email)) && emailVerified)) &&
    ((!normalizeMobile(draft.pd_secondary_mobile) && !isRequired('pd_secondary_mobile', false)) ||
      TEN_DIGIT_REGEX.test(normalizeMobile(draft.pd_secondary_mobile))) &&
    (!isRequired('pd_father_name', true) || fatherName) &&
    (!isRequired('pd_mother_name', true) || motherName) &&
    (!isRequired('pd_spouse_name', true) || !isMarried || spouseName) &&
    (!isRequired('pd_emergency_contact_name', true) || String(draft.pd_emergency_contact_name).trim()) &&
    (!isRequired('pd_emergency_contact_relation', true) || String(draft.pd_emergency_contact_relation).trim()) &&
    (!isRequired('pd_alternate_number', true) || TEN_DIGIT_REGEX.test(String(draft.pd_alternate_number))) &&
    (!isRequired('pd_current_address_same_as_aadhaar', true) || sameAsAadhaarSelected) &&
    (!isRequired('pd_current_address', true) || currentAddressOk) &&
    (!isRequired('pd_current_state', true) || currentStateOk) &&
    (!isRequired('pd_current_city', true) || currentCityOk) &&
    (!isRequired('pd_current_pincode', true) || currentPincodeOk) &&
    (!isRequired('pd_marital_status', true) || String(draft.pd_marital_status).trim()) &&
    (!isRequired('pd_driving_license', true) || Boolean(dl)) &&
    (!isRequired('pd_driving_license_url', true) || licenseImageOk);

  const getPendingRequirements = () => {
    const pending = [];
    const email = normalizeEmail(draft.email);
    if (isRequired('email', true)) {
      if (!EMAIL_REGEX.test(email)) {
        pending.push('Valid email address');
      } else if (!emailVerified) {
        pending.push(
          emailOtpSent
            ? 'Email OTP verification (enter the OTP and verify)'
            : 'Email OTP verification (send OTP and verify)'
        );
      }
    }
    const secondaryMobile = normalizeMobile(draft.pd_secondary_mobile);
    if (secondaryMobile || isRequired('pd_secondary_mobile', false)) {
      if (!TEN_DIGIT_REGEX.test(secondaryMobile)) {
        pending.push('Alternate mobile number (10 digits)');
      }
    }
    if (isRequired('pd_father_name', true) && fatherName.length < 2) {
      pending.push("Father's name");
    }
    if (isRequired('pd_mother_name', true) && motherName.length < 2) {
      pending.push("Mother's name");
    }
    if (isRequired('pd_marital_status', true) && !String(draft.pd_marital_status).trim()) {
      pending.push('Marital status');
    }
    if (isRequired('pd_spouse_name', true) && isMarried && spouseName.length < 2) {
      pending.push(spouseLabel);
    }
    if (isRequired('pd_current_address_same_as_aadhaar', true) && !sameAsAadhaarSelected) {
      pending.push('Whether current address is same as Aadhaar');
    }
    if (isRequired('pd_current_address', true) && !currentAddressOk) {
      pending.push('Current address');
    }
    if (isRequired('pd_current_state', true) && !currentStateOk) {
      pending.push('Current state');
    }
    if (isRequired('pd_current_city', true) && !currentCityOk) {
      pending.push('Current city');
    }
    if (isRequired('pd_current_pincode', true) && !currentPincodeOk) {
      pending.push('Current pincode (6 digits)');
    }
    if (isRequired('pd_emergency_contact_name', true) && !String(draft.pd_emergency_contact_name).trim()) {
      pending.push('Emergency contact name');
    }
    if (isRequired('pd_alternate_number', true) && !TEN_DIGIT_REGEX.test(String(draft.pd_alternate_number))) {
      pending.push('Emergency contact number (10 digits)');
    }
    if (isRequired('pd_emergency_contact_relation', true) && !String(draft.pd_emergency_contact_relation).trim()) {
      pending.push('Emergency contact relation');
    }
    if (isRequired('pd_driving_license', true) && !dl) {
      pending.push('Driving license (Yes/No)');
    }
    if (isRequired('pd_driving_license_url', true) && !licenseImageOk) {
      pending.push('Driving license upload');
    }
    return pending;
  };

  const handleSendEmailOtp = async () => {
    const email = normalizeEmail(draft.email);
    if (!EMAIL_REGEX.test(email) || emailSending) return;
    setEmailSending(true);
    setEmailVerifyError('');
    try {
      await api.sendEmailOtp({ mobile, employeeId, email });
      setEmailOtpSent(true);
      setEmailOtp('');
      setEmailVerified(false);
    } catch (err) {
      setEmailVerifyError(err.message || 'Could not send email OTP.');
    } finally {
      setEmailSending(false);
    }
  };

  const handleVerifyEmailOtp = async () => {
    const email = normalizeEmail(draft.email);
    if (!EMAIL_REGEX.test(email) || !SIX_DIGIT_REGEX.test(emailOtp) || emailVerifying) return;
    setEmailVerifying(true);
    setEmailVerifyError('');
    try {
      const result = await api.verifyEmailOtp({ mobile, employeeId, email, otp: emailOtp });
      if (result?.form) {
        setDraft((d) => ({
          ...d,
          email: normalizeEmail(result.form.email ?? email),
        }));
      }
      setEmailVerified(true);
      setEmailOtpSent(false);
      setEmailOtp('');
      setPendingRequirements([]);
    } catch (err) {
      setEmailVerifyError(err.message || 'Could not verify email OTP.');
    } finally {
      setEmailVerifying(false);
    }
  };

  const handleLicenseFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setLicenseError('Only image files are allowed.');
      return;
    }
    if (file.size > DRIVING_LICENSE_MAX_BYTES) {
      setLicenseError('File must be 5 MB or smaller.');
      return;
    }
    setLicenseError('');
    setLicenseUploading(true);
    try {
      const { url } = await api.uploadDrivingLicense({ mobile, employeeId, file });
      setLicenseImageUrl(url ?? '');
      setLicenseFileName(file.name);
    } catch (err) {
      setLicenseError(err.message || 'Upload failed.');
    } finally {
      setLicenseUploading(false);
    }
  };

  const handleRemoveLicenseFile = async () => {
    if (!licenseImageUrl || licenseRemoving) return;
    setLicenseError('');
    setLicenseRemoving(true);
    try {
      await api.deleteOnboardingDocument({
        mobile,
        employeeId,
        field: 'pd_driving_license_url',
        url: licenseImageUrl,
      });
      setLicenseImageUrl('');
      setLicenseFileName('');
    } catch (err) {
      setLicenseError(err.message || 'Could not remove file.');
    } finally {
      setLicenseRemoving(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const pending = getPendingRequirements();
    if (pending.length > 0) {
      setError('');
      setPendingRequirements(pending);
      return;
    }
    if (!requiredOk) return;

    const alt = String(draft.pd_alternate_number).replace(/\D/g, '');
    const secondaryMobile = normalizeMobile(draft.pd_secondary_mobile);
    const email = normalizeEmail(draft.email);

    if (secondaryMobile) {
      if (secondaryMobile === normalizeMobile(mobile)) {
        setPendingRequirements([]);
        setError('Alternate mobile must be different from your primary mobile number.');
        return;
      }
      if (secondaryMobile === alt) {
        setPendingRequirements([]);
        setError('Alternate mobile must be different from emergency contact number.');
        return;
      }
    }

    const currentAddressPayload =
      sameAsAadhaarChoice === 'yes'
        ? String(jobForm?.aad_address ?? '').trim()
        : currentAddressValue;
    const currentStatePayload =
      sameAsAadhaarChoice === 'yes'
        ? aadCurrentState
        : currentStateValue;
    const currentCityPayload =
      sameAsAadhaarChoice === 'yes'
        ? aadCurrentCity === '—' ? '' : aadCurrentCity
        : currentCityValue;
    const currentPincodePayload =
      sameAsAadhaarChoice === 'yes'
        ? aadCurrentPincode
        : currentPincodeValue;

    setSaving(true);
    setError('');
    setPendingRequirements([]);
    try {
      const { form } = await api.patchJobAppForm({
        mobile,
        employee_id: employeeId || null,
        patch_step: 'personal',
        email,
        pd_secondary_mobile: secondaryMobile,
        pd_father_name: fatherName,
        pd_mother_name: motherName,
        pd_spouse_name: isMarried ? spouseName : null,
        pd_emergency_contact_name: String(draft.pd_emergency_contact_name).trim(),
        pd_emergency_contact_relation: String(draft.pd_emergency_contact_relation).trim(),
        pd_alternate_number: alt,
        pd_current_address_same_as_aadhaar: sameAsAadhaarChoice === 'yes',
        pd_current_address: currentAddressPayload,
        pd_current_state: currentStatePayload,
        pd_current_city: currentCityPayload,
        pd_current_pincode: currentPincodePayload,
        pd_marital_status: String(draft.pd_marital_status).trim(),
        pd_driving_license: requireLicenseUpload ? dl : null,
        pd_driving_license_url: requireLicenseUpload && needsLicenseImage ? String(licenseImageUrl).trim() : null,
      });
      onSaveSuccess?.(form);
    } catch (err) {
      setPendingRequirements([]);
      setError(err.message || 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (correction?.active) {
    return (
      <div className="space-y-8">
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Please correct the highlighted fields and resubmit your form.
        </div>
        <div className="space-y-4">
          {shouldShow('email') && (
            <ContactVerificationField
              label="Email Address"
              required={isRequired('email', true)}
              value={draft.email}
              onValueChange={(next) => {
                setDraft((d) => ({ ...d, email: next }));
                setEmailVerified(false);
                setEmailOtpSent(false);
                setEmailOtp('');
                setEmailVerifyError('');
              }}
              verified={emailVerified}
              inputType="email"
              placeholder="example@example.com"
              otp={emailOtp}
              onOtpChange={setEmailOtp}
              otpSent={emailOtpSent}
              onSendOtp={handleSendEmailOtp}
              onVerifyOtp={handleVerifyEmailOtp}
              sendingOtp={emailSending}
              verifyingOtp={emailVerifying}
              error={emailVerifyError}
              showDemoOtpHint
              normalizeInput={normalizeEmail}
            />
          )}
          {shouldShow('pd_secondary_mobile') && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">
                Alternate Mobile Number{' '}
                {isRequired('pd_secondary_mobile', false) && <span className="text-rose-500">*</span>}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={10}
                autoComplete="tel"
                className={`${fieldClass(false)} tabular-nums`}
                placeholder="10-digit alternate mobile number (optional)"
                value={draft.pd_secondary_mobile}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, pd_secondary_mobile: normalizeMobile(e.target.value) }))
                }
              />
            </div>
          )}
          {(shouldShow('pd_father_name') || shouldShow('pd_mother_name') || (isMarried && shouldShow('pd_spouse_name'))) && (
            <div className="space-y-3">
              <h4 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-700">Family Details</h4>
              <div className="space-y-3">
                {shouldShow('pd_father_name') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      Father&apos;s Name {isRequired('pd_father_name', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      type="text"
                      className={fieldClass(false)}
                      placeholder="Enter father's name"
                      value={draft.pd_father_name}
                      onChange={(e) => setDraft((d) => ({ ...d, pd_father_name: e.target.value }))}
                    />
                  </div>
                )}
                {shouldShow('pd_mother_name') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      Mother&apos;s Name {isRequired('pd_mother_name', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      type="text"
                      className={fieldClass(false)}
                      placeholder="Enter mother's name"
                      value={draft.pd_mother_name}
                      onChange={(e) => setDraft((d) => ({ ...d, pd_mother_name: e.target.value }))}
                    />
                  </div>
                )}
                {isMarried && shouldShow('pd_spouse_name') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      {spouseLabel} {isRequired('pd_spouse_name', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      type="text"
                      className={fieldClass(false)}
                      placeholder={`Enter ${spouseLabel.toLowerCase()}`}
                      value={draft.pd_spouse_name}
                      onChange={(e) => setDraft((d) => ({ ...d, pd_spouse_name: e.target.value }))}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
          {(shouldShow('pd_current_address_same_as_aadhaar') ||
            shouldShow('pd_current_address') ||
            shouldShow('pd_current_state') ||
            shouldShow('pd_current_city') ||
            shouldShow('pd_current_pincode')) && (
            <div className="space-y-3">
              <h4 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-700">Current Address</h4>
              {shouldShow('pd_current_address_same_as_aadhaar') && (
                <div>
                  <p className="mb-2 text-sm font-medium text-slate-800">
                    Same as Aadhaar Address? {isRequired('pd_current_address_same_as_aadhaar', true) && <span className="text-rose-500">*</span>}
                  </p>
                  <div className="flex items-center gap-5">
                    <label className="inline-flex items-center gap-2 text-sm text-slate-800">
                      <input
                        type="radio"
                        name="corr-current-address-same"
                        checked={sameAsAadhaarChoice === 'yes'}
                        onChange={() =>
                          setDraft((d) => ({
                            ...d,
                            pd_current_address_same_as_aadhaar: 'yes',
                            pd_current_address: String(jobForm?.aad_address ?? ''),
                            pd_current_state: aadCurrentState,
                            pd_current_city: aadCurrentCity === '—' ? '' : aadCurrentCity,
                            pd_current_pincode: aadCurrentPincode,
                          }))
                        }
                      />
                      Yes
                    </label>
                    <label className="inline-flex items-center gap-2 text-sm text-slate-800">
                      <input
                        type="radio"
                        name="corr-current-address-same"
                        checked={sameAsAadhaarChoice === 'no'}
                        onChange={() =>
                          setDraft((d) => ({
                            ...d,
                            pd_current_address_same_as_aadhaar: 'no',
                            pd_current_address: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_address,
                            pd_current_state: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_state,
                            pd_current_city: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_city,
                            pd_current_pincode: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_pincode,
                          }))
                        }
                      />
                      No
                    </label>
                  </div>
                </div>
              )}
              {shouldShow('pd_current_address') && (
                <div className="mt-3">
                  {sameAsAadhaarChoice === 'no' && !currentAddressValue && (
                    <p className="mb-1.5 text-xs text-rose-600">Please add your current address.</p>
                  )}
                  <textarea
                    rows={3}
                    className={`${fieldClass(sameAsAadhaarChoice === 'yes')} resize-none`}
                    value={sameAsAadhaarChoice === 'yes' ? String(jobForm?.aad_address ?? '') : draft.pd_current_address}
                    onChange={(e) => setDraft((d) => ({ ...d, pd_current_address: e.target.value }))}
                    readOnly={sameAsAadhaarChoice === 'yes'}
                    placeholder="Enter your full current address"
                  />
                </div>
              )}
              {shouldShow('pd_current_state') && (
                <div className="mt-3">
                  <label className="mb-1.5 block text-sm font-medium text-slate-800">
                    Current State {isRequired('pd_current_state', true) && <span className="text-rose-500">*</span>}
                  </label>
                  <input
                    type="text"
                    className={fieldClass(sameAsAadhaarChoice === 'yes')}
                    value={sameAsAadhaarChoice === 'yes' ? aadCurrentState : draft.pd_current_state}
                    onChange={(e) => setDraft((d) => ({ ...d, pd_current_state: e.target.value }))}
                    readOnly={sameAsAadhaarChoice === 'yes'}
                    placeholder="Enter current state"
                  />
                </div>
              )}
              {shouldShow('pd_current_city') && (
                <div className="mt-3">
                  <label className="mb-1.5 block text-sm font-medium text-slate-800">
                    Current City {isRequired('pd_current_city', true) && <span className="text-rose-500">*</span>}
                  </label>
                  <input
                    type="text"
                    className={fieldClass(sameAsAadhaarChoice === 'yes')}
                    value={sameAsAadhaarChoice === 'yes' ? (aadCurrentCity === '—' ? '' : aadCurrentCity) : draft.pd_current_city}
                    onChange={(e) => setDraft((d) => ({ ...d, pd_current_city: e.target.value }))}
                    readOnly={sameAsAadhaarChoice === 'yes'}
                    placeholder="Enter current city"
                  />
                </div>
              )}
              {shouldShow('pd_current_pincode') && (
                <div className="mt-3">
                  <label className="mb-1.5 block text-sm font-medium text-slate-800">
                    Current Pincode {isRequired('pd_current_pincode', true) && <span className="text-rose-500">*</span>}
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    className={fieldClass(sameAsAadhaarChoice === 'yes')}
                    value={sameAsAadhaarChoice === 'yes' ? aadCurrentPincode : draft.pd_current_pincode}
                    onChange={(e) => setDraft((d) => ({ ...d, pd_current_pincode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                    readOnly={sameAsAadhaarChoice === 'yes'}
                    placeholder="6-digit pincode"
                  />
                </div>
              )}
            </div>
          )}
          {shouldShow('pd_marital_status') && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-800">
                Marital Status {isRequired('pd_marital_status', true) && <span className="text-rose-500">*</span>}
              </label>
              <FormSelect
                value={draft.pd_marital_status}
                placeholder="Select Marital Status"
                options={MARITAL_OPTIONS}
                onChange={(next) => {
                  setDraft((d) => ({ ...d, pd_marital_status: next, pd_spouse_name: next === 'Married' ? d.pd_spouse_name : '' }));
                }}
              />
            </div>
          )}
          {shouldShow('pd_driving_license') && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-800">
                Do you have a Driving License? {isRequired('pd_driving_license', true) && <span className="text-rose-500">*</span>}
              </label>
              <FormSelect
                value={draft.pd_driving_license}
                placeholder="Select"
                options={DRIVING_OPTIONS}
                onChange={(v) => {
                  setDraft((d) => ({ ...d, pd_driving_license: v }));
                  if (v !== 'Yes') {
                    setLicenseImageUrl('');
                    setLicenseFileName('');
                    setLicenseError('');
                  }
                }}
              />
            </div>
          )}
          {shouldShow('pd_driving_license_url') && needsLicenseImage && (
            <DocUploadField
              label="Upload Driving License Image"
              required={isRequired('pd_driving_license_url', true)}
              inputId="driving-license-file"
              accept="image/*"
              uploading={licenseUploading}
              error={licenseError}
              hint="Max file size: 5MB. Supported: image/*"
              url={licenseImageUrl}
              uploadedFileName={licenseFileName}
              onRemove={handleRemoveLicenseFile}
              removing={licenseRemoving}
              onChange={handleLicenseFile}
            />
          )}
          {(shouldShow('pd_emergency_contact_name') ||
            shouldShow('pd_alternate_number') ||
            shouldShow('pd_emergency_contact_relation')) && (
            <div className="space-y-3">
              <h4 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-700">Emergency Contact</h4>
              <div className="space-y-3">
                {shouldShow('pd_emergency_contact_name') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      Name {isRequired('pd_emergency_contact_name', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      type="text"
                      className={fieldClass(false)}
                      placeholder="Enter emergency contact name"
                      value={draft.pd_emergency_contact_name}
                      onChange={(e) => setDraft((d) => ({ ...d, pd_emergency_contact_name: e.target.value }))}
                    />
                  </div>
                )}
                {shouldShow('pd_alternate_number') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      Number {isRequired('pd_alternate_number', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={10}
                      className={fieldClass(false)}
                      placeholder="10-digit emergency contact number"
                      value={draft.pd_alternate_number}
                      onChange={(e) => setDraft((d) => ({ ...d, pd_alternate_number: normalizeMobile(e.target.value) }))}
                    />
                  </div>
                )}
                {shouldShow('pd_emergency_contact_relation') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">
                      Relation {isRequired('pd_emergency_contact_relation', true) && <span className="text-rose-500">*</span>}
                    </label>
                    <FormSelect
                      value={draft.pd_emergency_contact_relation}
                      placeholder="Select Relation"
                      options={RELATION_OPTIONS}
                      onChange={(next) => setDraft((d) => ({ ...d, pd_emergency_contact_relation: next }))}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        <FormPendingAlert pending={pendingRequirements} message={error} />
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-2 w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? 'Saving...' : 'Next'}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <div className="flex items-center gap-2 text-slate-900">
          <IconUser className="h-7 w-7 text-indigo-600" />
          <h2 className="text-xl font-bold sm:text-2xl">Personal</h2>
        </div>
        <p className="mt-2 text-sm text-slate-600">Some fields are auto-filled from Aadhaar and can&apos;t be edited.</p>
      </div>

      <div className="space-y-5">
          <div className="cursor-not-allowed">
            <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
              Full Name (As per Aadhaar) <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              readOnly
              tabIndex={-1}
              className={fieldClass(true)}
              value={jobForm.aad_name ?? ''}
            />
          </div>
          <div className="cursor-not-allowed">
            <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
              Current Mobile Number <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <input
                type="text"
                readOnly
                tabIndex={-1}
                className={`${fieldClass(true)} pr-11 tabular-nums`}
                value={mobile}
              />
              <IconCheckCircle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-emerald-500" />
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">
              Alternate Mobile Number
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={10}
              autoComplete="tel"
              className={`${fieldClass(false)} tabular-nums`}
              placeholder="10-digit alternate mobile number (optional)"
              value={draft.pd_secondary_mobile}
              onChange={(e) =>
                setDraft((d) => ({ ...d, pd_secondary_mobile: normalizeMobile(e.target.value) }))
              }
            />
          </div>
          <ContactVerificationField
            label="Email Address"
            required
            value={draft.email}
            onValueChange={(next) => {
              setDraft((d) => ({ ...d, email: next }));
              setEmailVerified(false);
              setEmailOtpSent(false);
              setEmailOtp('');
              setEmailVerifyError('');
            }}
            verified={emailVerified}
            inputType="email"
            placeholder="example@example.com"
            otp={emailOtp}
            onOtpChange={setEmailOtp}
            otpSent={emailOtpSent}
            onSendOtp={handleSendEmailOtp}
            onVerifyOtp={handleVerifyEmailOtp}
            sendingOtp={emailSending}
            verifyingOtp={emailVerifying}
            error={emailVerifyError}
            showDemoOtpHint
            normalizeInput={normalizeEmail}
          />
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">
              Father&apos;s/Guardian Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              className={fieldClass(false)}
              placeholder="Enter father's name"
              value={draft.pd_father_name}
              onChange={(e) => setDraft((d) => ({ ...d, pd_father_name: e.target.value }))}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">
              Mother&apos;s Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              className={fieldClass(false)}
              placeholder="Enter mother's name"
              value={draft.pd_mother_name}
              onChange={(e) => setDraft((d) => ({ ...d, pd_mother_name: e.target.value }))}
            />
          </div>
          <div className="cursor-not-allowed">
            <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
              Complete Address (As per Aadhaar) <span className="text-rose-500">*</span>
            </label>
            <textarea
              readOnly
              tabIndex={-1}
              rows={3}
              className={`${fieldClass(true)} resize-none`}
              value={jobForm.aad_address ?? ''}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-3">
            <div className={`${FIELD_WRAP} cursor-not-allowed`}>
              <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
                Date of Birth <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                readOnly
                tabIndex={-1}
                className={`${fieldClass(true)} tabular-nums`}
                value={formatAadDob(jobForm.aad_dob)}
              />
            </div>
            <div className="cursor-not-allowed">
              <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">Gender</label>
              <input
                type="text"
                readOnly
                tabIndex={-1}
                className={fieldClass(true)}
                value={formatAadGender(jobForm.aad_gender)}
              />
            </div>
            <div className="cursor-not-allowed">
              <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">Age</label>
              <input type="text" readOnly tabIndex={-1} className={fieldClass(true)} value={ageDisplay} placeholder="—" />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">
              Marital Status <span className="text-rose-500">*</span>
            </label>
            <FormSelect
              value={draft.pd_marital_status}
              placeholder="Select Marital Status"
              options={MARITAL_OPTIONS}
              onChange={(next) => {
                setDraft((d) => ({ ...d, pd_marital_status: next, pd_spouse_name: next === 'Married' ? d.pd_spouse_name : '' }));
              }}
            />
          </div>
          {isMarried && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">
                {spouseLabel} (If married) <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                className={fieldClass(false)}
                placeholder={`Enter ${spouseLabel.toLowerCase()}`}
                value={draft.pd_spouse_name}
                onChange={(e) => setDraft((d) => ({ ...d, pd_spouse_name: e.target.value }))}
              />
            </div>
          )}
          {shouldShow('pd_driving_license') && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">
                Do you have a Driving License? <span className="text-rose-500">*</span>
              </label>
              <FormSelect
                value={draft.pd_driving_license}
                placeholder="Select"
                options={DRIVING_OPTIONS}
                onChange={(v) => {
                  setDraft((d) => ({ ...d, pd_driving_license: v }));
                  if (v !== 'Yes') {
                    setLicenseImageUrl('');
                    setLicenseFileName('');
                    setLicenseError('');
                  }
                }}
              />
            </div>
          )}

          {shouldShow('pd_driving_license_url') && needsLicenseImage && (
            <DocUploadField
              label="Upload Driving License Image"
              required
              inputId="driving-license-file"
              accept="image/*"
              uploading={licenseUploading}
              error={licenseError}
              hint="Max file size: 5MB. Supported: image/* (JPEG, PNG, WebP, GIF, HEIC, etc.)"
              url={licenseImageUrl}
              uploadedFileName={licenseFileName}
              onRemove={handleRemoveLicenseFile}
              removing={licenseRemoving}
              onChange={handleLicenseFile}
            />
          )}

          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-3">
            <div className={`${FIELD_WRAP} cursor-not-allowed`}>
              <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
                City <span className="text-rose-500">*</span>
              </label>
              <input type="text" readOnly tabIndex={-1} className={fieldClass(true)} value={cityFromJobForm(jobForm)} />
            </div>
            <div className="cursor-not-allowed">
              <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
                State <span className="text-rose-500">*</span>
              </label>
              <input type="text" readOnly tabIndex={-1} className={fieldClass(true)} value={jobForm.aad_state ?? ''} />
            </div>
            <div className="cursor-not-allowed">
              <label className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700">
                Pincode <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                readOnly
                tabIndex={-1}
                className={`${fieldClass(true)} tabular-nums`}
                value={jobForm.aad_pincode ?? ''}
              />
            </div>
          </div>

          <div className={SECTION_DIVIDER}>
            <h4 className="mb-3 text-base font-bold text-slate-900">Current Address</h4>
            <p className="mb-2 text-sm font-medium text-slate-700">
              Same as Aadhaar Address? <span className="text-rose-500">*</span>
            </p>
            <div className="mb-3 flex items-center gap-5">
              <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-slate-800">
                <input
                  type="radio"
                  name="current-address-same"
                  checked={sameAsAadhaarChoice === 'yes'}
                  onChange={() =>
                    setDraft((d) => ({
                      ...d,
                      pd_current_address_same_as_aadhaar: 'yes',
                      pd_current_address: String(jobForm?.aad_address ?? ''),
                      pd_current_state: aadCurrentState,
                      pd_current_city: aadCurrentCity === '—' ? '' : aadCurrentCity,
                      pd_current_pincode: aadCurrentPincode,
                    }))
                  }
                  className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Yes
              </label>
              <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-slate-800">
                <input
                  type="radio"
                  name="current-address-same"
                  checked={sameAsAadhaarChoice === 'no'}
                  onChange={() =>
                    setDraft((d) => ({
                      ...d,
                      pd_current_address_same_as_aadhaar: 'no',
                      pd_current_address: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_address,
                      pd_current_state: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_state,
                      pd_current_city: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_city,
                      pd_current_pincode: d.pd_current_address_same_as_aadhaar === 'yes' ? '' : d.pd_current_pincode,
                    }))
                  }
                  className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                No
              </label>
            </div>
            {sameAsAadhaarChoice === 'no' && !currentAddressValue && (
              <p className="mb-1.5 text-xs text-rose-600">Please add your current address.</p>
            )}
            <textarea
              rows={3}
              className={`${fieldClass(sameAsAadhaarChoice === 'yes')} resize-none`}
              value={sameAsAadhaarChoice === 'yes' ? String(jobForm?.aad_address ?? '') : draft.pd_current_address}
              onChange={(e) => setDraft((d) => ({ ...d, pd_current_address: e.target.value }))}
              readOnly={sameAsAadhaarChoice === 'yes'}
              placeholder="Enter your current address"
            />
            <div className="mt-3 grid grid-cols-1 gap-4 min-[480px]:grid-cols-3">
              <div className={FIELD_WRAP}>
                <label className="mb-1.5 block text-sm font-medium text-slate-700">
                  Current State <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  className={fieldClass(sameAsAadhaarChoice === 'yes')}
                  value={sameAsAadhaarChoice === 'yes' ? aadCurrentState : draft.pd_current_state}
                  onChange={(e) => setDraft((d) => ({ ...d, pd_current_state: e.target.value }))}
                  readOnly={sameAsAadhaarChoice === 'yes'}
                  placeholder="Enter current state"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-slate-700">
                  Current City <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  className={fieldClass(sameAsAadhaarChoice === 'yes')}
                  value={sameAsAadhaarChoice === 'yes' ? (aadCurrentCity === '—' ? '' : aadCurrentCity) : draft.pd_current_city}
                  onChange={(e) => setDraft((d) => ({ ...d, pd_current_city: e.target.value }))}
                  readOnly={sameAsAadhaarChoice === 'yes'}
                  placeholder="Enter current city"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-slate-700">
                  Pincode <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  className={fieldClass(sameAsAadhaarChoice === 'yes')}
                  value={sameAsAadhaarChoice === 'yes' ? aadCurrentPincode : draft.pd_current_pincode}
                  onChange={(e) => setDraft((d) => ({ ...d, pd_current_pincode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                  readOnly={sameAsAadhaarChoice === 'yes'}
                  placeholder="6-digit pincode"
                />
              </div>
            </div>
          </div>

          <div className={SECTION_DIVIDER}>
            <h4 className="mb-3 text-base font-bold text-slate-900">Emergency Contact</h4>
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-slate-700">
                  Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  className={fieldClass(false)}
                  placeholder="Enter emergency contact name"
                  value={draft.pd_emergency_contact_name}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, pd_emergency_contact_name: e.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-slate-700">
                  Number <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  className={fieldClass(false)}
                  placeholder="10-digit emergency contact number"
                  value={draft.pd_alternate_number}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, pd_alternate_number: normalizeMobile(e.target.value) }))
                  }
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-slate-700">
                  Relation <span className="text-rose-500">*</span>
                </label>
                <FormSelect
                  value={draft.pd_emergency_contact_relation}
                  placeholder="Select Relation"
                  options={RELATION_OPTIONS}
                  onChange={(next) =>
                    setDraft((d) => ({ ...d, pd_emergency_contact_relation: next }))
                  }
                />
              </div>
            </div>
          </div>

        <FormPendingAlert pending={pendingRequirements} message={error} />

        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="mt-2 w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? 'Saving...' : 'Next'}
        </button>
      </div>
    </div>
  );
}

export default function OnboardingForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const employeeId = searchParams.get('employee_id') || '';
  const resumeMode = searchParams.get('resume') === 'true';
  const resumeStep = searchParams.get('step') || '';
  const digilockerTxnFromQuery = String(
    searchParams.get('unifiedTransactionId') ||
      searchParams.get('unified_transaction_id') ||
      searchParams.get('transactionId') ||
      searchParams.get('transaction_id') ||
      searchParams.get('txnId') ||
      ''
  ).trim();
  // Digitap/ProfileX often return with unified_transaction_id and may drop aadhaar_digilocker=done.
  const digilockerReturn =
    searchParams.get('aadhaar_digilocker') === 'done' || Boolean(digilockerTxnFromQuery);
  const mobileFromQuery = normalizeMobile(searchParams.get('mobile') || '');
  const employeeSpecificLink = Boolean(employeeId);

  const DIGILOCKER_PENDING_KEY = 'aadhaar_digilocker_pending';

  const [mobile, setMobile] = useState(() => (TEN_DIGIT_REGEX.test(mobileFromQuery) ? mobileFromQuery : ''));
  const [mobileVerified, setMobileVerified] = useState(false);
  const [mobileSubmitting, setMobileSubmitting] = useState(false);
  const [mobileError, setMobileError] = useState('');
  const [prefillLoading, setPrefillLoading] = useState(employeeSpecificLink);

  const [aadhaar, setAadhaar] = useState('');
  const [aadhaarPhase, setAadhaarPhase] = useState(null);
  const [otp, setOtp] = useState('');
  const [aadhaarSubmitting, setAadhaarSubmitting] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [aadhaarError, setAadhaarError] = useState('');
  const [digilockerCompleting, setDigilockerCompleting] = useState(false);
  // Full Aadhaar number typed before DigiLocker (DigiLocker only returns the last 4 digits).
  const [digilockerAadhaar, setDigilockerAadhaar] = useState('');
  const digilockerAadhaarError = aadhaarNumberError(digilockerAadhaar);

  const [aadhaarComplete, setAadhaarComplete] = useState(false);
  const [aadhaarKyc, setAadhaarKyc] = useState(null);
  const [aadhaarResumeFlow, setAadhaarResumeFlow] = useState(false);

  const [formView, setFormView] = useState('onboarding');
  const [jobFormRow, setJobFormRow] = useState(null);
  const [proceedLoading, setProceedLoading] = useState(false);
  const [proceedError, setProceedError] = useState('');
  const correctionModeActive =
    resumeMode && String(jobFormRow?.review_status ?? '').trim() === 'CORRECTION_REQUESTED';

  const visibleSteps = (() => {
    if (!correctionModeActive || !jobFormRow) return STEP_ORDER;
    const editable = new Set(Array.isArray(jobFormRow.editable_fields) ? jobFormRow.editable_fields : []);
    const hasEditableForStep = (step) => {
      const rules = STEP_PREFIX_RULES[step] || [];
      for (const field of editable) {
        const f = String(field ?? '').trim();
        if (!f) continue;
        if (rules.some((prefix) => (prefix.endsWith('_') ? f.startsWith(prefix) : f === prefix))) return true;
      }
      return false;
    };
    const hasOptionalMissingForStep = (step) => {
      const optionalFields = STEP_OPTIONAL_FIELDS[step] || [];
      return optionalFields.some((k) => isEmptyForCorrection(jobFormRow?.[k]));
    };
    // The form cannot be resubmitted without the Aadhaar number, which is entered in the KYC step.
    const needsAadhaarNumber = (step) => step === 'kyc' && !hasAadhaarNumber(jobFormRow);
    const filtered = STEP_ORDER.filter(
      (step) => hasEditableForStep(step) || hasOptionalMissingForStep(step) || needsAadhaarNumber(step)
    );
    if (filtered.length === 0) return ['personal', 'photo'];
    if (!filtered.includes('photo')) filtered.push('photo');
    return filtered;
  })();

  const nextVisibleStep = (current) => {
    const idx = visibleSteps.indexOf(current);
    if (idx < 0) return visibleSteps[0] || 'personal';
    return visibleSteps[idx + 1] || current;
  };

  const previousVisibleStep = (current) => {
    const idx = visibleSteps.indexOf(current);
    if (idx <= 0) return current;
    return visibleSteps[idx - 1] || current;
  };
  const correctionConfigForStep = (step) => {
    if (!correctionModeActive || !jobFormRow) {
      return { active: false, visibleFields: new Set(), requiredFields: new Set() };
    }
    const requiredFields = new Set(
      (Array.isArray(jobFormRow.editable_fields) ? jobFormRow.editable_fields : []).filter((f) =>
        (STEP_ALL_FIELDS[step] || []).includes(String(f ?? '').trim())
      )
    );
    const visibleFields = new Set(requiredFields);
    requiredFields.delete('pd_secondary_mobile');
    if (step === 'personal') {
      if (!String(jobFormRow?.pd_emergency_contact_name ?? '').trim()) {
        visibleFields.add('pd_emergency_contact_name');
        requiredFields.add('pd_emergency_contact_name');
      }
      if (!String(jobFormRow?.pd_emergency_contact_relation ?? '').trim()) {
        visibleFields.add('pd_emergency_contact_relation');
        requiredFields.add('pd_emergency_contact_relation');
      }
      if (!TEN_DIGIT_REGEX.test(String(jobFormRow?.pd_alternate_number ?? ''))) {
        visibleFields.add('pd_alternate_number');
        requiredFields.add('pd_alternate_number');
      }
      if (jobFormRow?.email_verified !== true || !EMAIL_REGEX.test(normalizeEmail(jobFormRow?.email))) {
        visibleFields.add('email');
        requiredFields.add('email');
      }
      const sameAsAad = jobFormRow?.pd_current_address_same_as_aadhaar;
      const sameAsAadChoice =
        sameAsAad === true || String(sameAsAad).toLowerCase() === 'true'
          ? 'yes'
          : sameAsAad === false || String(sameAsAad).toLowerCase() === 'false'
            ? 'no'
            : '';
      if (!sameAsAadChoice) {
        visibleFields.add('pd_current_address_same_as_aadhaar');
        requiredFields.add('pd_current_address_same_as_aadhaar');
      }
      if (sameAsAadChoice === 'no' && !String(jobFormRow?.pd_current_address ?? '').trim()) {
        visibleFields.add('pd_current_address');
        requiredFields.add('pd_current_address');
      }
    }
    if (step === 'photo' && clientShowsStatutoryCompliance(jobFormRow)) {
      const hasPfUanNumber = TWELVE_DIGIT_REGEX.test(String(jobFormRow?.bp_pf_uan_number ?? ''));
      if (!hasPfUanNumber) {
        visibleFields.add('bp_pf_uan_number');
        requiredFields.add('bp_pf_uan_number');
        visibleFields.add('bp_pf_uan_face_auth_screenshot_url');
        requiredFields.add('bp_pf_uan_face_auth_screenshot_url');
      } else if (!String(jobFormRow?.bp_pf_uan_face_auth_screenshot_url ?? '').trim()) {
        visibleFields.add('bp_pf_uan_face_auth_screenshot_url');
        requiredFields.add('bp_pf_uan_face_auth_screenshot_url');
      }
    }
    for (const optionalField of STEP_OPTIONAL_FIELDS[step] || []) {
      if (
        isStatutoryOnboardingField(optionalField) &&
        !clientShowsStatutoryCompliance(jobFormRow)
      ) {
        continue;
      }
      if (isEmptyForCorrection(jobFormRow?.[optionalField])) {
        visibleFields.add(optionalField);
      }
    }
    if (!clientShowsStatutoryCompliance(jobFormRow)) {
      for (const field of requiredFields) {
        if (isStatutoryOnboardingField(field)) requiredFields.delete(field);
      }
      for (const field of visibleFields) {
        if (isStatutoryOnboardingField(field)) visibleFields.delete(field);
      }
    }
    return { active: true, visibleFields, requiredFields };
  };

  const navigateToStatus = (mobileValue) => {
    const q = new URLSearchParams();
    q.set('mobile', mobileValue || mobile);
    if (employeeId) q.set('employee_id', employeeId);
    navigate(`/onboarding-status?${q.toString()}`);
  };

  const resolveResumeFormView = () => {
    const requested = resumeStep === 'qualification' || resumeStep === 'kyc' || resumeStep === 'photo' ? resumeStep : 'personal';
    if (visibleSteps.includes(requested)) return requested;
    return visibleSteps[0] || 'personal';
  };

  const hasValidMobile = TEN_DIGIT_REGEX.test(mobile);
  const hasValidOtp = SIX_DIGIT_REGEX.test(otp);

  const clearDigilockerQueryParams = () => {
    try {
      sessionStorage.removeItem(DIGILOCKER_PENDING_KEY);
    } catch {
      /* ignore */
    }
    const next = new URLSearchParams(searchParams);
    next.delete('aadhaar_digilocker');
    next.delete('unifiedTransactionId');
    next.delete('unified_transaction_id');
    next.delete('transactionId');
    next.delete('transaction_id');
    next.delete('txnId');
    const qs = next.toString();
    navigate(`/onboardingform${qs ? `?${qs}` : ''}`, { replace: true });
  };

  const readDigilockerPending = () => {
    try {
      const raw = sessionStorage.getItem(DIGILOCKER_PENDING_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      const at = Number(parsed.at || 0);
      // Ignore stale pending sessions older than 2 hours.
      if (at && Date.now() - at > 2 * 60 * 60 * 1000) {
        sessionStorage.removeItem(DIGILOCKER_PENDING_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  };

  const applyAadhaarVerificationResult = async (result) => {
    if (result?.aadhaar_number) {
      setAadhaar(normalizeAadhaar(result.aadhaar_number));
    }

    let nextKyc = aadhaarKycFromForm(result?.aadhaarDetails) ?? null;
    try {
      const { form } = await api.getJobAppForm({ mobile, employeeId });
      if (form?.aadhaar_number) setAadhaar(normalizeAadhaar(form.aadhaar_number));
      nextKyc = aadhaarKycFromForm(form) ?? nextKyc;
    } catch {
      // Ignore refresh failures; verification already succeeded.
    }

    if (!nextKyc?.aad_name) {
      setAadhaarKyc(null);
      setAadhaarComplete(false);
      setAadhaarResumeFlow(false);
      setAadhaarPhase('digilocker');
      setAadhaarError(
        'Aadhaar was verified but KYC details were not returned. Please verify via Digilocker again.'
      );
      return false;
    }

    setAadhaarKyc(nextKyc);
    setAadhaarComplete(true);
    return true;
  };

  const setupAadhaarStepFromForm = (form) => {
    const savedAadhaar = normalizeAadhaar(form?.aadhaar_number ?? '');
    const savedKyc = aadhaarKycFromForm(form);
    const verifiedWithKyc =
      form?.aadhaar_verified === true && Boolean(savedKyc?.aad_name);
    // Verified + KYC means complete. The full number is now typed before DigiLocker, so a saved
    // 12-digit number no longer means the old OTP path; returning employees are not asked for an
    // Aadhaar OTP again (the resume-OTP screens below stay for that old path but are not entered).
    const canUseResumeFlow = false;

    setAadhaar(savedAadhaar);
    setOtp('');
    setAadhaarError('');

    if (canUseResumeFlow) {
      setAadhaarComplete(false);
      setAadhaarResumeFlow(true);
      setAadhaarPhase('resume_input');
      setAadhaarKyc(savedKyc);
      return;
    }

    if (verifiedWithKyc) {
      setAadhaarResumeFlow(false);
      setAadhaarKyc(savedKyc);
      setAadhaarComplete(true);
      setAadhaarPhase(null);
      return;
    }

    // DigiLocker details saved but not verified: the typed number did not match its last 4 digits.
    if (form?.aadhaar_verified === false && savedKyc?.aad_name) {
      setAadhaarComplete(false);
      setAadhaarResumeFlow(false);
      setAadhaarKyc(null);
      setAadhaarPhase('fix_number');
      setAadhaarError(
        'The Aadhaar number you entered does not match the Aadhaar verified on DigiLocker. Please correct it.'
      );
      return;
    }

    setAadhaarComplete(false);
    setAadhaarResumeFlow(false);
    setAadhaarKyc(null);
    setAadhaarPhase('digilocker');
  };

  useEffect(() => {
    if (!employeeSpecificLink) {
      setPrefillLoading(false);
      return;
    }

    let cancelled = false;
    const loadEmployeeSummary = async () => {
      setPrefillLoading(true);
      setMobileError('');
      try {
        const result = await api.getOnboardingEmployeeSummary({ employeeId });
        const fetchedMobile = normalizeMobile(result?.employee?.mobile ?? '');
        if (!TEN_DIGIT_REGEX.test(fetchedMobile)) {
          throw new Error('Could not load a valid mobile number for this onboarding link.');
        }
        if (cancelled) return;
        const { form } = await api.getJobAppForm({ mobile: fetchedMobile, employeeId });
        const reviewStatus = String(form?.review_status ?? '').trim();
        const submitted = String(form?.submission_status ?? '').trim() === 'Submitted';
        const isFinalized = reviewStatus === 'APPROVED' || reviewStatus === 'REJECTED';
        const isWaitingForPm = submitted && reviewStatus !== 'CORRECTION_REQUESTED';
        if (isFinalized || isWaitingForPm) {
          navigateToStatus(fetchedMobile);
          return;
        }
        setMobile(fetchedMobile);
        setMobileVerified(true);
        if (resumeMode && reviewStatus === 'CORRECTION_REQUESTED') {
          setAadhaarResumeFlow(false);
          setAadhaarComplete(true);
          setJobFormRow(form);
          setFormView(resolveResumeFormView());
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        // Digilocker return effect owns Aadhaar completion; don't reset mid-callback.
        if (digilockerReturn) return;
        setupAadhaarStepFromForm(form);
      } catch (err) {
        if (cancelled) return;
        setMobileError(err.message || 'Unable to validate this onboarding link right now.');
      } finally {
        if (cancelled) return;
        setPrefillLoading(false);
      }
    };
    loadEmployeeSummary();

    return () => {
      cancelled = true;
    };
  }, [employeeId, employeeSpecificLink, digilockerReturn]);

  const handleMobileContinue = async () => {
    if (!hasValidMobile || mobileSubmitting) return;
    setMobileSubmitting(true);
    setMobileError('');
    try {
      const result = await api.lookupOnboardingMobile({ mobile, employeeId });
      if (!result.matched) {
        setMobileError('This mobile number is not associated with a valid onboarding form.');
        return;
      }
      const { form } = await api.getJobAppForm({ mobile, employeeId });
      const reviewStatus = String(form?.review_status ?? '').trim();
      const submitted = String(form?.submission_status ?? '').trim() === 'Submitted';
      const isFinalized = reviewStatus === 'APPROVED' || reviewStatus === 'REJECTED';
      const isWaitingForPm = submitted && reviewStatus !== 'CORRECTION_REQUESTED';
      if (isFinalized || isWaitingForPm) {
        navigateToStatus(mobile);
        return;
      }
      if (resumeMode && reviewStatus === 'CORRECTION_REQUESTED') {
        setMobileVerified(true);
        setAadhaarResumeFlow(false);
        setAadhaarComplete(true);
        setJobFormRow(form);
        setFormView(resolveResumeFormView());
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      setMobileVerified(true);
      setupAadhaarStepFromForm(form);
    } catch (err) {
      setMobileError(err.message || 'Unable to verify mobile number right now.');
    } finally {
      setMobileSubmitting(false);
    }
  };

  const handleStartAadhaarDigilocker = async () => {
    if (aadhaarSubmitting || !mobileVerified) return;
    if (digilockerAadhaarError) {
      setAadhaarPhase('digilocker');
      setAadhaarError(digilockerAadhaarError);
      return;
    }
    setAadhaarSubmitting(true);
    setAadhaarError('');
    try {
      const result = await api.startAadhaarDigilocker({
        mobile,
        employeeId,
        aadhaarNumber: aadhaarDigits(digilockerAadhaar),
      });
      const digilockerUrl = String(result?.digilockerUrl ?? '').trim();
      if (!digilockerUrl) {
        throw new Error('Digilocker did not return a redirect URL.');
      }
      try {
        sessionStorage.setItem(
          DIGILOCKER_PENDING_KEY,
          JSON.stringify({
            mobile,
            employeeId: employeeId || null,
            uniqueId: result?.uniqueId || null,
            unifiedTransactionId: result?.unifiedTransactionId || null,
            at: Date.now(),
          })
        );
      } catch {
        /* ignore quota / private mode */
      }
      window.location.assign(digilockerUrl);
    } catch (err) {
      setAadhaarError(err.message || 'Could not start Digilocker verification. Try again.');
      setAadhaarSubmitting(false);
    }
  };

  const handleConfirmDigilockerNumber = async () => {
    if (aadhaarSubmitting) return;
    if (digilockerAadhaarError) {
      setAadhaarError(digilockerAadhaarError);
      return;
    }
    setAadhaarSubmitting(true);
    setAadhaarError('');
    try {
      const result = await api.confirmDigilockerAadhaarNumber({
        mobile,
        employeeId,
        aadhaarNumber: aadhaarDigits(digilockerAadhaar),
      });
      const ok = await applyAadhaarVerificationResult(result);
      if (ok) setAadhaarPhase(null);
    } catch (err) {
      setAadhaarError(err.message || 'Could not confirm the Aadhaar number. Try again.');
    } finally {
      setAadhaarSubmitting(false);
    }
  };

  const handleSendAadhaarResumeOtp = async () => {
    if (aadhaarSubmitting || !mobileVerified) return;
    setAadhaarSubmitting(true);
    setAadhaarError('');
    try {
      await api.sendAadhaarResumeOtp({ mobile, employeeId });
      setOtp('');
      setAadhaarPhase('resume_otp');
    } catch (err) {
      setAadhaarError(err.message || 'Could not send OTP. Try again.');
    } finally {
      setAadhaarSubmitting(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (otpVerifying || !aadhaarResumeFlow) return;
    if (!hasValidOtp) {
      setAadhaarError('Enter the 6-digit OTP sent to your mobile before verifying.');
      return;
    }
    setOtpVerifying(true);
    setAadhaarError('');
    try {
      const result = await api.verifyAadhaarResumeOtp({ mobile, employeeId, otp });
      await applyAadhaarVerificationResult(result);
    } catch (err) {
      setAadhaarError(err.message || 'Verification failed.');
    } finally {
      setOtpVerifying(false);
    }
  };

  useEffect(() => {
    if (digilockerCompleting || aadhaarComplete) return;

    const pending = readDigilockerPending();
    const shouldComplete = digilockerReturn || Boolean(pending);
    if (!shouldComplete) return;

    let cancelled = false;
    const finishDigilocker = async () => {
      const pendingMobile = normalizeMobile(pending?.mobile || '');
      const resolvedMobile = TEN_DIGIT_REGEX.test(mobile)
        ? mobile
        : TEN_DIGIT_REGEX.test(mobileFromQuery)
          ? mobileFromQuery
          : TEN_DIGIT_REGEX.test(pendingMobile)
            ? pendingMobile
            : '';
      const resolvedEmployeeId = employeeId || String(pending?.employeeId || '').trim() || '';
      const resolvedTxn =
        digilockerTxnFromQuery ||
        String(pending?.unifiedTransactionId || '').trim() ||
        '';

      if (!TEN_DIGIT_REGEX.test(resolvedMobile)) {
        setAadhaarError('Missing mobile number after Digilocker return. Please start again.');
        setAadhaarPhase('digilocker');
        return;
      }

      setDigilockerCompleting(true);
      setAadhaarError('');
      setMobile(resolvedMobile);
      setMobileVerified(true);
      try {
        const result = await api.completeAadhaarDigilocker({
          mobile: resolvedMobile,
          employeeId: resolvedEmployeeId,
          unifiedTransactionId: resolvedTxn || null,
        });
        if (cancelled) return;
        const ok = await applyAadhaarVerificationResult(result);
        if (ok) clearDigilockerQueryParams();
      } catch (err) {
        if (cancelled) return;
        setAadhaarResumeFlow(false);
        setAadhaarPhase(err.code === 'AADHAAR_LAST4_MISMATCH' ? 'fix_number' : 'digilocker');
        setAadhaarError(err.message || 'Could not complete Digilocker verification. Please try again.');
        clearDigilockerQueryParams();
      } finally {
        if (!cancelled) setDigilockerCompleting(false);
      }
    };

    finishDigilocker();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on Digilocker return / pending session
  }, [digilockerReturn]);

  const handleProceedToPersonal = async () => {
    setProceedError('');
    setProceedLoading(true);
    try {
      const { form } = await api.getJobAppForm({ mobile, employeeId });
      const reviewStatus = String(form?.review_status ?? '').trim();
      const submitted = String(form?.submission_status ?? '').trim() === 'Submitted';
      const isFinalized = reviewStatus === 'APPROVED' || reviewStatus === 'REJECTED';
      const isWaitingForPm = submitted && reviewStatus !== 'CORRECTION_REQUESTED';
      if (isFinalized || isWaitingForPm) {
        navigateToStatus(mobile);
        return;
      }
      setJobFormRow(form);
      setFormView(resumeMode ? resolveResumeFormView() : 'personal');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setProceedError(err.message || 'Could not load personal details.');
    } finally {
      setProceedLoading(false);
    }
  };

  return (
    <div className="min-h-screen max-w-[100vw] overflow-x-hidden bg-[#F5F6FA]">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl min-w-0 items-center justify-between gap-3 px-4 py-3.5 sm:py-4">
          <h1 className="min-w-0 truncate text-lg font-bold text-slate-900 sm:text-xl">Onboarding Form</h1>
          <button
            type="button"
            className="inline-flex shrink-0 min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
          >
            English
            <svg className="h-3.5 w-3.5 text-slate-500" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
              <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
            </svg>
          </button>
        </div>
      </header>

      <main className={FORM_SHELL}>
        {formView === 'photo' && jobFormRow ? (
          <BankPhotoForm
              jobForm={jobFormRow}
              mobile={mobile}
              employeeId={employeeId}
              correction={correctionConfigForStep('photo')}
              onPrevious={() => {
                setFormView(previousVisibleStep('photo'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onSubmitted={(form) => {
                setJobFormRow(form);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onGoToStatus={() => navigateToStatus(mobile)}
            />
        ) : formView === 'kyc' && jobFormRow ? (
          <KycDocumentsForm
              jobForm={jobFormRow}
              mobile={mobile}
              employeeId={employeeId}
              correction={correctionConfigForStep('kyc')}
              onPrevious={() => {
                setFormView(previousVisibleStep('kyc'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onSaveSuccess={(form) => {
                setJobFormRow(form);
                setFormView(nextVisibleStep('kyc'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
        ) : formView === 'qualification' && jobFormRow ? (
          <QualificationForm
              jobForm={jobFormRow}
              mobile={mobile}
              employeeId={employeeId}
              correction={correctionConfigForStep('qualification')}
              onPrevious={() => {
                setFormView(previousVisibleStep('qualification'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onSaveSuccess={(form) => {
                setJobFormRow(form);
                setFormView(nextVisibleStep('qualification'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
        ) : formView === 'personal' && jobFormRow ? (
          <>
            <FormStepper currentStep={1} />
            <PersonalDetailsForm
              jobForm={jobFormRow}
              mobile={mobile}
              employeeId={employeeId}
              correction={correctionConfigForStep('personal')}
              onSaveSuccess={(form) => {
                setJobFormRow(form);
                setFormView(nextVisibleStep('personal'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
          </>
        ) : (
          <div>
            <div className="mb-8 text-left">
              <span className="mb-3 inline-block rounded-md bg-emerald-100 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-emerald-800">
                Onboarding Portal
              </span>
              <h2 className="mb-2 text-2xl font-bold text-slate-900 sm:text-3xl">Welcome to Our Job Portal</h2>
              <p className="text-sm text-slate-600 sm:text-base">
                {prefillLoading
                  ? 'Validating your secure onboarding link...'
                  : !mobileVerified
                  ? 'Please enter your mobile number to begin your application'
                  : aadhaarComplete
                    ? 'Your Aadhaar has been verified. Review your details below.'
                    : digilockerCompleting
                      ? 'Completing Digilocker verification...'
                      : aadhaarResumeFlow
                        ? 'Aadhaar already verified. Confirm with OTP to continue.'
                        : 'Verify your Aadhaar via Digilocker to continue your application'}
              </p>
            </div>

            <div className="mx-auto max-w-xl">
              <div className={mobileVerified ? 'cursor-not-allowed' : undefined}>
                <label
                  htmlFor="onboarding-mobile"
                  className={`mb-1.5 block text-sm font-medium text-slate-700 ${mobileVerified ? 'cursor-inherit' : ''}`}
                >
                  Mobile Number <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    id="onboarding-mobile"
                    type="text"
                    value={mobile}
                    onChange={(e) => {
                      if (employeeSpecificLink || mobileVerified || prefillLoading) return;
                      setMobile(normalizeMobile(e.target.value));
                    }}
                    inputMode="numeric"
                    maxLength={10}
                    readOnly={employeeSpecificLink || mobileVerified || prefillLoading}
                    className={`w-full rounded-lg border px-3.5 py-3 text-base tabular-nums text-slate-900 ${
                      mobileVerified || employeeSpecificLink || prefillLoading ? 'pr-11' : ''
                    } ${
                      employeeSpecificLink || mobileVerified || prefillLoading
                        ? 'cursor-not-allowed select-none border-slate-200 bg-white'
                        : 'border-slate-300 bg-white'
                    }`}
                    placeholder={employeeSpecificLink ? 'Registered mobile number' : 'Enter 10-digit mobile number'}
                  />
                  {(mobileVerified || (employeeSpecificLink && hasValidMobile)) && (
                    <IconCheckCircle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-emerald-500" />
                  )}
                </div>

                {!mobileVerified && !employeeSpecificLink && !prefillLoading && (
                  <button
                    type="button"
                    onClick={handleMobileContinue}
                    disabled={!hasValidMobile || mobileSubmitting}
                    className="mt-5 w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {mobileSubmitting ? 'Checking...' : 'Continue'}
                  </button>
                )}

                {mobileVerified && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-emerald-900">
                    <IconCheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                    <p className="text-sm font-medium">
                      Mobile number verified: <span className="tabular-nums">{mobile}</span>
                    </p>
                  </div>
                )}

                {!employeeSpecificLink && !mobileVerified && mobile.length > 0 && !hasValidMobile && (
                  <p className="mt-3 text-sm text-rose-600">Please enter a valid 10-digit mobile number.</p>
                )}
                {mobileError && <p className="mt-3 text-sm text-rose-600">{mobileError}</p>}
              </div>

              {!mobileVerified && !employeeSpecificLink && !prefillLoading && (
                <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <span className="font-semibold">Note:</span> Make sure you enter a valid mobile number. This number
                  will be used for all future communications.
                </div>
              )}

              {mobileVerified && !aadhaarComplete && (
                <>
                  <hr className="my-8 border-slate-200" />

                  <div className="mb-3 flex items-center gap-2 text-slate-900">
                    <IconShield className="h-6 w-6 text-indigo-600" />
                    <h3 className="text-lg font-bold">Aadhaar Verification</h3>
                  </div>

                  {aadhaarResumeFlow && (aadhaarPhase === 'resume_input' || aadhaarPhase === 'resume_otp') && (
                    <>
                      <div className="cursor-not-allowed">
                        <label
                          htmlFor="onboarding-aadhaar-resume"
                          className="mb-1.5 block cursor-inherit text-sm font-medium text-slate-700"
                        >
                          Aadhaar Number
                        </label>
                        <input
                          id="onboarding-aadhaar-resume"
                          type="text"
                          value={aadhaar}
                          readOnly
                          className="w-full cursor-not-allowed select-none rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-base tabular-nums tracking-widest text-slate-900"
                        />
                        <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-emerald-900">
                          <IconCheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                          <p className="text-sm font-medium">Aadhaar already verified</p>
                        </div>
                      </div>

                      <div className="mt-6 space-y-4">
                        {aadhaarPhase === 'resume_input' ? (
                          <>
                            <p className="text-sm text-slate-600">
                              To continue, we will send a one-time password to your registered mobile{' '}
                              <span className="font-semibold tabular-nums">{mobile}</span>.
                            </p>
                            <button
                              type="button"
                              onClick={handleSendAadhaarResumeOtp}
                              disabled={aadhaarSubmitting}
                              className="w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {aadhaarSubmitting ? 'Sending OTP...' : 'Send OTP'}
                            </button>
                          </>
                        ) : (
                          <>
                            <p className="text-sm text-slate-600">
                              OTP sent to your mobile{' '}
                              <span className="font-semibold tabular-nums">{mobile}</span>. Enter it below.
                            </p>
                            <label htmlFor="onboarding-resume-otp" className="mb-1.5 block text-sm font-medium text-slate-700">
                              Enter OTP <span className="text-rose-500">*</span>
                            </label>
                            <input
                              id="onboarding-resume-otp"
                              type="text"
                              value={otp}
                              onChange={(e) => setOtp(normalizeOtp(e.target.value))}
                              inputMode="numeric"
                              maxLength={6}
                              className="mb-4 w-full rounded-lg border border-slate-300 bg-white px-4 py-3 text-center text-lg tracking-[0.3em] text-slate-900 tabular-nums"
                              placeholder="6-digit OTP"
                              autoComplete="one-time-code"
                            />
                            <button
                              type="button"
                              onClick={handleVerifyOtp}
                              disabled={otpVerifying}
                              className="w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {otpVerifying ? 'Verifying...' : 'Verify OTP'}
                            </button>
                            <button
                              type="button"
                              onClick={handleSendAadhaarResumeOtp}
                              disabled={aadhaarSubmitting}
                              className="mt-3 w-full text-center text-sm font-semibold text-indigo-600 hover:text-indigo-800 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {aadhaarSubmitting ? 'Resending...' : 'Resend OTP'}
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}

                  {!aadhaarResumeFlow && (aadhaarPhase === 'digilocker' || digilockerCompleting) && (
                    <>
                      {digilockerCompleting ? (
                        <p className="mb-4 text-sm text-slate-600">
                          Completing Digilocker verification. Please wait...
                        </p>
                      ) : (
                        <>
                          <p className="mb-4 text-sm text-slate-600">
                            Enter your 12-digit Aadhaar number, then verify it securely through Digilocker. You will be
                            redirected to Digilocker to share your Aadhaar details, then returned here automatically.
                          </p>
                          <DigilockerAadhaarInput
                            value={digilockerAadhaar}
                            onChange={setDigilockerAadhaar}
                            error={digilockerAadhaarError}
                          />
                          <button
                            type="button"
                            onClick={handleStartAadhaarDigilocker}
                            disabled={aadhaarSubmitting || Boolean(digilockerAadhaarError)}
                            className="mt-2 w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {aadhaarSubmitting ? 'Opening Digilocker...' : 'Verify via Digilocker'}
                          </button>
                        </>
                      )}
                    </>
                  )}

                  {!aadhaarResumeFlow && aadhaarPhase === 'fix_number' && !digilockerCompleting && (
                    <>
                      <p className="mb-4 text-sm text-slate-600">
                        Your DigiLocker details were received. Enter the 12-digit number printed on that same Aadhaar
                        card to finish verification.
                      </p>
                      <DigilockerAadhaarInput
                        value={digilockerAadhaar}
                        onChange={setDigilockerAadhaar}
                        error={digilockerAadhaarError}
                      />
                      <button
                        type="button"
                        onClick={handleConfirmDigilockerNumber}
                        disabled={aadhaarSubmitting || Boolean(digilockerAadhaarError)}
                        className="mt-2 w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {aadhaarSubmitting ? 'Checking...' : 'Confirm Aadhaar number'}
                      </button>
                      <button
                        type="button"
                        onClick={handleStartAadhaarDigilocker}
                        disabled={aadhaarSubmitting || Boolean(digilockerAadhaarError)}
                        className="mt-3 w-full min-h-[44px] rounded-xl border border-slate-300 bg-white py-3 text-sm font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Verify via Digilocker again
                      </button>
                    </>
                  )}

                  {aadhaarError && <p className="mt-4 text-sm text-rose-600">{aadhaarError}</p>}
                </>
              )}

              {aadhaarComplete && aadhaarKyc && (
                <>
                  <hr className="my-8 border-slate-200" />
                  <div>
                    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                      <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-4">
                        {aadhaarKyc.aad_profile_photo ? (
                          <img
                            src={aadhaarKyc.aad_profile_photo}
                            alt="Aadhaar profile photo"
                            className="h-14 w-14 shrink-0 rounded-lg border border-slate-200 object-cover"
                            width={56}
                            height={56}
                          />
                        ) : (
                          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-slate-100">
                            <IconUser className="h-7 w-7 text-slate-400" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-base font-bold text-slate-900">{aadhaarKyc.aad_name || '—'}</p>
                        </div>
                        <span className="inline-flex shrink-0 items-center rounded-md bg-teal-50 px-2.5 py-1 text-xs font-bold uppercase tracking-wide text-teal-700">
                          Verified
                        </span>
                      </div>

                      <dl className="space-y-4 px-4 py-4 text-sm">
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Name</dt>
                          <dd className="mt-0.5 text-base font-semibold text-slate-900">{aadhaarKyc.aad_name || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Father / Guardian</dt>
                          <dd className="mt-0.5 font-semibold text-slate-900">{aadhaarKyc.aad_care_of || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">DOB</dt>
                          <dd className="mt-0.5 font-semibold tabular-nums text-slate-900">
                            {formatAadDob(aadhaarKyc.aad_dob)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Gender</dt>
                          <dd className="mt-0.5 font-semibold text-slate-900">{formatAadGender(aadhaarKyc.aad_gender)}</dd>
                        </div>
                        <div className="border-t border-slate-100 pt-4">
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Address</dt>
                          <dd className="mt-0.5 whitespace-pre-line font-semibold text-slate-900">{aadhaarKyc.aad_address || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">State</dt>
                          <dd className="mt-0.5 font-semibold text-slate-900">{aadhaarKyc.aad_state || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">District</dt>
                          <dd className="mt-0.5 font-semibold text-slate-900">{aadhaarKyc.aad_district || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Pincode</dt>
                          <dd className="mt-0.5 font-semibold tabular-nums text-slate-900">{aadhaarKyc.aad_pincode || '—'}</dd>
                        </div>
                      </dl>
                    </div>

                    <p className="mb-2 mt-5 text-xs text-slate-500">
                      Aadhaar KYC details are fetched from verification response and stored on your application record.
                    </p>
                    {proceedError && <p className="mt-2 text-sm text-rose-600">{proceedError}</p>}
                    <button
                      type="button"
                      onClick={handleProceedToPersonal}
                      disabled={proceedLoading}
                      className="mt-2 w-full min-h-[48px] rounded-xl bg-indigo-600 py-3.5 text-base font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {proceedLoading ? 'Loading...' : 'Proceed to Personal Details'}
                    </button>
                  </div>
                </>
              )}

              {aadhaarComplete && !aadhaarKyc && (
                <div className="mt-8 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-4 text-emerald-900">
                  <div className="flex items-start gap-2">
                    <IconCheckCircle className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
                    <div>
                      <p className="font-semibold">Aadhaar verified</p>
                      <p className="mt-1 text-sm text-emerald-800">
                        Your identity has been confirmed. Refresh the page if details do not appear.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
