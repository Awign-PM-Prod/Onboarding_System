import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { isClientActive } from '../lib/clientStatus';
import { allocationDiff } from '../lib/payrollLeadAllocation';
import {
  canSavePmAllocation,
  clientIdsForPm,
  clientsLeftWithoutPm,
  filterPmAllocationClients
} from '../lib/programManagerAllocation';
import ModalOverlay from './ModalOverlay';

const VIEWS = [
  { value: 'ALL', label: 'All clients' },
  { value: 'SELECTED', label: 'Selected' },
  { value: 'UNALLOCATED', label: 'Unallocated' }
];

/** Super Admin picks which clients a Program Manager can work on. */
export default function AllocatePmClientsModal({ pm, clients, onClose, onSaved }) {
  const initialIds = useMemo(() => clientIdsForPm(clients, pm.id), [clients, pm.id]);
  const [selected, setSelected] = useState(() => new Set(initialIds));
  const [query, setQuery] = useState('');
  const [view, setView] = useState('ALL');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const pmName = pm.name || pm.email;
  const visible = useMemo(
    () => filterPmAllocationClients(clients, { query, view, selected }),
    [clients, query, view, selected]
  );
  const diff = useMemo(() => allocationDiff(initialIds, selected), [initialIds, selected]);
  const orphaned = useMemo(
    () => clientsLeftWithoutPm(clients, pm.id, selected),
    [clients, pm.id, selected]
  );
  const hasChanges = diff.add.length > 0 || diff.remove.length > 0;
  const canSave = hasChanges && canSavePmAllocation(orphaned);

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const close = () => {
    if (!saving) onClose();
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      const result = await api.updateProgramManagerClients(pm.id, diff);
      onSaved(result);
    } catch (err) {
      setError(err.message || 'Could not save the allocation.');
      setSaving(false);
    }
  };

  return (
    <ModalOverlay onClose={close}>
      <div className="flex max-h-[85vh] w-[calc(100vw-2rem)] max-w-2xl flex-col rounded-xl bg-white shadow-xl">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-lg font-semibold text-slate-900">Allocate clients to {pmName}</h2>
          <p className="mt-1 text-sm text-slate-500">
            This Program Manager will be able to work on the ticked clients. A client can have more than one.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              type="search"
              aria-label="Search clients"
              placeholder="Search client, code or Program Manager…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            <select
              aria-label="Show"
              value={view}
              onChange={(e) => setView(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {VIEWS.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <ul className="min-h-40 flex-1 divide-y divide-slate-100 overflow-y-auto px-2 py-1">
          {visible.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-slate-500">No clients match.</li>
          )}
          {visible.map((c) => {
            const others = (c.program_managers ?? []).filter((p) => p.id !== pm.id);
            return (
              <li key={c.id}>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={selected.has(c.id)}
                    onChange={() => toggle(c.id)}
                    disabled={saving}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300"
                  />
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="font-medium text-slate-900">{c.client_name}</span>
                    {!isClientActive(c) && <span className="ml-2 text-xs text-slate-500">Inactive</span>}
                    <span className="block text-xs text-slate-500">
                      {c.contract_code || '—'}
                      {others.length > 0 &&
                        ` · Also with ${others
                          .map((p) => `${p.name || p.email}${p.active ? '' : ' (access revoked)'}`)
                          .join(', ')}`}
                    </span>
                  </span>
                  {(c.program_managers ?? []).length === 0 && (
                    <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                      Unallocated
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>

        <div className="border-t border-slate-200 px-5 py-4">
          {orphaned.length > 0 && (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {orphaned.length === 1
                ? `${orphaned[0].client_name} must keep at least one Program Manager.`
                : `${orphaned.length} clients must keep at least one Program Manager.`}{' '}
              Assign another Program Manager first.
            </p>
          )}
          {error && (
            <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-500">
              {selected.size} selected
              {hasChanges && ` · ${diff.add.length} to add, ${diff.remove.length} to remove`}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={close}
                disabled={saving}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving || !canSave}
                className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save allocation'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalOverlay>
  );
}
