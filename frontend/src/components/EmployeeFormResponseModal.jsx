import { useEffect, useMemo, useRef, useState } from 'react';
import ModalOverlay from './ModalOverlay';
import { Z_MODAL_NESTED } from '../lib/zIndex';
import { isNonComplianceClient, isStatutoryOnboardingField } from '../lib/clientType';
import KycVerificationBadge from './KycVerificationBadge';
import AadhaarNumberPanel from './AadhaarNumberPanel';
import ZoomableImage from './ZoomableImage';
import { canEditAadhaarNumber, hasAadhaarNumber } from '../lib/aadhaarNumber';
import { kycVerificationType } from '../lib/kycVerification';
import { canPmReuploadBankDoc } from '../lib/pmBankDocReupload';

/** Field row that carries the verification-type badge for each KYC document. */
const KYC_BADGE_FIELD_DOC = { kyc_pan_number: 'pan', kyc_account_number: 'bank' };

const HIDDEN_KEYS = new Set([
  'id',
  'employee_id',
  'client_id',
  'created_at',
  'updated_at',
  'designation',
  'submission_status',
  'aad_name',
  'client_type',
  'require_license_upload',
  'require_qualification_certificate_upload'
]);

/** Strip DB column prefixes used on job_app_form so labels read naturally in the PM view */
const LABEL_PREFIXES = ['aad_', 'pd_', 'qual_', 'kyc_', 'bp_'];

function stripFieldPrefix(key) {
  const k = String(key);
  for (const p of LABEL_PREFIXES) {
    if (k.startsWith(p)) return k.slice(p.length);
  }
  return k;
}

