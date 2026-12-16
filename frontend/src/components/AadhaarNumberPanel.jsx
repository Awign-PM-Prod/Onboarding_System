import { useState } from 'react';
import { aadhaarDigits, aadhaarNumberError, formatAadhaarInput } from '../lib/aadhaarNumber';

/** Review screen: enter (or correct) the 12-digit number from the uploaded Aadhaar card. */
export default function AadhaarNumberPanel({
  missing,
  blocksApproval,
  currentNumber,
  onSave,
  onCancel,
  onViewAadhaar
}) {
  const [value, setValue] = useState(() => formatAadhaarInput(currentNumber));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const problem = aadhaarNumberError(value);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(aadhaarDigits(value));
    } catch (err) {
      setError(err.message || 'Could not save the Aadhaar number.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className={`mb-5 rounded-xl border-2 p-4 ${missing ? 'border-rose-400 bg-rose-50' : 'border-slate-300 bg-slate-50'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">
          {missing ? 'Aadhaar number missing' : 'Correct Aadhaar number'}
        </h3>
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
      <p className="mt-1 text-sm text-slate-700">
        {missing &&
          (blocksApproval
            ? 'This application cannot be approved without it. '
            : 'The Payroll Lead cannot approve without it. ')}
        {onSave && 'Enter the 12 digits from the uploaded Aadhaar card.'}
      </p>
      {onSave && (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              aria-label="Aadhaar number"
              aria-invalid={Boolean(error)}
              inputMode="numeric"
              autoComplete="off"
              maxLength={14}
              placeholder="1234 5678 9012"
              value={value}
              onChange={(e) => {
                setValue(formatAadhaarInput(e.target.value));
                setError('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !saving) save();
              }}
              disabled={saving}
              className="w-44 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-300"
            />
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save number'}
            </button>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={saving}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
            )}
          </div>
          {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
        </>
      )}
    </section>
  );
}
