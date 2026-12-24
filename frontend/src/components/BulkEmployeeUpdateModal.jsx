import { useState } from 'react';
import { api } from '../lib/api';
import ModalOverlay from './ModalOverlay';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const EXIT_LABEL = { R: 'Resigned', AB: 'Abscond', T: 'Termination' };

function isoToDdMmYyyy(iso) {
  const [y, m, d] = String(iso ?? '').slice(0, 10).split('-');
  return d && m && y ? `${d}-${m}-${y}` : '';
}

function changeText(row) {
  const parts = [];
  if (row.empCode) parts.push(`Employee ID ${row.empCode.from || '—'} → ${row.empCode.to}`);
  if (row.lwd) parts.push(`Exit on ${isoToDdMmYyyy(row.lwd.date)} (${EXIT_LABEL[row.lwd.exitCode] || row.lwd.exitCode})`);
  return parts.join('; ');
}

const STATUS_STYLE = {
  update: 'bg-indigo-50 text-indigo-700',
  no_change: 'bg-slate-100 text-slate-600',
  error: 'bg-rose-50 text-rose-700'
};
const STATUS_LABEL = { update: 'Will update', no_change: 'No change', error: 'Error' };

/**
 * Bulk Employee ID / LWD update for one client: download the blank template, upload it filled in,
 * check the preview, then apply. A date in LWD marks that employee Exited.
 */
export default function BulkEmployeeUpdateModal({ clientId, clientName, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const downloadTemplate = async () => {
    setError('');
    setBusy('template');
    try {
      downloadBlob(await api.downloadBulkEmployeeUpdateTemplate(), 'employee-update-template.csv');
    } catch (err) {
      setError(err.message || 'Could not download the template.');
    } finally {
      setBusy('');
    }
  };

  const chooseFile = async (picked) => {
    setFile(picked);
    setPreview(null);
    setResult(null);
    setError('');
    if (!picked) return;
    setBusy('preview');
    try {
      setPreview(await api.previewBulkEmployeeUpdate(clientId, picked));
    } catch (err) {
      setError(err.message || 'Could not read the file.');
    } finally {
      setBusy('');
    }
  };

  const apply = async () => {
    if (!file) return;
    setError('');
    setBusy('apply');
    try {
      const out = await api.applyBulkEmployeeUpdate(clientId, file, preview?.fingerprint);
      setResult(out);
      onDone?.();
    } catch (err) {
      setError(err.message || 'Could not apply the changes.');
      // The data changed since the preview: show the current preview so they can check it again.
      if (err.status === 409) {
        try {
          setPreview(await api.previewBulkEmployeeUpdate(clientId, file));
        } catch {
          /* keep the error above */
        }
      }
    } finally {
      setBusy('');
    }
  };

  const summary = preview?.summary;
  const canApply = Boolean(preview) && summary?.error === 0 && summary?.update > 0 && !result;

  return (
    <ModalOverlay onClose={busy === 'apply' ? undefined : onClose}>
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div className="min-w-0">
            <h3 className="font-semibold text-slate-900">Bulk update Employee ID / LWD</h3>
            {clientName ? <p className="truncate text-xs text-slate-500">{clientName}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy === 'apply'}
            className="text-slate-500 hover:text-slate-700 disabled:opacity-50"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
          <ol className="list-decimal space-y-1 pl-5 text-slate-600">
            <li>
              Download the template and add one row per employee: Employee Name, Mobile, Email, Employee ID, LWD,
              Exit Reason.
            </li>
            <li>
              Rows are matched by <span className="font-medium text-slate-800">Mobile</span>. An Employee ID replaces the
              current one.
            </li>
            <li>
              Leave <span className="font-medium text-slate-800">LWD</span> empty for employees still working. A date
              (DD-MM-YYYY) marks them Exited. Exit Reason: Resigned (default), Abscond or Termination.
            </li>
          </ol>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={downloadTemplate}
              disabled={busy === 'template'}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {busy === 'template' ? 'Downloading…' : 'Download template'}
            </button>
            <label className="cursor-pointer rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 font-medium text-indigo-700 hover:bg-indigo-100">
              {file ? 'Choose another file' : 'Upload filled file'}
              <input
                type="file"
                accept=".csv,.xlsx"
                className="hidden"
                disabled={Boolean(busy)}
                onChange={(e) => {
                  chooseFile(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
            </label>
            {file ? <span className="truncate text-xs text-slate-500">{file.name}</span> : null}
          </div>

          {busy === 'preview' && <p className="text-slate-500">Checking the file…</p>}
          {error && <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">{error}</p>}

          {preview && (
            <>
              <p className="text-slate-700">
                <span className="font-semibold">{summary.update}</span> to update ·{' '}
                <span className="font-semibold">{summary.no_change}</span> no change ·{' '}
                <span className={summary.error ? 'font-semibold text-rose-700' : 'font-semibold'}>{summary.error}</span>{' '}
                with errors
              </p>
              {(preview.warnings ?? []).map((w) => (
                <p key={w} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                  {w}
                </p>
              ))}
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Row</th>
                      <th className="px-3 py-2 text-left font-medium">Employee</th>
                      <th className="px-3 py-2 text-left font-medium">Mobile</th>
                      <th className="px-3 py-2 text-left font-medium">Change</th>
                      <th className="px-3 py-2 text-left font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.rows.map((r) => (
                      <tr key={r.line} className="align-top">
                        <td className="px-3 py-2 text-slate-500">{r.line}</td>
                        <td className="px-3 py-2 text-slate-900">{r.name || '—'}</td>
                        <td className="px-3 py-2 text-slate-700">{r.mobile || '—'}</td>
                        <td className="px-3 py-2 text-slate-700">
                          {r.status === 'error' ? (
                            <span className="text-rose-700">{r.errors.join(' ')}</span>
                          ) : (
                            changeText(r) || '—'
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex rounded-full px-2 py-0.5 font-medium ${STATUS_STYLE[r.status]}`}>
                            {STATUS_LABEL[r.status]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {summary.error > 0 && (
                <p className="text-rose-700">Fix the rows with errors and upload the file again.</p>
              )}
            </>
          )}

          {result && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
              <p>
                Done: {result.updated} Employee ID(s) updated, {result.exited} employee(s) marked Exited.
              </p>
              {(result.failed ?? []).length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-rose-700">
                  {result.failed.map((f) => (
                    <li key={f.line}>
                      Row {f.line} ({f.name || 'employee'}): {f.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy === 'apply'}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={apply}
              disabled={!canApply || Boolean(busy)}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === 'apply' ? 'Applying…' : `Apply ${summary?.update ?? 0} change${summary?.update === 1 ? '' : 's'}`}
            </button>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
}