function prettifyKey(key) {
  if (key === 'pd_emergency_contact_name') return 'Emergency Contact Name';
  if (key === 'pd_emergency_contact_relation') return 'Emergency Contact Relation';
  if (key === 'pd_alternate_number') return 'Emergency Contact Number';
  if (key === 'pd_secondary_mobile') return 'Alternate Mobile Number';
  if (key === 'bp_nominee_name') return 'Nominee Name';
  if (key === 'bp_nominee_relation') return 'Nominee Relation';
  if (key === 'bp_nominee_mobile') return 'Nominee Mobile Number';
  if (key === 'aad_profile_photo') return 'Aadhaar Profile Photo';
  if (key === 'pd_current_address_same_as_aadhaar') return 'Same As Aadhaar Address';
  if (key === 'pd_current_address') return 'Current Address';
  if (key === 'bp_pf_uan_face_auth_screenshot_url') return 'PF UAN Face Authentication Screenshot';
  return stripFieldPrefix(key)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDisplayValue(key, val) {
  if (val === null || val === undefined) {
    return <span className="text-slate-500">Not provided</span>;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return <span className="text-slate-500">Not provided</span>;
  }
  if (Array.isArray(val)) {
    const urls = val.filter((x) => typeof x === 'string' && x.trim());
    if (urls.length === 0) return <span className="text-slate-500">Not provided</span>;
    return (
      <ul className="list-inside list-disc space-y-1 text-indigo-700">
        {urls.map((u, i) => (
          <li key={`${u}-${i}`}>
            <a
              href={u}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 underline underline-offset-2 hover:text-indigo-800"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H18m0 0v4.5M18 6l-7.5 7.5" />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 7.5A1.5 1.5 0 017.5 6H9m7.5 9v1.5A1.5 1.5 0 0115 18H7.5A1.5 1.5 0 016 16.5V9a1.5 1.5 0 011.5-1.5H9"
                />
              </svg>
              View Document
            </a>
          </li>
        ))}
      </ul>
    );
  }
  if (typeof val === 'object') {
    return (
      <pre className="max-h-40 overflow-auto rounded bg-slate-50 p-2 text-xs text-slate-800">
        {JSON.stringify(val, null, 2)}
      </pre>
    );
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  const s = String(val);
  if (/_url$/i.test(key) && /^https?:\/\//i.test(s)) {
    return (
      <a
        href={s}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 text-indigo-600 underline underline-offset-2 hover:text-indigo-800"
      >
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H18m0 0v4.5M18 6l-7.5 7.5" />
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M6 7.5A1.5 1.5 0 017.5 6H9m7.5 9v1.5A1.5 1.5 0 0115 18H7.5A1.5 1.5 0 016 16.5V9a1.5 1.5 0 011.5-1.5H9"
          />
        </svg>
        View Document
      </a>
    );
  }
  return s;
}

function hasProvidedValue(key, val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.some((x) => typeof x === 'string' && x.trim());
  return true;
}

const ORDERED_FIELDS = [
  // Aadhaar snapshot / verified profile
  'name',
  'mobile',
  'email',
  'email_verified',
  'aadhaar_number',
  'aad_profile_photo',
  'aad_name',
  'aad_care_of',
  'aad_dob',
  'aad_gender',
  'aad_address',
  'aad_state',
  'aad_district',
  'aad_pincode',
  // Personal info
  'pd_emergency_contact_name',
  'pd_emergency_contact_relation',
  'pd_secondary_mobile',
  'pd_alternate_number',
  'pd_current_address_same_as_aadhaar',
  'pd_current_address',
  'pd_marital_status',
  'pd_driving_license',
  'pd_driving_license_url',
  'pd_city',
  'pd_age',
  // Qualification
  'qual_highest_qualification',
  'qual_highest_qualification_doc_url',
  'qual_education_certificate_url',
  'qual_additional_certificates_url',
  // KYC
  'kyc_aadhar_front_url',
  'kyc_aadhar_back_url',
  'kyc_pan_number',
  'kyc_pan_card_url',
  'kyc_account_holder_name',
  'kyc_account_number',
  'kyc_ifsc_code',
  'kyc_bank_passbook_url',
  // Bank & Photo
  'bp_passport_photo_url',
  'bp_esic_number',
  'bp_pf_uan_number',
  'bp_pf_uan_face_auth_screenshot_url',
  'bp_police_verification_url',
  'bp_nominee_name',
  'bp_nominee_relation',
  'bp_nominee_mobile',
];

const DOCUMENT_TAB_DEFINITIONS = [
  { key: 'aad_profile_photo', label: 'Aadhaar Profile Photo' },
  { key: 'kyc_aadhar_front_url', label: 'Aadhaar Front' },
  { key: 'kyc_aadhar_back_url', label: 'Aadhaar Back' },
  { key: 'qual_highest_qualification_doc_url', label: 'Highest Qualification' },
  { key: 'qual_education_certificate_url', label: 'Education' },
  { key: 'qual_additional_certificates_url', label: 'Additional Cert' },
  { key: 'kyc_bank_passbook_url', label: 'Cheque / Passbook / Statement' },
  { key: 'kyc_pan_card_url', label: 'PAN Card' },
  { key: 'pd_driving_license_url', label: 'Driving Lic' },
  { key: 'bp_passport_photo_url', label: 'Photo' },
  { key: 'bp_pf_uan_face_auth_screenshot_url', label: 'PF UAN Face Auth' },
  { key: 'bp_police_verification_url', label: 'Police Verification' }
];

const DOCUMENT_FIELD_KEYS = new Set(DOCUMENT_TAB_DEFINITIONS.map((item) => item.key));

const PM_MARKABLE_FIELDS = new Set([
  // Must stay in sync with backend CORRECTION_EDITABLE_FIELDS (employees.js)
  'email',
  'pd_secondary_mobile',
  'pd_emergency_contact_name',
  'pd_emergency_contact_relation',
  'pd_alternate_number',
  'pd_current_address_same_as_aadhaar',
  'pd_current_address',
  'pd_marital_status',
  'pd_driving_license',
  'pd_driving_license_url',
  'qual_highest_qualification',
  'qual_highest_qualification_doc_url',
  'qual_education_certificate_url',
  'qual_additional_certificates_url',
  'kyc_aadhar_front_url',
  'kyc_aadhar_back_url',
  'kyc_pan_number',
  'kyc_pan_card_url',
  'kyc_account_holder_name',
  'kyc_account_number',
  'kyc_ifsc_code',
  'kyc_bank_passbook_url',
  'bp_passport_photo_url',
  'bp_esic_number',
  'bp_pf_uan_number',
  'bp_pf_uan_face_auth_screenshot_url',
  'bp_police_verification_url',
  'bp_nominee_name',
  'bp_nominee_relation',
  'bp_nominee_mobile',
]);

function sectionNameForField(key) {
  if (key === 'bp_passport_photo_url') return 'Photo';
  if (key === 'bp_esic_number' || key === 'bp_pf_uan_number') return 'Employement History';
  if (key === 'bp_police_verification_url') return 'Security Check';
  if (
    key === 'bp_nominee_name' ||
    key === 'bp_nominee_relation' ||
    key === 'bp_nominee_mobile'
  ) {
    return 'E-Nomination';
  }
  if (key === 'name' || key === 'mobile' || key === 'email' || key === 'aadhaar_number' || key.startsWith('aad_')) {
    return 'Basic Information';
  }
  if (key.startsWith('pd_')) return 'Personal Info';
  if (key.startsWith('qual_')) return 'Qualification';
  if (key.startsWith('kyc_')) return 'KYC Documents';
  if (key.startsWith('bp_')) return 'Bank & Photo';
  return null;
}

function sortedFormKeys(form) {
  const base = ORDERED_FIELDS.filter((k) => !HIDDEN_KEYS.has(k));
  if (!form || typeof form !== 'object') return base;
  if (!isNonComplianceClient(form)) return base;
  return base.filter((k) => !isStatutoryOnboardingField(k));
}

function inferImageMimeFromBase64(value) {
  const v = String(value ?? '');
  if (v.startsWith('/9j/')) return 'image/jpeg';
  if (v.startsWith('iVBOR')) return 'image/png';
  if (v.startsWith('R0lGOD')) return 'image/gif';
  if (v.startsWith('UklGR')) return 'image/webp';
  return 'image/jpeg';
}

function isLikelyBase64(value) {
  if (typeof value !== 'string') return false;
  const compact = value.replace(/\s+/g, '');
  if (compact.length < 120) return false;
  if (compact.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/=]+$/.test(compact);
}

function normalizeDocumentSource(fieldKey, value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) return trimmed;
  if (fieldKey === 'aad_profile_photo' && isLikelyBase64(trimmed)) {
    const compact = trimmed.replace(/\s+/g, '');
    return `data:${inferImageMimeFromBase64(compact)};base64,${compact}`;
  }
  return trimmed;
}

function normalizeDocumentUrls(fieldKey, value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeDocumentSource(fieldKey, item))
      .filter((item) => typeof item === 'string' && item.trim());
  }
  if (typeof value === 'string' && value.trim()) {
    return [normalizeDocumentSource(fieldKey, value)].filter(Boolean);
  }
  return [];
}

