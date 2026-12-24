import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import EmployeeFormResponseModal from '../components/EmployeeFormResponseModal';
import OfferLetterCell from '../components/offerLetter/OfferLetterCell';
import SearchEmployeeFilterBanner from '../components/SearchEmployeeFilterBanner';
import { useSearchEmployeeFilter } from '../hooks/useSearchEmployeeFilter';
import { isViewOnlyForLead } from '../lib/payrollLeadAllocation';
import { kycDownloadErrorMessage, kycZipFilename } from '../lib/kycZip';
import BulkEmployeeUpdateModal from '../components/BulkEmployeeUpdateModal';
import {
  employeeStatusBadgeClass,
  resolveEmployeeStatusLabel,
} from '../lib/employeeStatusBadge';

function IconDownload({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
    </svg>
  );
}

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

function IconEye({ className }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
      />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

function joiningStatusLabel(row) {
  const status = String(row?.joining_status ?? '').trim().toUpperCase();
  if (!status) return '-';
  if (status === 'JOINED') return 'Joined';
  if (status === 'NOT_JOINED') return 'Not Joined';
  if (status === 'JOINED_ABSCONDED') return 'Joined and absconded';
  if (status === 'JOINED_OTHER_DATE') {
    return row?.joining_actual_date
      ? `Joined on other date (${row.joining_actual_date})`
      : 'Joined on other date';
  }
  return status;
}

export default function PayrollClientFinalApprovedEmployeesPage() {
  const { id } = useParams();
  const [employees, setEmployees] = useState([]);
  const refreshEmployees = async () => {
    try {
      setEmployees((await api.listEmployees(id)) || []);
    } catch {
      // Keep the current rows; the next manual refresh will retry.
    }
  };
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [kycDownloadingId, setKycDownloadingId] = useState(null);
  const [kycError, setKycError] = useState('');
  const [bulkUpdateOpen, setBulkUpdateOpen] = useState(false);
  const [responseModalOpen, setResponseModalOpen] = useState(false);
  const [responseModalEmployee, setResponseModalEmployee] = useState(null);
  const [responseModalForm, setResponseModalForm] = useState(null);
  const [responseModalPreviousRejectedFields, setResponseModalPreviousRejectedFields] = useState([]);
  const [responseModalPmApproverName, setResponseModalPmApproverName] = useState(null);
  const [responseModalLoading, setResponseModalLoading] = useState(false);
  const [responseModalError, setResponseModalError] = useState('');
  const [responseDecisionLoading, setResponseDecisionLoading] = useState(false);
  const [toast, setToast] = useState(null);
  const {
    employeeId: searchEmployeeId,
    clear: clearSearchEmployee,
    filterRows: filterSearchEmployee
  } = useSearchEmployeeFilter();

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [employeeRows, clientRows] = await Promise.all([api.listEmployees(id), api.listClients()]);
        if (!active) return;
        setEmployees(employeeRows || []);
        setClients(clientRows || []);
      } catch (err) {
        if (!active) return;
        setError(err.message || 'Could not load approved employees.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id]);

  const client = useMemo(() => clients.find((c) => c.id === id) || null, [clients, id]);
  const allApprovedRows = useMemo(
    () =>
      employees.filter(
        (row) =>
          String(row.form_review_status || '').trim() === 'APPROVED' &&
          String(row.form_payroll_review_status || '').trim() === 'PAYROLL_APPROVED'
      ),
    [employees]
  );
  const approvedRows = useMemo(
    () => filterSearchEmployee(allApprovedRows),
    [allApprovedRows, filterSearchEmployee]
  );

  const closeResponseModal = (opts = {}) => {
    if (responseDecisionLoading && !opts.force) return;
    setResponseModalOpen(false);
    setResponseModalEmployee(null);
    setResponseModalForm(null);
    setResponseModalPreviousRejectedFields([]);
    setResponseModalError('');
    setResponseModalLoading(false);
    setResponseDecisionLoading(false);
  };

  const downloadEmployeeKyc = async (row) => {
    setKycDownloadingId(row.id);
    setKycError('');
    try {
      const blob = await api.downloadClientKycZip(id, row.id);
      downloadBlob(blob, kycZipFilename([row.name, row.emp_code].filter(Boolean).join('_')));
    } catch (err) {
      setKycError(kycDownloadErrorMessage(err));
    } finally {
      setKycDownloadingId(null);
    }
  };

  const openResponseModal = async (row) => {
    setResponseModalOpen(true);
    setResponseModalEmployee(row);
    setResponseModalForm(null);
    setResponseModalPreviousRejectedFields([]);
    setResponseModalPmApproverName(null);
    setResponseModalError('');
    setResponseModalLoading(true);
    try {
      const data = await api.getEmployeeJobAppForm({
        clientId: id,
        employeeId: row.id,
        payrollReview: true
      });
      setResponseModalForm(data.form);
      setResponseModalPreviousRejectedFields(
        Array.isArray(data.previous_correction_rejected_fields) ? data.previous_correction_rejected_fields : []
      );
      const pmName = data.pm_approver?.name != null ? String(data.pm_approver.name).trim() : '';
      setResponseModalPmApproverName(pmName || null);
    } catch (err) {
      setResponseModalError(err.message || 'Could not load application.');
    } finally {
      setResponseModalLoading(false);
    }
  };

  const handleSaveAadhaarNumber = async (aadhaarNumber) => {
    const data = await api.setEmployeeAadhaarNumber({
      clientId: id,
      employeeId: responseModalEmployee.id,
      aadhaarNumber
    });
    setResponseModalForm((prev) => (prev ? { ...prev, aadhaar_number: data.aadhaar_number } : prev));
  };

  const handlePayrollDecision = async (decisionPayload) => {
    if (!responseModalEmployee) return;
    setResponseModalError('');
    setResponseDecisionLoading(true);
    try {
      const data = await api.reviewEmployeePayrollJobAppForm({
        clientId: id,
        employeeId: responseModalEmployee.id,
        payload: decisionPayload
      });
      setResponseModalForm(data.form ?? null);
      const d = String(decisionPayload?.decision_status ?? '').toUpperCase();
      const msg =
        d === 'APPROVED'
          ? 'Application approved by Payroll Lead.'
          : 'Application rejected for correction — returned to Program Manager.';
      setToast(msg);
      setTimeout(() => setToast(null), 3500);
      const [employeeRows, clientRows] = await Promise.all([api.listEmployees(id), api.listClients()]);
      setEmployees(employeeRows || []);
      setClients(clientRows || []);
      closeResponseModal({ force: true });
    } catch (err) {
      setResponseModalError(err.message || 'Could not submit Payroll Lead decision.');
    } finally {
      setResponseDecisionLoading(false);
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-4 pb-8 pt-4 sm:px-6">
      {toast && (
        <div className="fixed bottom-6 left-1/2 z-[110] max-w-md -translate-x-1/2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 shadow-lg">
          {toast}
        </div>
      )}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Approved Employees</h1>
          <p className="mt-1 text-sm text-slate-500">
            {client?.client_name || 'Client'}: employees finally approved by Payroll Lead. Open any record anytime
            to re-verify, mark fields incorrect, or reject for correction.
          </p>
        </div>
        <button type="button" onClick={() => setBulkUpdateOpen(true)} className="rounded-md border border-indigo-300 bg-white px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50">
          Bulk update Employee ID / LWD
        </button>
      </div>
      {bulkUpdateOpen && (
        <BulkEmployeeUpdateModal
          clientId={id}
          clientName={client?.client_name}
          onClose={() => setBulkUpdateOpen(false)}
          onDone={() => refreshEmployees()}
        />
      )}

      {searchEmployeeId && !loading && !error && (
        <SearchEmployeeFilterBanner
          employeeName={approvedRows[0]?.name}
          found={approvedRows.length > 0}
          onClear={clearSearchEmployee}
        />
      )}

      {loading && (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
          Loading employees...
        </div>
      )}
      {error && !loading && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div>
      )}

      {!loading && !error && approvedRows.length === 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No finally approved employees for this client yet.
        </div>
      )}

      {kycError && (
        <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{kycError}</div>
      )}

      {!loading && !error && approvedRows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Employee</th>
                <th className="px-4 py-2 text-left font-medium">Mobile</th>
                <th className="px-4 py-2 text-left font-medium">Email</th>
                <th className="px-4 py-2 text-left font-medium">Designation</th>
                <th className="px-4 py-2 text-left font-medium">PL Status</th>
                <th className="px-4 py-2 text-left font-medium">Joining Status</th>
                <th className="px-4 py-2 text-left font-medium">Offer Letter</th>
                <th className="w-14 px-3 py-2 text-center font-medium">KYC</th>
                <th className="w-14 px-3 py-2 text-center font-medium">View</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {approvedRows.map((row) => {
                const statusLabel = resolveEmployeeStatusLabel(row);
                return (
                <tr key={row.id}>
                  <td className="px-4 py-3 text-slate-900">
                    <div>{row.name}</div>
                    {row.salary_change_request_pending ? (
                      <span className="mt-1 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                        Salary change pending
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{row.mobile}</td>
                  <td className="px-4 py-3 text-slate-700">{row.email || '-'}</td>
                  <td className="px-4 py-3 text-slate-700">{row.designation || '-'}</td>
                  <td className="px-4 py-3">
                    <span className={employeeStatusBadgeClass(statusLabel)}>
                      {statusLabel}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{joiningStatusLabel(row)}</td>
                  <td className="px-4 py-3">
                    <OfferLetterCell row={row} clientId={id} onChanged={refreshEmployees} />
                  </td>
                  <td className="px-2 py-3 text-center">
                    <button
                      type="button"
                      onClick={() => downloadEmployeeKyc(row)}
                      disabled={kycDownloadingId === row.id}
                      className="inline-flex rounded-lg p-2 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-60"
                      title="Download KYC documents"
                      aria-label={`Download KYC documents for ${row.name}`}
                    >
                      <IconDownload className={`h-5 w-5 ${kycDownloadingId === row.id ? 'animate-pulse' : ''}`} />
                    </button>
                  </td>
                  <td className="px-2 py-3 text-center">
                    <button
                      type="button"
                      onClick={() => openResponseModal(row)}
                      className="inline-flex rounded-lg p-2 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
                      title="Review application"
                      aria-label={`Review application for ${row.name}`}
                    >
                      <IconEye className="h-5 w-5" />
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <EmployeeFormResponseModal
        open={responseModalOpen}
        onClose={closeResponseModal}
        employeeName={responseModalEmployee?.name ?? ''}
        loading={responseModalLoading}
        error={responseModalError}
        form={responseModalForm}
        previousCorrectionRejectedFields={responseModalPreviousRejectedFields}
        onDecision={isViewOnlyForLead(client) ? undefined : handlePayrollDecision}
        deciding={responseDecisionLoading}
        onSaveAadhaarNumber={handleSaveAadhaarNumber}
        reviewMode="payroll"
        pmApproverName={responseModalPmApproverName}
      />
    </main>
  );
}
