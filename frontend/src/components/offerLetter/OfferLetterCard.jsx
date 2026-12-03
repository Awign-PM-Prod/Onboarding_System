import { useCallback, useEffect, useState } from 'react';
import SignOfferLetterModal from './SignOfferLetterModal';
import { api } from '../../lib/api';
import { offerLetterCardState } from '../../lib/offerLetterCard';

/** Employee's Offer Letter card on /onboarding-status (after mobile OTP login). */
export default function OfferLetterCard({ mobile, employeeId, sessionToken }) {
  const [letter, setLetter] = useState(null);
  const [error, setError] = useState('');
  const [signing, setSigning] = useState(false);
  const [justSigned, setJustSigned] = useState(false);

  const fetchLetter = useCallback(
    () => api.getPublicOfferLetter({ mobile, employeeId, sessionToken }).then((data) => data?.letter ?? null),
    [mobile, employeeId, sessionToken]
  );

  useEffect(() => {
    if (!sessionToken) return undefined;
    let cancelled = false;
    fetchLetter()
      .then((l) => {
        if (!cancelled) setLetter(l);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Could not load your offer letter');
      });
    return () => {
      cancelled = true;
    };
  }, [fetchLetter, sessionToken]);

  // Letter links are short-lived (10 min): fetch a fresh one each time the employee opens the letter.
  async function openLetter() {
    const win = window.open('', '_blank'); // opened synchronously so popup blockers allow it
    try {
      const fresh = await fetchLetter();
      setLetter(fresh);
      if (fresh?.url && win) win.location.href = fresh.url;
      else win?.close();
    } catch (err) {
      win?.close();
      setError(err.message || 'Could not open your offer letter');
    }
  }

  async function startSigning() {
    try {
      setLetter(await fetchLetter());
      setSigning(true);
    } catch (err) {
      setError(err.message || 'Could not load your offer letter');
    }
  }

  const state = offerLetterCardState(letter);
  if (state.kind === 'hidden') {
    return error ? <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div> : null;
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h3 className="text-lg font-semibold text-slate-900">Offer Letter</h3>
      {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
      <p className={`mt-1 text-sm ${state.kind === 'expired' ? 'text-amber-800' : 'text-slate-600'}`}>{state.subtitle}</p>
      {justSigned && (
        <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-800">
          Thank you — your offer letter is signed. A copy has been emailed to you.
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {letter && (
          <button
            type="button"
            onClick={openLetter}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
          >
            {state.kind === 'signed' ? 'Download signed letter' : 'View letter'}
          </button>
        )}
        {state.kind === 'sign' && (
          <button
            type="button"
            onClick={startSigning}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
          >
            Sign offer letter
          </button>
        )}
      </div>
      {signing && (
        <SignOfferLetterModal
          letter={letter}
          mobile={mobile}
          employeeId={employeeId}
          sessionToken={sessionToken}
          onClose={() => setSigning(false)}
          onSigned={async () => {
            setSigning(false);
            setJustSigned(true);
            try {
              setLetter(await fetchLetter());
            } catch (err) {
              setError(err.message || 'Could not refresh your offer letter');
            }
          }}
        />
      )}
    </section>
  );
}