function previewKindForUrl(url) {
  const raw = String(url ?? '').toLowerCase();
  if (raw.startsWith('data:image/')) return 'image';
  if (raw.startsWith('data:application/pdf')) return 'pdf';
  const safe = raw
    .toLowerCase()
    .split('#')[0]
    .split('?')[0];
  if (/\.(jpe?g|png|gif|webp|bmp|svg)$/.test(safe)) return 'image';
  if (/\.pdf$/.test(safe)) return 'pdf';
  return 'other';
}

function FieldIncorrectToggle({ fieldLabel, mark, onToggle }) {
  const isIncorrect = mark === 'incorrect';
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={isIncorrect}
      aria-label={isIncorrect ? `Unmark ${fieldLabel} as incorrect` : `Mark ${fieldLabel} as incorrect`}
      className={`shrink-0 rounded-lg border px-3 py-1 text-xs font-medium transition-colors ${
        isIncorrect
          ? 'border-rose-300 bg-rose-100 text-rose-700'
          : 'border-slate-300 bg-white text-slate-600 hover:border-rose-200 hover:text-rose-700'
      }`}
    >
      Incorrect
    </button>
  );
}

/* ---------- PAN / bank name-mismatch (manual verification) ---------- */

const KYC_DOC_CONFIG = {
  pan: {
    title: 'PAN',
    statusKey: 'kyc_pan_verification_status',
    registryLabel: 'Income Tax records',
    documentLabel: 'PAN card (OCR)',
    documentTabKey: 'kyc_pan_card_url',
    viewLabel: 'View PAN card',
    confirmText: 'I compared these details with the PAN card and confirm the PAN belongs to this candidate.',
  },
  bank: {
    title: 'Bank account',
    statusKey: 'kyc_bank_verification_status',
    registryLabel: 'Bank records',
    documentLabel: 'Passbook / cheque (OCR)',
    documentTabKey: 'kyc_bank_passbook_url',
    viewLabel: 'View passbook / cheque',
    confirmText: 'I compared these details with the passbook / cheque and confirm the account belongs to this candidate.',
  },
};

function kycDocStatus(form, doc) {
  return String(form?.[KYC_DOC_CONFIG[doc].statusKey] ?? '').trim().toUpperCase();
}

