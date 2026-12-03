import { useEffect, useState } from 'react';
import ModalOverlay from '../ModalOverlay';
import { api } from '../../lib/api';
import { ACTION_BTN_PRIMARY, ACTION_BTN_SECONDARY } from '../../lib/actionButtonStyles';

function rupees(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `₹${v.toLocaleString('en-IN')}` : '—';
}

/**
 * Preview the filled offer letter, then send it.
 * mode: 'preview' (not sent yet / resend — shows the draft from current data) | 'view' (the letter already sent).
 */
export default function OfferLetterPreviewModal({ employee, clientId, mode = 'preview', currentStatus = null, currentLetterId = null, onClose, onSent, onRefresh }) {
  const isView = mode === 'view';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [pdfUrl, setPdfUrl] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    async function load() {
      try {
        if (isView) {
          const data = await api.getOfferLetter({ employeeId: employee.id, clientId });
          if (!cancelled) setPdfUrl(data?.url || '');
          return;
        }
        const data = await api.getOfferLetterPreview({ employeeId: employee.id, clientId });
        if (cancelled) return;
        setPreview(data);
        if ((data?.problems ?? []).length === 0) {
          const blob = await api.getOfferLetterPreviewPdf({ employeeId: employee.id, clientId });
          if (cancelled) return;
          objectUrl = URL.createObjectURL(blob);
          setPdfUrl(objectUrl);
        }
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load the offer letter');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [employee.id, clientId, isView]);

  const problems = preview?.problems ?? [];
  const values = preview?.values ?? {};
  const ctc = preview?.ctc ?? null;
  const canSend = !isView && !loading && problems.length === 0 && Boolean(pdfUrl);

  async function onSend() {
    if (currentStatus === 'SIGNED' && !window.confirm('This replaces the signed letter; the employee must sign again. Continue?')) {
      return;
    }
    setSending(true);
    setError('');
    try {
      const summary = await api.sendOfferLetter({ employeeId: employee.id, clientId, expectedCurrentId: currentLetterId });
      onSent?.(summary);
    } catch (err) {
      setError(err.message || 'Could not send the offer letter');
      if (err.status === 409) onRefresh?.();
    } finally {
      setSending(false);
    }
  }

  const title = isView
    ? `Offer letter — ${employee?.name || ''}`
    : `${currentStatus ? 'Resend' : 'Send'} offer letter — ${employee?.name || ''}`;

  return (
    <ModalOverlay onClose={onClose}>
      <div className="mx-auto flex h-[90vh] w-full max-w-4xl flex-col rounded-lg bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="font-semibold text-slate-900">{title}</h3>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-slate-700" aria-label="Close">
            ✕
          </button>
        </div>

        {!isView && preview && (
          <div className="border-b border-slate-200 px-5 py-3 text-sm text-slate-700">
            <div>
              {[values.employee_name, values.designation, values.date_of_joining && `DOJ ${values.date_of_joining}`, values.contract_tenure, values.client_name]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {ctc && (
              <div className="mt-1 font-semibold text-slate-900">
                {rupees(ctc.annual)} / year
                {ctc.source === 'CALCULATED' && (
                  <span className="ml-1 font-normal text-slate-600">
                    (calculated from Net Pay {rupees(ctc.net_pay_monthly)} / month)
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {problems.length > 0 && (
          <div className="mx-5 mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <div className="font-semibold">This letter can’t be sent yet:</div>
            <ul className="mt-1 list-disc pl-5">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <div className="mx-5 mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>
        )}

        <div className="min-h-0 flex-1 p-5">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">Preparing the letter…</div>
          ) : pdfUrl ? (
            <iframe title="Offer letter" src={pdfUrl} className="h-full w-full rounded border border-slate-200" />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">No preview available.</div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} className={ACTION_BTN_SECONDARY}>
            Close
          </button>
          {!isView && (
            <button type="button" disabled={!canSend || sending} onClick={onSend} className={ACTION_BTN_PRIMARY}>
              {sending ? 'Sending…' : 'Send to employee'}
            </button>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
}
