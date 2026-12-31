import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useWorkspacePaths } from '../context/WorkspaceBasePath';
import { ACTION_BTN_PRIMARY, ACTION_BTN_SECONDARY } from '../lib/actionButtonStyles';
import { formatContractPeriod } from '../lib/clientCsv';
import { CLIENT_TYPE_LABELS, clientTypeOrDefault } from '../lib/clientType';
import ClientCsvImportModal from '../components/ClientCsvImportModal';
import ModalOverlay from '../components/ModalOverlay';
import ClientStatusBadge from '../components/ClientStatusBadge';
import ClientStatusFilter from '../components/ClientStatusFilter';
import GlobalSearch from '../components/GlobalSearch';
import { isClientActive, matchesClientStatusFilter } from '../lib/clientStatus';
import {
  allVisibleSelected,
  masterReportDownloadPlan,
  selectVisibleClients,
  toggleClientId,
  untickAllClients
} from '../lib/masterReportSelection';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function compareByName(a, b) {
  return String(a.client_name || '').localeCompare(String(b.client_name || ''));
}

/** Sort by contract start, then end (open-ended last when ascending). */
function compareContractPeriod(a, b, dir) {
  const mult = dir === 'asc' ? 1 : -1;
  const aStart = String(a.contract_start_date || '');
  const bStart = String(b.contract_start_date || '');
  if (aStart !== bStart) {
    if (!aStart) return 1;
    if (!bStart) return -1;
    return aStart.localeCompare(bStart) * mult;
  }
  const aOpen = Boolean(a.open_ended_contract) || !a.contract_end_date;
  const bOpen = Boolean(b.open_ended_contract) || !b.contract_end_date;
  if (aOpen !== bOpen) return (aOpen ? 1 : -1) * mult;
  const aEnd = String(a.contract_end_date || '');
  const bEnd = String(b.contract_end_date || '');
  if (aEnd !== bEnd) {
    if (!aEnd) return 1;
    if (!bEnd) return -1;
    return aEnd.localeCompare(bEnd) * mult;
  }
  return compareByName(a, b);
}

/** Sort by applicable, then amount, then insurer name. */
function compareInsurance(a, b, dir) {
  const mult = dir === 'asc' ? 1 : -1;
  const aApp = a.insurance_applicable ? 1 : 0;
  const bApp = b.insurance_applicable ? 1 : 0;
  if (aApp !== bApp) return (aApp - bApp) * mult;
  const aAmt = Number(a.insurance_amount);
  const bAmt = Number(b.insurance_amount);
  const aAmtN = Number.isFinite(aAmt) ? aAmt : 0;
  const bAmtN = Number.isFinite(bAmt) ? bAmt : 0;
  if (aAmtN !== bAmtN) return (aAmtN - bAmtN) * mult;
  const nameCmp = String(a.insurance_name || '').localeCompare(String(b.insurance_name || ''), undefined, {
    sensitivity: 'base',
  });
  if (nameCmp) return nameCmp * mult;
  return compareByName(a, b);
}

const ROW_BTN_BASE =
  'inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border px-3 text-xs font-medium shadow-sm disabled:opacity-60';
