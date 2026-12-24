import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { FilterSelect } from '../components/SuperAdminDateRangeFilters';
import { ACTION_BTN_PRIMARY } from '../lib/actionButtonStyles';
import {
  EMPLOYEE_DUMP_STATUS_OPTIONS,
  dumpEmployeeMatches,
  dumpRequestEmployeeIds,
  employeeDumpFilename,
  toggleIds
} from '../lib/employeeDump';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const SEARCH_INPUT =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100';
const LINK_BTN = 'text-xs font-medium text-indigo-700 hover:text-indigo-900 disabled:text-slate-400';

function clientLabel(c) {
  return c.contract_code ? `${c.client_name} (${c.contract_code})` : c.client_name;
}

export default function SuperAdminEmployeeDumpPage() {
  const [clients, setClients] = useState([]);
  const [clientsError, setClientsError] = useState('');
  const [clientSearch, setClientSearch] = useState('');
  const [chosenClientIds, setChosenClientIds] = useState(() => new Set());
  const [status, setStatus] = useState('');

  // Employee list is tagged with the filters it was fetched for; a mismatch means a fetch is in flight.
  const [employeeResult, setEmployeeResult] = useState({ key: null, employees: [], error: '' });
  const [selected, setSelected] = useState(() => new Set());
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  const chosenIds = useMemo(() => [...chosenClientIds].sort(), [chosenClientIds]);
  const filterKey = `${chosenIds.join(',')}|${status}`;
  const loadingEmployees = chosenIds.length > 0 && employeeResult.key !== filterKey;
  const employees = useMemo(
    () => (chosenIds.length > 0 && employeeResult.key === filterKey ? employeeResult.employees : []),
    [chosenIds.length, employeeResult, filterKey]
  );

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
    if (chosenIds.length === 0) return undefined;
    let cancelled = false;
    const key = `${chosenIds.join(',')}|${status}`;
    api
      .listEmployeeDumpEmployees({ clientIds: chosenIds, status })
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data?.employees) ? data.employees : [];
        setEmployeeResult({ key, employees: list, error: '' });
        // Everyone starts ticked; untick the ones to leave out.
        setSelected(new Set(list.map((e) => e.id)));
      })
      .catch((err) => {
        if (!cancelled) setEmployeeResult({ key, employees: [], error: err.message || 'Could not load employees.' });
      });
    return () => {
      cancelled = true;
    };
  }, [chosenIds, status]);

  const sortedClients = useMemo(
    () => [...clients].sort((a, b) => String(a.client_name ?? '').localeCompare(String(b.client_name ?? ''))),
    [clients]
  );
  const visibleClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return sortedClients;
    return sortedClients.filter((c) => clientLabel(c).toLowerCase().includes(q));
  }, [sortedClients, clientSearch]);
  const visibleEmployees = useMemo(
    () => employees.filter((e) => dumpEmployeeMatches(e, employeeSearch)),
    [employees, employeeSearch]
  );
  const visibleEmployeeIds = visibleEmployees.map((e) => e.id);
  const allVisibleTicked = visibleEmployeeIds.length > 0 && visibleEmployeeIds.every((id) => selected.has(id));
  const tickedCount = employees.filter((e) => selected.has(e.id)).length;

  const chooseClients = (next) => {
    setChosenClientIds(next);
    setDownloadError('');
  };

  const handleDownload = async () => {
    setDownloading(true);
    setDownloadError('');
    try {
      const blob = await api.downloadEmployeeDump({
        clientIds: chosenIds,
        employeeIds: dumpRequestEmployeeIds(employees, selected),
        status
      });
      const onlyClient = chosenIds.length === 1 ? clients.find((c) => String(c.id) === chosenIds[0]) : null;
      downloadBlob(blob, employeeDumpFilename(onlyClient, new Date()));
    } catch (err) {
      setDownloadError(err.message || 'Could not download the employee dump.');
    } finally {
      setDownloading(false);
    }
  };

  const errors = [clientsError, employeeResult.key === filterKey ? employeeResult.error : '', downloadError].filter(
    Boolean
  );

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Employee Dump</h1>
        <p className="mt-1 text-sm text-slate-500">
          Choose clients, then tick the PL-approved employees to download (template columns plus Employee ID).
          Contains PAN, Aadhaar and bank numbers.
        </p>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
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

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">1. Clients</h2>
            <div className="flex items-center gap-3">
              <button
                type="button"
                className={LINK_BTN}
                onClick={() => chooseClients(toggleIds(chosenClientIds, visibleClients.map((c) => String(c.id))))}
                disabled={visibleClients.length === 0}
              >
                {visibleClients.length > 0 && visibleClients.every((c) => chosenClientIds.has(String(c.id)))
                  ? 'Clear'
                  : 'Select all'}
              </button>
            </div>
          </div>
          <input
            type="search"
            value={clientSearch}
            onChange={(e) => setClientSearch(e.target.value)}
            placeholder="Search clients"
            aria-label="Search clients"
            className={SEARCH_INPUT}
          />
          <ul className="mt-3 max-h-[26rem] space-y-0.5 overflow-y-auto pr-1">
            {visibleClients.map((c) => {
              const cid = String(c.id);
              return (
                <li key={cid}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={chosenClientIds.has(cid)}
                      onChange={() => chooseClients(toggleIds(chosenClientIds, [cid]))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span className="min-w-0 truncate">{clientLabel(c)}</span>
                  </label>
                </li>
              );
            })}
            {visibleClients.length === 0 && <li className="px-2 py-3 text-sm text-slate-500">No clients found.</li>}
          </ul>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">2. Employees</h2>
            {employees.length > 0 && (
              <button
                type="button"
                className={LINK_BTN}
                onClick={() => setSelected(toggleIds(selected, visibleEmployeeIds))}
                disabled={visibleEmployeeIds.length === 0}
              >
                {allVisibleTicked ? 'Untick all' : 'Select all'}
              </button>
            )}
          </div>
          {chosenIds.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">Choose one or more clients to see their employees.</p>
          ) : loadingEmployees ? (
            <p className="py-10 text-center text-sm text-slate-500">Loading employees…</p>
          ) : employees.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">No PL-approved employees match these filters.</p>
          ) : (
            <>
              <input
                type="search"
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
                placeholder="Search by name, mobile or Employee ID"
                aria-label="Search employees"
                className={SEARCH_INPUT}
              />
              <ul className="mt-3 max-h-[26rem] divide-y divide-slate-100 overflow-y-auto pr-1">
                {visibleEmployees.map((e) => (
                  <li key={e.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-2 py-2 text-sm hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={selected.has(e.id)}
                        onChange={() => setSelected(toggleIds(selected, [e.id]))}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-slate-900">{e.name || '—'}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {[e.mobile, e.emp_code ? `ID ${e.emp_code}` : null, chosenIds.length > 1 ? e.client_name : null]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
                {visibleEmployees.length === 0 && (
                  <li className="px-2 py-3 text-sm text-slate-500">No employees match your search.</li>
                )}
              </ul>
            </>
          )}
        </section>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-4 shadow-sm">
        <p className="text-sm text-slate-700">
          <span className="text-xl font-semibold tabular-nums text-slate-900">{tickedCount}</span>{' '}
          of {employees.length} {employees.length === 1 ? 'employee' : 'employees'} selected
        </p>
        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading || loadingEmployees || tickedCount === 0}
          className={ACTION_BTN_PRIMARY}
        >
          {downloading ? 'Downloading…' : 'Download CSV'}
        </button>
      </div>
    </main>
  );
}
