import { useState } from 'react';
import DatePicker from './DatePicker';
import { formatDisplayDate } from '../lib/datePicker';
import { joinLocalDateTime, splitLocalDateTime } from '../lib/activityLogExport';

const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function CalendarIcon({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M6.75 3v2.25M17.25 3v2.25M3.75 8.25h16.5M4.5 6.75h15A1.5 1.5 0 0121 8.25v11.25A1.5 1.5 0 0119.5 21h-15A1.5 1.5 0 013 19.5V8.25A1.5 1.5 0 014.5 6.75z"
      />
    </svg>
  );
}

function ChevronDownIcon({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
    </svg>
  );
}

function TimeSelects({ value, onChange, idPrefix }) {
  const parts = splitLocalDateTime(value.date ? `${value.date}T${to24(value)}` : '');
  const hour12 = value.hour12 || parts.hour12;
  const minute = value.minute || parts.minute;
  const period = value.period || parts.period;

  return (
    <div className="mt-1 grid grid-cols-3 gap-1.5">
      <select
        id={`${idPrefix}-hour`}
        aria-label="Hour"
        value={hour12}
        onChange={(e) => onChange({ ...value, hour12: e.target.value })}
        className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800"
      >
        {HOURS.map((hour) => (
          <option key={hour} value={hour}>
            {hour}
          </option>
        ))}
      </select>
      <select
        id={`${idPrefix}-minute`}
        aria-label="Minute"
        value={minute}
        onChange={(e) => onChange({ ...value, minute: e.target.value })}
        className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800"
      >
        {MINUTES.map((min) => (
          <option key={min} value={min}>
            {min}
          </option>
        ))}
      </select>
      <select
        id={`${idPrefix}-period`}
        aria-label="AM or PM"
        value={period}
        onChange={(e) => onChange({ ...value, period: e.target.value })}
        className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800"
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}

function to24(parts) {
  let hour = Number(parts.hour12);
  if (parts.period === 'PM' && hour !== 12) hour += 12;
  if (parts.period !== 'PM' && hour === 12) hour = 0;
  return `${String(hour).padStart(2, '0')}:${parts.minute || '00'}`;
}

function formatWindowLabel(from, to) {
  if (!from || !to) return 'Download date and time';
  const start = splitLocalDateTime(from);
  const end = splitLocalDateTime(to);
  return `${formatDisplayDate(start.date)}, ${start.hour12}:${start.minute} ${start.period} – ${formatDisplayDate(end.date)}, ${end.hour12}:${end.minute} ${end.period}`;
}

export default function ActivityLogDownloadRange({ from, to, onApply, onClear, onError }) {
  const [open, setOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(() => splitLocalDateTime(from));
  const [draftTo, setDraftTo] = useState(() => splitLocalDateTime(to));
  const hasRange = Boolean(from && to);

  const openPanel = () => {
    setDraftFrom(splitLocalDateTime(from));
    setDraftTo(splitLocalDateTime(to));
    setOpen((v) => !v);
  };

  const apply = () => {
    const nextFrom = joinLocalDateTime(draftFrom);
    const nextTo = joinLocalDateTime(draftTo);
    if (!nextFrom || !nextTo) {
      onError?.('Pick both a From and To date and time.');
      return;
    }
    if (nextFrom > nextTo) {
      onError?.('From date and time must be on or before To date and time.');
      return;
    }
    onApply?.(nextFrom, nextTo);
    setOpen(false);
  };

  const clear = () => {
    setDraftFrom(splitLocalDateTime(''));
    setDraftTo(splitLocalDateTime(''));
    onClear?.();
    setOpen(false);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={openPanel}
        className={`inline-flex max-w-full items-center gap-2 rounded-lg border bg-white px-3.5 py-2.5 text-sm font-medium shadow-sm hover:border-indigo-300 ${
          hasRange ? 'border-indigo-500 text-indigo-700' : 'border-slate-200 text-slate-800'
        }`}
      >
        <CalendarIcon className={`h-4 w-4 shrink-0 ${hasRange ? 'text-indigo-500' : 'text-slate-500'}`} />
        <span className="max-w-[22rem] truncate">{formatWindowLabel(from, to)}</span>
        <ChevronDownIcon className={`h-4 w-4 shrink-0 ${hasRange ? 'text-indigo-500' : 'text-slate-500'}`} />
      </button>
      {open && (
        <div className="absolute left-0 z-20 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Download date and time
          </p>
          <div className="mt-2 space-y-3">
            <div>
              <p className="text-xs text-slate-600">From</p>
              <DatePicker
                value={draftFrom.date}
                onChange={(date) => setDraftFrom((prev) => ({ ...prev, date }))}
                max={draftTo.date || undefined}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800"
              />
              <TimeSelects idPrefix="activity-export-from" value={draftFrom} onChange={setDraftFrom} />
            </div>
            <div>
              <p className="text-xs text-slate-600">To</p>
              <DatePicker
                value={draftTo.date}
                onChange={(date) => setDraftTo((prev) => ({ ...prev, date }))}
                min={draftFrom.date || undefined}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800"
              />
              <TimeSelects idPrefix="activity-export-to" value={draftTo} onChange={setDraftTo} />
            </div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={clear}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={apply}
              className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
