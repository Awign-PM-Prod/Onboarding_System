import { useState } from 'react';
import OfferLetterPreviewModal from './OfferLetterPreviewModal';
import { canShowOfferLetter, offerLetterBadge } from '../../lib/offerLetterStatus';

const TONES = {
  slate: 'bg-slate-100 text-slate-700',
  blue: 'bg-blue-50 text-blue-700',
  amber: 'bg-amber-50 text-amber-800',
  green: 'bg-emerald-50 text-emerald-700'
};

/** Offer letter status + actions for one employee row (PM onboarding table, PL approved table). */
export default function OfferLetterCell({ row, clientId, onChanged }) {
  const [modal, setModal] = useState(null); // 'preview' | 'view' | null
  if (!canShowOfferLetter(row)) return <span className="text-xs text-slate-400">—</span>;

  const summary = row.offer_letter ?? null;
  const badge = offerLetterBadge(summary);

  return (
    <div className="flex min-w-[11rem] flex-col gap-1">
      <span className={`inline-flex w-fit rounded px-2 py-0.5 text-xs font-medium ${TONES[badge.tone]}`}>{badge.label}</span>
      {badge.changedWarning && <span className="text-xs text-amber-700">⚠ Details changed since sent</span>}
      <div className="flex gap-3 text-xs font-semibold">
        {badge.actions.includes('preview') && (
          <button type="button" className="text-indigo-700 hover:underline" onClick={() => setModal('preview')}>
            View offer letter
          </button>
        )}
        {badge.actions.includes('view') && (
          <button type="button" className="text-slate-700 hover:underline" onClick={() => setModal('view')}>
            {summary?.status === 'SIGNED' ? 'View signed' : 'View sent'}
          </button>
        )}
        {badge.actions.includes('resend') && (
          <button type="button" className="text-indigo-700 hover:underline" onClick={() => setModal('preview')}>
            Resend
          </button>
        )}
      </div>
      {modal && (
        <OfferLetterPreviewModal
          employee={row}
          clientId={clientId}
          mode={modal}
          currentStatus={summary?.status ?? null}
          currentLetterId={summary?.id ?? null}
          onClose={() => setModal(null)}
          onRefresh={onChanged}
          onSent={() => {
            setModal(null);
            onChanged?.();
          }}
        />
      )}
    </div>
  );
}
