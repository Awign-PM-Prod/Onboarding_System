import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

/** Show a blob in a window that was opened synchronously on click (so popup blockers allow it). */
function showBlobIn(win, blob) {
  const url = URL.createObjectURL(blob);
  if (win) win.location.href = url;
  else window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function SuperAdminOfferLetterTemplatePage() {
  const [templates, setTemplates] = useState([]);
  const [placeholders, setPlaceholders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [copied, setCopied] = useState(false);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const data = await api.listOfferLetterTemplates();
      setError('');
      setTemplates(data?.templates ?? []);
      setPlaceholders(data?.placeholders ?? []);
    } catch (err) {
      setError(err.message || 'Could not load templates');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listOfferLetterTemplates()
      .then((data) => {
        if (cancelled) return;
        setTemplates(data?.templates ?? []);
        setPlaceholders(data?.placeholders ?? []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Could not load templates');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const active = templates.find((t) => t.is_active) || null;

  async function onUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadResult(null);
    try {
      const row = await api.uploadOfferLetterTemplate(file);
      setUploadResult({
        ok: true,
        message: `Uploaded as v${row.version} — ${row.placeholders?.length ?? 0} placeholders recognised. Preview it, then make it active.`
      });
      await load();
    } catch (err) {
      setUploadResult({
        ok: false,
        message: err.message || 'Upload failed',
        unknown: err.details?.unknown ?? [],
        missingRequired: err.details?.missingRequired ?? []
      });
    } finally {
      setUploading(false);
    }
  }

  async function onPreview(t) {
    const win = window.open('', '_blank');
    setBusyId(`preview:${t.id}`);
    setError('');
    try {
      showBlobIn(win, await api.previewOfferLetterTemplate(t.id));
    } catch (err) {
      win?.close();
      setError(err.message || 'Preview failed');
    } finally {
      setBusyId('');
    }
  }

  async function onDownload(t) {
    setBusyId(`download:${t.id}`);
    setError('');
    try {
      saveBlob(await api.downloadOfferLetterTemplate(t.id), `offer-letter-v${t.version}.docx`);
    } catch (err) {
      setError(err.message || 'Download failed');
    } finally {
      setBusyId('');
    }
  }

  async function onActivate(t) {
    if (!window.confirm(`Make v${t.version} the active template? New offer letters will use it.`)) return;
    setBusyId(`activate:${t.id}`);
    setError('');
    try {
      await api.activateOfferLetterTemplate(t.id);
      await load();
    } catch (err) {
      setError(err.message || 'Could not activate template');
    } finally {
      setBusyId('');
    }
  }

  async function copyPlaceholders() {
    const text = placeholders.map((p) => `{{${p.name}}}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Offer Letter Template</h1>
        <p className="mt-1 text-sm text-slate-500">
          Upload the offer letter as a Word (.docx) file. Type placeholders such as{' '}
          <code className="rounded bg-slate-100 px-1">{'{{employee_name}}'}</code> where values should appear.
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div>
      )}

      <section className="mb-6 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm text-slate-500">Active template</div>
            <div className="text-base font-semibold text-slate-900">
              {loading ? 'Loading…' : active ? `v${active.version} · uploaded ${formatDateTime(active.uploaded_at)}${active.uploaded_by_name ? ` by ${active.uploaded_by_name}` : ''}` : 'No template yet — upload a .docx'}
            </div>
          </div>
          <div className="flex gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="hidden"
              onChange={onUpload}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {uploading ? 'Uploading…' : 'Upload new template (.docx)'}
            </button>
            {active && (
              <button
                type="button"
                disabled={busyId === `download:${active.id}`}
                onClick={() => onDownload(active)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Download v{active.version}
              </button>
            )}
          </div>
        </div>

        {uploadResult && (
          <div
            className={`mt-4 rounded-lg border p-3 text-sm ${uploadResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-700'}`}
          >
            <div>{uploadResult.ok ? '✓ ' : '✗ '}{uploadResult.message}</div>
            {!uploadResult.ok && uploadResult.unknown?.length > 0 && (
              <div className="mt-1">Fix or remove: {uploadResult.unknown.map((n) => `{{${n}}}`).join(', ')}</div>
            )}
            {!uploadResult.ok && uploadResult.missingRequired?.length > 0 && (
              <div className="mt-1">Add: {uploadResult.missingRequired.map((n) => `{{${n}}}`).join(', ')}</div>
            )}
          </div>
        )}
      </section>

      <section className="mb-6 rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Available placeholders</h2>
          <button
            type="button"
            onClick={copyPlaceholders}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            {copied ? 'Copied' : 'Copy all'}
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {placeholders.map((p) => (
                <tr key={p.name}>
                  <td className="whitespace-nowrap py-2 pr-4 font-mono text-slate-900">{`{{${p.name}}}`}</td>
                  <td className="py-2 pr-4 text-slate-600">{p.description}</td>
                  <td className="whitespace-nowrap py-2 text-xs">
                    {p.required ? <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">Required</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          {'{{employee_signature}}'} becomes the employee’s signature image when they e-sign; use it wherever the signature
          should appear (it may appear more than once). The PDF keeps the letter's text, bold/italic/underline, alignment, tables, images and page breaks, and adds the Awign letterhead on every page; Word fonts, spacing and headers/footers are not copied exactly — preview before making a version active.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="mb-3 text-base font-semibold text-slate-900">History</h2>
        {templates.length === 0 ? (
          <p className="text-sm text-slate-500">{loading ? 'Loading…' : 'No templates uploaded yet.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-4">Version</th>
                  <th className="py-2 pr-4">File</th>
                  <th className="py-2 pr-4">Uploaded</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {templates.map((t) => (
                  <tr key={t.id}>
                    <td className="py-2 pr-4 font-semibold text-slate-900">v{t.version}</td>
                    <td className="py-2 pr-4 text-slate-600">{t.original_filename || '—'}</td>
                    <td className="py-2 pr-4 text-slate-600">
                      {formatDateTime(t.uploaded_at)}
                      {t.uploaded_by_name ? ` · ${t.uploaded_by_name}` : ''}
                    </td>
                    <td className="py-2 pr-4">
                      {t.is_active ? (
                        <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">Active</span>
                      ) : (
                        <span className="text-xs text-slate-500">Inactive</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2 text-right">
                      <button
                        type="button"
                        disabled={busyId === `preview:${t.id}`}
                        onClick={() => onPreview(t)}
                        className="mr-2 text-sm font-semibold text-blue-700 hover:underline disabled:opacity-60"
                      >
                        {busyId === `preview:${t.id}` ? 'Rendering…' : 'Preview'}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `download:${t.id}`}
                        onClick={() => onDownload(t)}
                        className="mr-2 text-sm font-semibold text-slate-700 hover:underline disabled:opacity-60"
                      >
                        Download
                      </button>
                      {!t.is_active && (
                        <button
                          type="button"
                          disabled={busyId === `activate:${t.id}`}
                          onClick={() => onActivate(t)}
                          className="text-sm font-semibold text-emerald-700 hover:underline disabled:opacity-60"
                        >
                          Make active
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
