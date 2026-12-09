import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { FilterSelect } from '../components/SuperAdminDateRangeFilters';
import { ACTION_BTN_PRIMARY } from '../lib/actionButtonStyles';
import { EMPLOYEE_DUMP_STATUS_OPTIONS, employeeDumpFilename, visibleDumpErrors } from '../lib/employeeDump';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function SuperAdminEmployeeDumpPage() {
  const [clients, setClients] = useState([]);
  const [clientId, setClientId] = useState('');
  const [status, setStatus] = useState('');
  // Count result is tagged with the filters it was fetched for; a mismatch means a fetch is in flight.
  const [countResult, setCountResult] = useState({ key: null, count: null, error: '' });
  const [clientsError, setClientsError] = useState('');
  // Tagged with the filters it happened under, so changing client or status clears it.
  const [downloadError, setDownloadError] = useState(null);
  const [downloading, setDownloading] = useState(false);

  const filterKey = `${clientId}|${status}`;
  const counting = countResult.key !== filterKey;
  const count = counting ? null : countResult.count;
  const errors = visibleDumpErrors({ filterKey, clientsError, countResult, downloadError });

  useEffect(() => {
    let cancelled = false;
    api
      .listClients()
      .then((data) => {
        if (!cancelled) setClients(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        if (!cancelled) setClientsError(err.message || 'Could not load clients.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const key = `${clientId}|${status}`;
    api
      .getEmployeeDumpCount({ clientId, status })
      .then((data) => {
        if (!cancelled) setCountResult({ key, count: Number(data?.count) || 0, error: '' });
      })
      .catch((err) => {
        if (!cancelled) {
          setCountResult({ key, count: null, error: err.message || 'Could not count employees.' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, status]);

  const clientOptions = useMemo(
    () => [
      { value: '', label: 'All clients' },
      ...[...clients]
        .sort((a, b) => String(a.client_name ?? '').localeCompare(String(b.client_name ?? '')))
        .map((c) => ({
          value: String(c.id),
          label: c.contract_code ? `${c.client_name} (${c.contract_code})` : c.client_name
        }))
    ],
    [clients]
  );

  const selectedClient = clientId ? clients.find((c) => String(c.id) === clientId) || null : null;

  const handleDownload = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      const blob = await api.downloadEmployeeDump({ clientId, status });
      downloadBlob(blob, employeeDumpFilename(selectedClient, new Date()));
    } catch (err) {
      setDownloadError({ key: filterKey, message: err.message || 'Could not download the employee dump.' });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Employee Dump</h1>
        <p className="mt-1 text-sm text-slate-500">
          PL-approved employees for the selected client and status (33 columns). Contains PAN,
          Aadhaar and bank numbers.
        </p>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <FilterSelect
          id="employee-dump-client"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          options={clientOptions}
          className="w-[18rem] max-w-full"
        />
        <FilterSelect
          id="employee-dump-status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={EMPLOYEE_DUMP_STATUS_OPTIONS}
          className="w-[13rem]"
        />
      </div>

      {errors.length > 0 ? (
        <div className="mb-4 space-y-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {errors.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-4 shadow-sm">
        <p className="text-sm text-slate-700">
          {counting ? (
            'Counting employees…'
          ) : count == null ? (
            '—'
          ) : (
            <>
              <span className="text-xl font-semibold tabular-nums text-slate-900">{count}</span>{' '}
              {count === 1 ? 'employee matches' : 'employees match'}
            </>
          )}
        </p>
        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading || counting || !count}
          className={ACTION_BTN_PRIMARY}
        >
          {downloading ? 'Downloading…' : 'Download CSV'}
        </button>
      </div>
    </main>
  );
}