const ROW_BTN_NEUTRAL = `${ROW_BTN_BASE} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
const ROW_BTN_DANGER = `${ROW_BTN_BASE} border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100`;
const ROW_BTN_SUCCESS = `${ROW_BTN_BASE} border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100`;

function PencilIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden
    >
      <path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
      <path d="M19.5 7.125L16.862 4.487" />
    </svg>
  );
}

function SortableColumnHeader({ label, active, sortDir, onClick, ariaLabel }) {
  return (
    <th className="px-3 py-2.5 text-left font-medium">
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900"
        aria-label={ariaLabel}
      >
        {label}
        <span className="inline-flex flex-col text-[10px] leading-none text-slate-400" aria-hidden>
          <span className={active && sortDir === 'asc' ? 'text-slate-700' : ''}>▲</span>
          <span className={active && sortDir === 'desc' ? 'text-slate-700' : ''}>▼</span>
        </span>
      </button>
    </th>
  );
}

export default function PayrollLeadClientsPage() {
  const paths = useWorkspacePaths();
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('');
  const [sortDir, setSortDir] = useState('asc');
  const [exportingId, setExportingId] = useState(null);
  const [showImport, setShowImport] = useState(false);
  const [downloadingMaster, setDownloadingMaster] = useState(false);
  const [selectedClientIds, setSelectedClientIds] = useState(() => new Set());
  const [masterSelectWarning, setMasterSelectWarning] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [statusTarget, setStatusTarget] = useState(null);
  const [statusSaving, setStatusSaving] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [success, setSuccess] = useState('');
  const isSuperAdminWorkspace = paths.basePath === '/super-admin';

  const openStatusChange = (client) => {
    setStatusTarget(client);
    setStatusError('');
    setSuccess('');
  };

  const closeStatusChange = () => {
    if (statusSaving) return;
    setStatusTarget(null);
    setStatusError('');
  };

  const handleStatusChange = async () => {
    if (!statusTarget) return;
    const nextActive = !isClientActive(statusTarget);
    setStatusSaving(true);
    setStatusError('');
    try {
      const updated = await api.setClientActive(statusTarget.id, nextActive);
      setClients((prev) =>
        prev.map((c) => (c.id === statusTarget.id ? { ...c, ...updated } : c))
      );
      setSuccess(
        `${statusTarget.client_name || statusTarget.contract_code} marked as ${
          nextActive ? 'Active' : 'Inactive'
        }.`
      );
      setStatusTarget(null);
    } catch (err) {
      setStatusError(err.message || 'Could not update client status.');
    } finally {
      setStatusSaving(false);
    }
  };

  const handleDownloadMaster = async () => {
    const plan = masterReportDownloadPlan(selectedClientIds);
    if (!plan.ok) {
      setMasterSelectWarning(plan.warning);
      setActionError('');
      return;
    }
    setDownloadingMaster(true);
    setActionError('');
    setMasterSelectWarning('');
    try {
      const blob = await api.downloadMasterReport(plan.clientIds);
      const selectedClients = clients.filter((c) => selectedClientIds.has(c.id));
      const allClientsSelected = clients.length > 0 && clients.every((c) => selectedClientIds.has(c.id));
      let filename = 'master-report-selected-clients.csv';
      if (allClientsSelected) {
        filename = isSuperAdminWorkspace ? 'master-report-all-clients.csv' : 'master-report-my-clients.csv';
      } else if (selectedClients.length === 1) {
        const safeName = (selectedClients[0].client_name || 'client').replace(/[^\w-]+/g, '_').slice(0, 40);
        filename = `master-report-${safeName}.csv`;
      }
      downloadBlob(blob, filename);
    } catch (err) {
      setActionError(err.message || 'Could not download master report.');
    } finally {
      setDownloadingMaster(false);
    }
  };

  const load = async () => {
    setLoading(true);
    setError('');
    setActionError('');
    try {
      const data = await api.listClients();
      setClients(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message || 'Could not load clients.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const exportClient = async (client) => {
    setExportingId(client.id);
    setActionError('');
    try {
      const blob = await api.exportClientCsv(client.id);
      const safeCode = String(client.contract_code || 'client')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .slice(0, 40);
      downloadBlob(blob, `client-${safeCode}-export.csv`);
    } catch (err) {
      setActionError(err.message || 'Could not export client details.');
    } finally {
      setExportingId(null);
    }
  };

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const filtered = clients
    .filter((c) => {
      if (!matchesClientStatusFilter(c, statusFilter)) return false;
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        c.client_name?.toLowerCase().includes(q) ||
        c.contract_code?.toLowerCase().includes(q) ||
        c.program_manager_name?.toLowerCase().includes(q) ||
        c.payroll_lead_name?.toLowerCase().includes(q) ||
        c.entity?.toLowerCase().includes(q) ||
        c.state?.toLowerCase().includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      if (sortKey === 'contract_period') return compareContractPeriod(a, b, sortDir);
      if (sortKey === 'insurance') return compareInsurance(a, b, sortDir);
      return 0;
    });

  const visibleClientIds = filtered.map((c) => c.id);
  const visibleAllSelected = allVisibleSelected(selectedClientIds, visibleClientIds);
  const selectedCount = selectedClientIds.size;

  const updateSelection = (next) => {
    setSelectedClientIds(next);
    if (next.size > 0) setMasterSelectWarning('');
  };

  return (
    <main className="mx-auto max-w-screen-2xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            {isSuperAdminWorkspace ? 'All Clients' : 'Clients'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isSuperAdminWorkspace
              ? 'Org-wide client workspace — create, edit, operate any client. Download a master employee report.'
              : 'Select a client to open its workspace, or add a new client.'}
          </p>
          <GlobalSearch className="mt-4" />
        </div>
        <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
          <div className="min-w-0 flex-1 sm:w-64 sm:flex-none">
            <input
              type="search"
              placeholder="Filter this list…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>
          <ClientStatusFilter value={statusFilter} onChange={setStatusFilter} />
          <button
            type="button"
            onClick={handleDownloadMaster}
            disabled={downloadingMaster || loading}
            className={ACTION_BTN_SECONDARY}
          >
            {downloadingMaster ? 'Downloading…' : 'Master report'}
          </button>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className={ACTION_BTN_SECONDARY}
          >
            Import CSV
          </button>
          <Link
            to={paths.clientNew}
            className={ACTION_BTN_PRIMARY}
          >
            Add Client
          </Link>
        </div>
      </div>

      {loading && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-slate-500 shadow-sm">
          Loading clients…
        </div>
      )}

      {error && !loading && (
        <div className="mb-4 flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          <span>{error}</span>
          <button type="button" onClick={load} className="text-sm underline">
            Retry
          </button>
        </div>
      )}

      {actionError && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          {actionError}
        </div>
      )}

      {masterSelectWarning && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {masterSelectWarning}
        </div>
      )}

      {success && !loading && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          {success}
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
          <p className="font-medium text-slate-700">
            {search || statusFilter !== 'ALL'
              ? 'No clients match your filters.'
              : isSuperAdminWorkspace
                ? 'No clients yet.'
                : 'No clients are allocated to you yet. Ask a Super Admin to allocate clients.'}
          </p>
          {!search && statusFilter === 'ALL' && (
            <Link
              to={paths.clientNew}
              className="mt-3 inline-flex text-sm font-medium text-indigo-700 hover:underline"
            >
              Add your first client
            </Link>
          )}
        </div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {search || statusFilter !== 'ALL'
                ? `${filtered.length} result${filtered.length !== 1 ? 's' : ''}`
                : `${clients.length} client${clients.length !== 1 ? 's' : ''}`}
              {selectedCount > 0 && (
                <span className="ml-2 font-normal text-slate-500">
                  {selectedCount} selected
                </span>
              )}
            </h2>
            <button
              type="button"
              onClick={() =>
                updateSelection(
                  visibleAllSelected
                    ? untickAllClients()
                    : selectVisibleClients(selectedClientIds, visibleClientIds)
                )
              }
              className="text-sm font-medium text-indigo-700 hover:underline"
            >
              {visibleAllSelected ? 'Untick all' : 'Select all'}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-left font-medium">
                    <input
                      type="checkbox"
                      checked={visibleAllSelected}
                      ref={(el) => {
                        if (el) {
                          el.indeterminate =
                            !visibleAllSelected &&
                            visibleClientIds.some((id) => selectedClientIds.has(id));
                        }
                      }}
                      onChange={() =>
                        updateSelection(
                          visibleAllSelected
                            ? untickAllClients()
                            : selectVisibleClients(selectedClientIds, visibleClientIds)
                        )
                      }
                      aria-label={visibleAllSelected ? 'Untick all clients' : 'Select all visible clients'}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                  </th>
                  <th className="px-3 py-2.5 text-left font-medium">Client</th>
                  <th className="px-3 py-2.5 text-left font-medium">Status</th>
                  <th className="px-3 py-2.5 text-left font-medium">Entity</th>
                  <th className="px-3 py-2.5 text-left font-medium">State</th>
                  <th className="px-3 py-2.5 text-left font-medium">Type</th>
                  <th className="px-3 py-2.5 text-left font-medium">Contract Code</th>
                  <th className="px-3 py-2.5 text-left font-medium">Program Manager</th>
                  <th className="px-3 py-2.5 text-left font-medium">Payroll Lead</th>
                  <SortableColumnHeader
                    label="Contract Period"
                    active={sortKey === 'contract_period'}
                    sortDir={sortDir}
                    onClick={() => toggleSort('contract_period')}
                    ariaLabel={`Sort by contract period, currently ${
                      sortKey === 'contract_period'
                        ? sortDir === 'asc'
                          ? 'earliest first'
                          : 'latest first'
                        : 'unsorted'
                    }`}
                  />
                  <SortableColumnHeader
                    label="Insurance"
                    active={sortKey === 'insurance'}
                    sortDir={sortDir}
                    onClick={() => toggleSort('insurance')}
                    ariaLabel={`Sort by insurance, currently ${
                      sortKey === 'insurance'
                        ? sortDir === 'asc'
                          ? 'none then lowest amount'
                          : 'highest amount then none'
                        : 'unsorted'
                    }`}
                  />
                  <th className="px-3 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c) => (
                  <tr
                    key={c.id}
                    className={isClientActive(c) ? 'hover:bg-slate-50' : 'bg-slate-50/60 hover:bg-slate-100/60'}
                  >
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        checked={selectedClientIds.has(c.id)}
                        onChange={() => updateSelection(toggleClientId(selectedClientIds, c.id))}
                        aria-label={`Select ${c.client_name || c.contract_code || 'client'}`}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                    </td>
                    <td className="px-3 py-3">
                      <Link
                        to={paths.client(c.id, 'dashboard')}
                        className="font-medium text-indigo-700 hover:underline"
                      >
                        {c.client_name}
                      </Link>
                      {c.designations?.length > 0 && (
                        <p className="mt-0.5 text-xs text-slate-500">
                          {c.designations
                            .slice(0, 3)
                            .map((d) => (d && typeof d === 'object' ? d.name : d))
                            .filter(Boolean)
                            .join(', ')}
                          {c.designations.length > 3 && ` +${c.designations.length - 3} more`}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <ClientStatusBadge active={isClientActive(c)} />
                    </td>
                    <td className="px-3 py-3 text-slate-700">{c.entity || '—'}</td>
                    <td className="px-3 py-3 text-slate-700">{c.state || '—'}</td>
                    <td className="px-3 py-3">
                      {clientTypeOrDefault(c.client_type) === 'NON_COMPLIANCE' ? (
                        <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-500/20">
                          {CLIENT_TYPE_LABELS.NON_COMPLIANCE}
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                          {CLIENT_TYPE_LABELS.COMPLIANCE}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs text-slate-700">
                      {c.contract_code || '—'}
                    </td>
                    <td className="px-3 py-3 text-slate-700">{c.program_manager_name || '—'}</td>
                    <td className="px-3 py-3 text-slate-700">
                      {c.payroll_lead_name || <span className="text-amber-700">Unallocated</span>}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-slate-500">
                      {formatContractPeriod(
                        c.contract_start_date,
                        c.contract_end_date,
                        c.open_ended_contract
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {c.insurance_applicable ? (
                        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                          {c.insurance_name || 'Yes'}
                          {c.insurance_amount != null && c.insurance_amount !== ''
                            ? ` · ₹${Number(c.insurance_amount).toLocaleString('en-IN')}`
                            : ''}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">None</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={exportingId === c.id}
                          onClick={() => exportClient(c)}
                          className={ROW_BTN_NEUTRAL}
                        >
                          {exportingId === c.id ? 'Exporting…' : 'Export'}
                        </button>
                        <Link
                          to={paths.clientEdit(c.id)}
                          title="Edit client"
                          aria-label={`Edit ${c.client_name}`}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 shadow-sm hover:bg-slate-50 hover:text-indigo-700"
                        >
                          <PencilIcon />
                        </Link>
                        {isSuperAdminWorkspace && (
                          <button
                            type="button"
                            onClick={() => openStatusChange(c)}
                            className={isClientActive(c) ? ROW_BTN_DANGER : ROW_BTN_SUCCESS}
                          >
                            {isClientActive(c) ? 'Mark inactive' : 'Mark active'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showImport && (
        <ClientCsvImportModal
          onClose={() => setShowImport(false)}
          onDone={() => {
            setShowImport(false);
            load();
          }}
        />
      )}

      {statusTarget && (
        <ModalOverlay onClose={closeStatusChange}>
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-900">
              {isClientActive(statusTarget) ? 'Mark client as Inactive?' : 'Mark client as Active?'}
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              Are you sure you want to mark{' '}
              <span className="font-medium text-slate-800">
                {statusTarget.client_name || statusTarget.contract_code}
              </span>
              {statusTarget.client_name && statusTarget.contract_code
                ? ` (${statusTarget.contract_code})`
                : ''}{' '}
              as{' '}
              {isClientActive(statusTarget) ? 'Inactive' : 'Active'}? You can change this again later.
            </p>

            {statusError && (
              <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {statusError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-4">
              <button
                type="button"
                onClick={closeStatusChange}
                disabled={statusSaving}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleStatusChange}
                disabled={statusSaving}
                className={
                  isClientActive(statusTarget)
                    ? 'rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50'
                    : 'rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50'
                }
              >
                {statusSaving
                  ? 'Saving…'
                  : isClientActive(statusTarget)
                    ? 'Mark inactive'
                    : 'Mark active'}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}
    </main>
  );
}