function nameTokens(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Name with each word green if it appears in the Aadhaar name, red if not. */
function HighlightedName({ name, aadhaarName }) {
  const raw = String(name ?? '').trim();
  if (!raw) return <span className="italic text-slate-400">Could not read</span>;
  const aadhaarSet = new Set(nameTokens(aadhaarName));
  return (
    <span className="font-medium">
      {raw.split(/\s+/).map((word, i) => {
        const tokens = nameTokens(word);
        const matched = tokens.length > 0 && tokens.every((t) => aadhaarSet.has(t));
        return (
          <span
            key={`${word}-${i}`}
            className={matched ? 'text-emerald-700' : 'rounded bg-rose-100 px-0.5 text-rose-700'}
          >
            {word}
            {i < raw.split(/\s+/).length - 1 ? ' ' : ''}
          </span>
        );
      })}
    </span>
  );
}

function NumberCompare({ entered, ocr }) {
  const e = String(entered ?? '').replace(/\s/g, '').toUpperCase();
  const o = String(ocr ?? '').replace(/\s/g, '').toUpperCase();
  if (!o) return <span className="italic text-slate-400">Could not read</span>;
  const same = e && e === o;
  return (
    <span className={`font-mono ${same ? 'text-emerald-700' : 'font-semibold text-rose-700'}`}>
      {o} {same ? '✓ matches' : '✗ does not match'}
    </span>
  );
}

function KycMismatchPanel({ form, docs, confirmed, onToggleConfirm, canConfirm, onViewDocument }) {
  return (
    <div className="mb-5 space-y-3">
      {docs.map((doc) => {
        const cfg = KYC_DOC_CONFIG[doc];
        const status = kycDocStatus(form, doc);
        const unverified = status === 'NAME_MISMATCH';
        const verifiedBy = form?.[`kyc_${doc}_pm_verified_by_name`];
        const verifiedAt = form?.[`kyc_${doc}_pm_verified_at`];
        const rows =
          doc === 'pan'
            ? [
                { label: 'PAN number', entered: form?.kyc_pan_number, ocr: <NumberCompare entered={form?.kyc_pan_number} ocr={form?.kyc_pan_ocr_number} /> },
              ]
            : [
                { label: 'Account number', entered: form?.kyc_account_number, ocr: <NumberCompare entered={form?.kyc_account_number} ocr={form?.kyc_bank_ocr_account_number} /> },
                { label: 'IFSC', entered: form?.kyc_ifsc_code, ocr: <NumberCompare entered={form?.kyc_ifsc_code} ocr={form?.kyc_bank_ocr_ifsc} /> },
              ];
        const apiName = doc === 'pan' ? form?.kyc_pan_api_name : form?.kyc_bank_api_name;
        const ocrName = doc === 'pan' ? form?.kyc_pan_ocr_name : form?.kyc_bank_ocr_name;
        return (
          <section
            key={doc}
            className={`rounded-xl border-2 p-4 ${unverified ? 'border-rose-400 bg-rose-50' : 'border-amber-300 bg-amber-50'}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  {cfg.title}: name does not match Aadhaar
                </h3>
                <KycVerificationBadge
                  type={unverified ? 'UNVERIFIED' : 'PM'}
                  doc={doc}
                  verifiedBy={verifiedBy}
                  verifiedAt={verifiedAt}
                  compact
                />
              </div>
              {onViewDocument && (
                <button
                  type="button"
                  onClick={() => onViewDocument(cfg.documentTabKey)}
                  className="text-sm font-medium text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                >
                  {cfg.viewLabel}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-700">
              {unverified
                ? `The ${cfg.title.toLowerCase()} exists, but the registered name differs from the Aadhaar name. This is not a normal API verification. Compare the details below with the uploaded document.`
                : `Verified manually by ${verifiedBy || 'Program Manager'}${
                    verifiedAt ? ` on ${new Date(verifiedAt).toLocaleDateString()}` : ''
                  }, not by the ${cfg.registryLabel.toLowerCase()} name match.`}
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[480px] text-left text-sm">
                <thead>
                  <tr className="text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-1 pr-3 font-semibold" />
                    <th className="py-1 pr-3 font-semibold">Aadhaar / entered</th>
                    <th className="py-1 pr-3 font-semibold">{cfg.registryLabel}</th>
                    <th className="py-1 font-semibold">{cfg.documentLabel}</th>
                  </tr>
                </thead>
                <tbody className="text-slate-900">
                  <tr className="border-t border-slate-200/70">
                    <td className="py-1.5 pr-3 text-xs font-semibold uppercase text-slate-500">Name</td>
                    <td className="py-1.5 pr-3 font-medium">{form?.aad_name || '-'}</td>
                    <td className="py-1.5 pr-3">
                      <HighlightedName name={apiName} aadhaarName={form?.aad_name} />
                    </td>
                    <td className="py-1.5">
                      <HighlightedName name={ocrName} aadhaarName={form?.aad_name} />
                    </td>
                  </tr>
                  {rows.map((r) => (
                    <tr key={r.label} className="border-t border-slate-200/70">
                      <td className="py-1.5 pr-3 text-xs font-semibold uppercase text-slate-500">{r.label}</td>
                      <td className="py-1.5 pr-3 font-mono">{r.entered || '-'}</td>
                      <td className="py-1.5 pr-3 text-slate-400">-</td>
                      <td className="py-1.5">{r.ocr}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Green words appear in the Aadhaar name; red words do not. OCR is automated and can misread, so always check the image.
            </p>
            {unverified && canConfirm && (
              <label className="mt-3 flex items-start gap-2 text-sm font-medium text-slate-900">
                <input
                  type="checkbox"
                  checked={Boolean(confirmed?.[doc])}
                  onChange={() => onToggleConfirm(doc)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                <span>{cfg.confirmText}</span>
              </label>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Drastic difference between the name on record and the verified Aadhaar name. */
function NameChangePanel({ change, confirmed, onToggleConfirm, canConfirm, onViewAadhaar }) {
  return (
    <section className="mb-5 rounded-xl border-2 border-rose-400 bg-rose-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Name differs from Aadhaar</h3>
        {onViewAadhaar && (
          <button
            type="button"
            onClick={onViewAadhaar}
            className="text-sm font-medium text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
          >
            View Aadhaar card
          </button>
        )}
      </div>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-slate-600">Name on record</dt>
        <dd className="min-w-0 break-words font-medium text-slate-900">{change.current_name || '-'}</dd>
        <dt className="text-slate-600">Aadhaar name</dt>
        <dd className="min-w-0 break-words font-medium text-slate-900">{change.aadhaar_name}</dd>
      </dl>
      <p className="mt-2 text-xs text-slate-700">
        Approving changes the employee&apos;s name to the Aadhaar name. If this is a different person, reject the application.
      </p>
      {canConfirm && (
        <label className="mt-3 flex items-start gap-2 text-sm font-medium text-slate-900">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={onToggleConfirm}
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
          />
          <span>I confirm this is the same person. Update the name.</span>
        </label>
      )}
    </section>
  );
}

export default function EmployeeFormResponseModal({
  open,
  onClose,
  employeeName,
  loading,
  error,
  form,
  previousCorrectionRejectedFields = [],
  onDecision,
  deciding = false,
  reviewMode = 'program_manager',
  pmApproverName = null,
  dualApprove = false,
  onSaveAadhaarNumber,
  reviewerRole = null,
  onReuploadBankDoc = null,
  reuploadingBankDoc = false
}) {
  const isPayrollMode = reviewMode === 'payroll';
  // No decision handler: a Payroll Lead viewing a client that is not allocated to them.
  const isViewOnly = isPayrollMode && !onDecision;
  const alreadyPayrollApproved =
    isPayrollMode && String(form?.payroll_review_status ?? '').trim() === 'PAYROLL_APPROVED';
  const alreadyPmApproved =
    !isPayrollMode && String(form?.review_status ?? '').trim().toUpperCase() === 'APPROVED';
  const alreadyApprovedForCorrection = alreadyPayrollApproved || alreadyPmApproved;
  const [fieldMarks, setFieldMarks] = useState({});
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionError, setDecisionError] = useState('');
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectConfirmError, setRejectConfirmError] = useState('');
  const [activeDocumentTabId, setActiveDocumentTabId] = useState('');
  const [kycConfirmed, setKycConfirmed] = useState({});
  const [nameChangeConfirmed, setNameChangeConfirmed] = useState(false);
  const [correctingAadhaar, setCorrectingAadhaar] = useState(false);
  const [bankReuploadError, setBankReuploadError] = useState('');
  const bankReuploadInputRef = useRef(null);

  useEffect(() => {
    if (open) {
      if (isPayrollMode) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setFieldMarks({});
      } else {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setFieldMarks({});
      }
      setDecisionReason('');
      setDecisionError('');
      setKycConfirmed({});
      setNameChangeConfirmed(false);
      setCorrectingAadhaar(false);
      setBankReuploadError('');
      setRejectConfirmOpen(false);
      setRejectReason('');
      setRejectConfirmError('');
    }
    // By form id: saving the Aadhaar number updates `form` and must not clear the reviewer's marks.
  }, [open, form?.id, previousCorrectionRejectedFields, isPayrollMode]);

  const keys = useMemo(() => (form && typeof form === 'object' ? sortedFormKeys(form) : []), [form]);
  const documentTabs = useMemo(() => {
    if (!form || typeof form !== 'object') return [];
    const tabs = [];
    for (const def of DOCUMENT_TAB_DEFINITIONS) {
      if (isNonComplianceClient(form) && isStatutoryOnboardingField(def.key)) continue;
      const urls = normalizeDocumentUrls(def.key, form[def.key]);
      const suffixNeeded = urls.length > 1;
      urls.forEach((url, index) => {
        tabs.push({
          id: `${def.key}-${index}`,
          fieldKey: def.key,
          label: suffixNeeded ? `${def.label} ${index + 1}` : def.label,
          url
        });
      });
    }
    return tabs;
  }, [form]);
  const activeDocumentTab = useMemo(
    () => documentTabs.find((tab) => tab.id === activeDocumentTabId) ?? null,
    [documentTabs, activeDocumentTabId]
  );

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveDocumentTabId((prev) => {
      if (documentTabs.some((tab) => tab.id === prev)) return prev;
      return documentTabs[0]?.id ?? '';
    });
  }, [open, documentTabs]);

  const grouped = useMemo(() => {
    const groups = [];
    let lastSection = null;
    for (const key of keys.filter((item) => !DOCUMENT_FIELD_KEYS.has(item))) {
      const section = sectionNameForField(key);
      if (!section) continue;
      if (section !== lastSection) {
        groups.push({ title: section, keys: [key] });
        lastSection = section;
      } else {
        groups[groups.length - 1].keys.push(key);
      }
    }
    return groups;
  }, [keys]);

  const setIncorrect = (key) => {
    setFieldMarks((prev) => {
      if (prev[key] === 'incorrect') {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: 'incorrect' };
    });
    setDecisionError('');
  };

  const kycMismatchDocs = ['pan', 'bank'].filter((doc) => {
    const st = kycDocStatus(form, doc);
    return st === 'NAME_MISMATCH' || st === 'PM_VERIFIED';
  });
  const kycUnverifiedDocs = kycMismatchDocs.filter((doc) => kycDocStatus(form, doc) === 'NAME_MISMATCH');
  const kycConfirmPending =
    !isPayrollMode && kycUnverifiedDocs.some((doc) => !kycConfirmed[doc]);
  const nameChange = form?.name_change_pending ?? null;
  const nameConfirmPending = !isPayrollMode && Boolean(nameChange) && !nameChangeConfirmed;
  const aadhaarMissing = Boolean(form) && !hasAadhaarNumber(form);
  // PM may approve without it; the Payroll Lead approval (and Super Admin's dual approval) needs it.
  const aadhaarBlocksApproval = aadhaarMissing && (isPayrollMode || dualApprove);
  const canEditAadhaar = Boolean(onSaveAadhaarNumber) && !isViewOnly && canEditAadhaarNumber(form);
  const canReuploadBankDoc =
    Boolean(onReuploadBankDoc) &&
    canPmReuploadBankDoc({
      role: reviewerRole,
      form,
      fieldKey: activeDocumentTab?.fieldKey
    });
  const bankNameMismatch = kycDocStatus(form, 'bank') === 'NAME_MISMATCH';
  const toggleNameChangeConfirmed = () => {
    setNameChangeConfirmed((prev) => !prev);
    setDecisionError('');
  };
  const toggleKycConfirmed = (doc) => {
    setKycConfirmed((prev) => ({ ...prev, [doc]: !prev[doc] }));
    setDecisionError('');
  };
  const viewDocumentField = (fieldKey) => {
    const tab = documentTabs.find((t) => t.fieldKey === fieldKey);
    if (tab) setActiveDocumentTabId(tab.id);
  };

  const reviewableKeys = keys.filter((k) => PM_MARKABLE_FIELDS.has(k) && hasProvidedValue(k, form?.[k]));
  const incorrectFieldKeys = reviewableKeys.filter((k) => fieldMarks[k] === 'incorrect');
  const incorrectFieldLabels = incorrectFieldKeys.map((k) => prettifyKey(k));
  const hasIncorrectMarks = incorrectFieldKeys.length > 0;

  useEffect(() => {
    if (!open) return;
    if (hasIncorrectMarks) {
      setDecisionReason(`Incorrect Data : ${incorrectFieldLabels.join(', ')}`);
    } else {
      setDecisionReason('');
    }
  }, [open, hasIncorrectMarks, incorrectFieldLabels.join('|')]);

  const submitDecision = async (decisionStatus, reasonOverride) => {
    if (!onDecision || deciding) return false;
    const reason = String(reasonOverride ?? decisionReason).trim();
    if ((decisionStatus === 'REJECTED' || decisionStatus === 'CORRECTION_REQUESTED') && !reason) {
      setDecisionError('Please add a reason before continuing.');
      return false;
    }
    if (isPayrollMode && decisionStatus === 'CORRECTION_REQUESTED') {
      setDecisionError('Invalid decision.');
      return false;
    }
    if (decisionStatus === 'CORRECTION_REQUESTED' && incorrectFieldKeys.length === 0) {
      setDecisionError('Please mark at least one field as incorrect to request correction.');
      return false;
    }
    if (decisionStatus === 'APPROVED' && kycConfirmPending) {
      setDecisionError('Verify the highlighted PAN / bank details and tick the confirmation before approving.');
      return false;
    }
    if (decisionStatus === 'APPROVED' && nameConfirmPending) {
      setDecisionError('Compare the two names and tick the confirmation before approving.');
      return false;
    }
    if (decisionStatus === 'APPROVED' && aadhaarBlocksApproval) {
      setDecisionError('Enter the Aadhaar number before approving.');
      return false;
    }
    const completeFieldMarks = Object.fromEntries(
      reviewableKeys.map((key) => [key, fieldMarks[key] === 'incorrect' ? 'incorrect' : 'correct'])
    );
    setDecisionError('');
    await onDecision({
      decision_status: decisionStatus,
      decision_reason: reason || null,
      rejected_fields: decisionStatus === 'CORRECTION_REQUESTED' ? incorrectFieldKeys : [],
      field_marks: completeFieldMarks,
      kyc_mismatch_confirmed: decisionStatus === 'APPROVED' ? kycUnverifiedDocs.filter((d) => kycConfirmed[d]) : [],
      name_change_confirmed: decisionStatus === 'APPROVED' && Boolean(nameChange) && nameChangeConfirmed
    });
    return true;
  };

  const openRejectConfirm = () => {
    if (deciding) return;
    setDecisionError('');
    setRejectConfirmError('');
    setRejectReason(decisionReason.trim());
    setRejectConfirmOpen(true);
  };

  const closeRejectConfirm = () => {
    if (deciding) return;
    setRejectConfirmOpen(false);
    setRejectConfirmError('');
  };

  const confirmReject = async () => {
    const reason = rejectReason.trim();
    if (!reason) {
      setRejectConfirmError('Please add a reason before rejecting.');
      return;
    }
    setDecisionReason(reason);
    const ok = await submitDecision('REJECTED', reason);
    if (ok !== false) {
      setRejectConfirmOpen(false);
    }
  };

  const handleMainClose = () => {
    if (deciding) return;
    if (rejectConfirmOpen) return;
    onClose?.();
  };

  if (!open) return null;

  const alreadyRejected = isPayrollMode
    ? String(form?.payroll_review_status ?? '').trim().toUpperCase() === 'PAYROLL_REJECTED'
    : String(form?.review_status ?? '').trim().toUpperCase() === 'REJECTED';
  const canReject = Boolean(onDecision) && !loading && Boolean(form) && !alreadyRejected;
  const canApprove = canReject && !hasIncorrectMarks && !alreadyApprovedForCorrection;

  return (
    <ModalOverlay onClose={handleMainClose} align="bottom" backdropClassName="bg-slate-900/50">
      <div className="relative flex max-h-[min(90vh,760px)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold text-slate-900">
              {isPayrollMode ? 'Payroll Lead review' : dualApprove ? 'Super Admin review' : 'Application response'}
            </h2>
            <p className="mt-0.5 truncate text-sm text-slate-600">{employeeName}</p>
            {dualApprove && !isPayrollMode && !alreadyApprovedForCorrection && (
              <p className="mt-0.5 text-xs text-slate-500">
                Approve completes both Program Manager and Payroll Lead review.
              </p>
            )}
            {alreadyApprovedForCorrection && !isViewOnly && (
              <p className="mt-0.5 text-xs text-emerald-700">
                Already approved — review remains available. Mark incorrect fields to send for correction.
              </p>
            )}
            {!isPayrollMode && (
              <p className="mt-0.5 text-xs text-slate-500">
                Submission Attempt Count:{' '}
                <span className="font-semibold text-slate-700">{form?.submission_attempt_count ?? 1}</span>
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-start sm:gap-3">
            {isPayrollMode && pmApproverName && (
              <div className="max-w-[min(200px,42vw)] text-right">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Approved by PM
                </p>
                <p className="truncate text-sm font-semibold text-slate-900" title={pmApproverName}>
                  {pmApproverName}
                </p>
              </div>
            )}
            <button
              type="button"
              onClick={handleMainClose}
              className="shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              aria-label="Close"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
          {loading && <p className="text-sm text-slate-600">Loading application…</p>}
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>
          )}
          {!loading && !error && form && keys.length === 0 && (
            <p className="text-sm text-slate-600">No saved field data on this application.</p>
          )}
          {!loading && !error && form && (aadhaarMissing || correctingAadhaar) && (
            <AadhaarNumberPanel
              key={form.id}
              missing={aadhaarMissing}
              blocksApproval={aadhaarBlocksApproval}
              currentNumber={form.aadhaar_number}
              onSave={
                canEditAadhaar
                  ? async (number) => {
                      await onSaveAadhaarNumber(number);
                      setCorrectingAadhaar(false);
                      setDecisionError('');
                    }
                  : null
              }
              onCancel={aadhaarMissing ? null : () => setCorrectingAadhaar(false)}
              onViewAadhaar={
                documentTabs.some((t) => t.fieldKey === 'kyc_aadhar_front_url')
                  ? () => viewDocumentField('kyc_aadhar_front_url')
                  : null
              }
            />
          )}
          {!loading && !error && form && nameChange && (
            <NameChangePanel
              change={nameChange}
              confirmed={nameChangeConfirmed}
              onToggleConfirm={toggleNameChangeConfirmed}
              canConfirm={!isPayrollMode && canReject && !alreadyApprovedForCorrection}
              onViewAadhaar={
                documentTabs.some((t) => t.fieldKey === 'kyc_aadhar_front_url')
                  ? () => viewDocumentField('kyc_aadhar_front_url')
                  : null
              }
            />
          )}
          {!loading && !error && form && kycMismatchDocs.length > 0 && (
            <KycMismatchPanel
              form={form}
              docs={kycMismatchDocs}
              confirmed={kycConfirmed}
              onToggleConfirm={toggleKycConfirmed}
              canConfirm={!isPayrollMode && Boolean(onDecision) && !alreadyApprovedForCorrection}
              onViewDocument={viewDocumentField}
            />
          )}
          {!loading && !error && form && keys.length > 0 && (
            <div className="grid items-start gap-5 lg:grid-cols-2">
              <div className="min-w-0 max-h-[min(58vh,560px)] space-y-5 overflow-y-auto pr-1">
                {grouped.map((group) => (
                  <section key={group.title} className="rounded-xl border border-slate-200 bg-slate-50/60">
                    <div className="border-b border-slate-200 px-4 py-2.5">
                      <h3 className="text-sm font-semibold text-slate-800">{group.title}</h3>
                    </div>
                    <dl className="divide-y divide-slate-100 px-4">
                      {group.keys.map((key) => {
                        const label = prettifyKey(key);
                        const provided = hasProvidedValue(key, form[key]);
                        const markable = PM_MARKABLE_FIELDS.has(key);
                        return (
                          <div key={key} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,200px)_1fr] sm:gap-4">
                            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
                            <dd className="flex min-w-0 flex-col gap-2 text-sm text-slate-900 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                              <div className="min-w-0 flex-1 break-all">
                                {formatDisplayValue(key, form[key])}
                                {KYC_BADGE_FIELD_DOC[key] && provided && (
                                  <div className="mt-1.5 break-normal">
                                    <KycVerificationBadge
                                      type={kycVerificationType(form, KYC_BADGE_FIELD_DOC[key])}
                                      doc={KYC_BADGE_FIELD_DOC[key]}
                                      verifiedBy={form?.[`kyc_${KYC_BADGE_FIELD_DOC[key]}_pm_verified_by_name`]}
                                      verifiedAt={form?.[`kyc_${KYC_BADGE_FIELD_DOC[key]}_pm_verified_at`]}
                                    />
                                  </div>
                                )}
                              </div>
                              {key === 'aadhaar_number' && provided && canEditAadhaar && !correctingAadhaar && (
                                <button
                                  type="button"
                                  onClick={() => setCorrectingAadhaar(true)}
                                  className="shrink-0 text-xs font-medium text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                                >
                                  Correct number
                                </button>
                              )}
                              {provided && markable && !isViewOnly && (
                                <FieldIncorrectToggle
                                  fieldLabel={label}
                                  mark={fieldMarks[key]}
                                  onToggle={() => setIncorrect(key)}
                                />
                              )}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </section>
                ))}
              </div>

              <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="overflow-x-auto border-b border-slate-200 bg-slate-50">
                  <div className="flex min-w-max items-center px-2">
                    {documentTabs.length === 0 && (
                      <p className="px-2 py-3 text-sm text-slate-500">No uploaded documents.</p>
                    )}
                    {documentTabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveDocumentTabId(tab.id)}
                        className={`border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors ${
                          tab.id === activeDocumentTabId
                            ? 'border-indigo-600 text-indigo-700'
                            : 'border-transparent text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-3 p-4">
                  {activeDocumentTab &&
                    !isViewOnly &&
                    ((PM_MARKABLE_FIELDS.has(activeDocumentTab.fieldKey) &&
                      hasProvidedValue(activeDocumentTab.fieldKey, form?.[activeDocumentTab.fieldKey])) ||
                      canReuploadBankDoc) && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
                          <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                            Verify {prettifyKey(activeDocumentTab.fieldKey)}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            {canReuploadBankDoc && (
                              <>
                                <input
                                  ref={bankReuploadInputRef}
                                  type="file"
                                  className="hidden"
                                  accept={
                                    bankNameMismatch
                                      ? '.jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp'
                                      : 'image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                                  }
                                  onChange={async (event) => {
                                    const file = event.target.files?.[0];
                                    event.target.value = '';
                                    if (!file || !onReuploadBankDoc) return;
                                    setBankReuploadError('');
                                    try {
                                      await onReuploadBankDoc(file);
                                    } catch (err) {
                                      setBankReuploadError(err.message || 'Could not re-upload bank document.');
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  disabled={reuploadingBankDoc}
                                  onClick={() => bankReuploadInputRef.current?.click()}
                                  className="rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                >
                                  {reuploadingBankDoc ? 'Uploading...' : 'Re-upload'}
                                </button>
                              </>
                            )}
                            {PM_MARKABLE_FIELDS.has(activeDocumentTab.fieldKey) &&
                              hasProvidedValue(activeDocumentTab.fieldKey, form?.[activeDocumentTab.fieldKey]) && (
                                <FieldIncorrectToggle
                                  fieldLabel={prettifyKey(activeDocumentTab.fieldKey)}
                                  mark={fieldMarks[activeDocumentTab.fieldKey]}
                                  onToggle={() => setIncorrect(activeDocumentTab.fieldKey)}
                                />
                              )}
                          </div>
                        </div>
                        {bankReuploadError && <p className="text-xs text-rose-700">{bankReuploadError}</p>}
                      </div>
                    )}

                  {activeDocumentTab && (
                    <div className="relative h-[440px] overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <a
                        href={activeDocumentTab.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Open document in new tab"
                        title="Open in new tab"
                        className="absolute right-2 top-2 z-10 inline-flex rounded-md border border-slate-200 bg-white/95 p-1.5 text-slate-600 shadow-sm transition hover:bg-white hover:text-indigo-700"
                      >
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H18m0 0v4.5M18 6l-7.5 7.5" />
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M6 7.5A1.5 1.5 0 017.5 6H9m7.5 9v1.5A1.5 1.5 0 0115 18H7.5A1.5 1.5 0 016 16.5V9a1.5 1.5 0 011.5-1.5H9"
                          />
                        </svg>
                      </a>
                      {previewKindForUrl(activeDocumentTab.url) === 'image' && (
                        <ZoomableImage
                          key={activeDocumentTab.url}
                          src={activeDocumentTab.url}
                          alt={activeDocumentTab.label}
                        />
                      )}
                      {previewKindForUrl(activeDocumentTab.url) === 'pdf' && (
                        <iframe
                          src={activeDocumentTab.url}
                          title={activeDocumentTab.label}
                          className="h-full w-full rounded bg-white"
                        />
                      )}
                      {previewKindForUrl(activeDocumentTab.url) === 'other' && (
                        <div className="flex h-full items-center justify-center">
                          <div className="space-y-2 text-center">
                          <p className="text-sm text-slate-600">Preview is not available for this file type.</p>
                          <a
                            href={activeDocumentTab.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-sm font-medium text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                          >
                            Open document in new tab
                          </a>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-slate-100 bg-white px-5 py-4 sm:px-6">
          {decisionError && <p className="mb-3 text-sm text-rose-700">{decisionError}</p>}
          <div
            className={`flex flex-col gap-4 ${hasIncorrectMarks ? 'sm:flex-row sm:items-end sm:justify-between' : ''}`}
          >
            {hasIncorrectMarks && (
              <div className="min-w-0 flex-1">
                <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600" htmlFor="review-reason">
                  Reason
                </label>
                <textarea
                  id="review-reason"
                  value={decisionReason}
                  onChange={(e) => {
                    setDecisionReason(e.target.value);
                    setDecisionError('');
                  }}
                  rows={2}
                  placeholder="Enter reason here..."
                  className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-300"
                />
              </div>
            )}
            <div className={`flex flex-wrap items-center gap-2 ${hasIncorrectMarks ? 'shrink-0 sm:justify-end' : 'justify-end'}`}>
              {canApprove && kycConfirmPending && (
                <p className="text-sm font-medium text-rose-700">
                  Confirm the unverified KYC details above to approve.
                </p>
              )}
              {canApprove && aadhaarBlocksApproval && (
                <p className="text-sm font-medium text-rose-700">Enter the Aadhaar number above to approve.</p>
              )}
              {canApprove && nameConfirmPending && (
                <p className="text-sm font-medium text-rose-700">Confirm the name change above to approve.</p>
              )}
              {canApprove && (
                <button
                  type="button"
                  onClick={() => submitDecision('APPROVED')}
                  disabled={deciding || kycConfirmPending || nameConfirmPending || aadhaarBlocksApproval}
                  className="rounded-lg bg-emerald-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {deciding ? 'Submitting...' : dualApprove && !isPayrollMode ? 'Approve (PM + PL)' : 'Approve'}
                </button>
              )}
              {alreadyApprovedForCorrection && !hasIncorrectMarks && !isPayrollMode && (
                <p className="text-sm text-slate-500">
                  Mark any incorrect field to send this application for correction.
                </p>
              )}
              {!isPayrollMode && hasIncorrectMarks && (
                <button
                  type="button"
                  onClick={() => submitDecision('CORRECTION_REQUESTED')}
                  disabled={deciding}
                  className="rounded-lg border border-rose-300 bg-white px-4 py-2.5 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                >
                  {deciding ? 'Submitting...' : 'Send for correction'}
                </button>
              )}
              {canReject && (
                <button
                  type="button"
                  onClick={openRejectConfirm}
                  disabled={deciding}
                  className="rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {alreadyApprovedForCorrection && isPayrollMode ? 'Reject for correction' : 'Reject'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {rejectConfirmOpen && (
        <ModalOverlay
          onClose={closeRejectConfirm}
          backdropClassName="bg-slate-900/50"
          zIndex={Z_MODAL_NESTED}
        >
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl">
            <h3 className="text-lg font-semibold text-slate-900">Reject application?</h3>
            <p className="mt-1 text-sm text-slate-600">
              This will reject{' '}
              <span className="font-medium text-slate-900">{employeeName || 'this employee'}</span>
              . Please add a reason to continue.
            </p>
            <label className="mt-4 mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500" htmlFor="reject-confirm-reason">
              Reason <span className="text-rose-500">*</span>
            </label>
            <textarea
              id="reject-confirm-reason"
              value={rejectReason}
              onChange={(e) => {
                setRejectReason(e.target.value);
                setRejectConfirmError('');
              }}
              rows={4}
              placeholder="Enter the reason for rejection..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-300"
              autoFocus
            />
            {rejectConfirmError && <p className="mt-2 text-sm text-rose-600">{rejectConfirmError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deciding}
                onClick={closeRejectConfirm}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deciding || !rejectReason.trim()}
                onClick={confirmReject}
                className="rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                {deciding ? 'Rejecting…' : 'Confirm reject'}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}
    </ModalOverlay>
  );
}
