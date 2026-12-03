/**
 * How a PAN / bank account was verified. The wording carries the meaning on its
 * own; colour is only a secondary cue.
 *
 *   API        – name matched Aadhaar via the Income Tax / bank API.
 *   UNVERIFIED – name did not match Aadhaar; PM must compare the document.
 *   PM         – PM compared the document and approved manually.
 */

const DOC_SOURCE = { pan: 'Income Tax', bank: 'bank' };
const DOC_TITLE = { pan: 'PAN', bank: 'Bank' };

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

const STYLES = {
  API: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  PM: 'border-amber-300 bg-amber-50 text-amber-900',
  UNVERIFIED: 'border-rose-400 bg-rose-50 text-rose-800',
};

/**
 * @param {{ type: 'API'|'PM'|'UNVERIFIED'|null, doc: 'pan'|'bank', verifiedBy?: string|null,
 *           verifiedAt?: string|null, compact?: boolean, withDocName?: boolean }} props
 */
export default function KycVerificationBadge({
  type,
  doc,
  verifiedBy = null,
  verifiedAt = null,
  compact = false,
  withDocName = false,
}) {
  if (!type) return null;
  const prefix = withDocName ? `${DOC_TITLE[doc]}: ` : '';
  let title;
  let detail;
  let tooltip;
  if (type === 'API') {
    title = `${prefix}✓ Verified by API`;
    detail = `Name matched Aadhaar in ${DOC_SOURCE[doc]} records automatically.`;
    tooltip = detail;
  } else if (type === 'PM') {
    title = `${prefix}✓ Verified manually by PM`;
    const who = [verifiedBy, formatDate(verifiedAt)].filter(Boolean).join(' · ');
    detail = `Name did not match Aadhaar; ${who ? `checked by ${who}` : 'checked by the Program Manager'} against the uploaded document.`;
    tooltip = `Not an API verification. ${detail}`;
  } else {
    title = `${prefix}⚠ Unverified: PM must verify`;
    detail = `Name in ${DOC_SOURCE[doc]} records does not match Aadhaar. Compare with the uploaded document before approving.`;
    tooltip = detail;
  }

  return (
    <span
      title={tooltip}
      className={`inline-flex max-w-full flex-col rounded-md border px-2 py-1 text-left ${STYLES[type]} ${
        compact ? 'text-[11px]' : 'text-xs'
      }`}
    >
      <span className="font-bold">{title}</span>
      {!compact && <span className="mt-0.5 font-normal leading-snug">{detail}</span>}
    </span>
  );
}
