import { supabaseAdmin } from '../supabase.js';
import { fetchAllRowsByIds } from './supabasePaginate.js';

function uniqueIds(values) {
  const ids = [];
  const seen = new Set();
  for (const value of values) {
    const id = String(value ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function collectActivityEmployeeIds(row) {
  const metaIds = Array.isArray(row?.metadata?.employee_ids) ? row.metadata.employee_ids : [];
  const extra = [];
  if (row?.metadata?.employee_id) extra.push(row.metadata.employee_id);
  if (String(row?.entity_type ?? '') === 'employee' && row?.entity_id) extra.push(row.entity_id);
  return uniqueIds([...metaIds, ...extra]);
}

export function attachActivityEmployees(rows, employeeRecords) {
  const byId = new Map(
    (employeeRecords ?? []).map((emp) => [
      String(emp.id),
      {
        id: String(emp.id),
        name: String(emp.name ?? '').trim(),
        emp_code: String(emp.emp_code ?? '').trim()
      }
    ])
  );

  return (rows ?? []).map((row) => {
    const ids = collectActivityEmployeeIds(row);
    return {
      ...row,
      employees: ids.map((id) => byId.get(id) || { id, name: '', emp_code: '' })
    };
  });
}

export async function fetchEmployeesForActivity(ids) {
  return fetchAllRowsByIds(
    (idChunk) => supabaseAdmin.from('employees').select('id, name, emp_code').in('id', idChunk),
    ids
  );
}

export function buildFormSubmissionActivity({ employee, correctionResubmit = false } = {}) {
  const name = String(employee?.name ?? '').trim() || 'Employee';
  const empCode = String(employee?.emp_code ?? '').trim();
  const employeeId = String(employee?.id ?? '').trim();
  return {
    actorUserId: null,
    actorRole: 'EMPLOYEE',
    actorName: name,
    action: 'FORM_SUBMITTED',
    entityType: 'employee',
    entityId: employeeId,
    clientId: employee?.client_id || null,
    summary: correctionResubmit
      ? `${name} resubmitted the onboarding form`
      : `${name} submitted the onboarding form`,
    metadata: {
      employee_ids: employeeId ? [employeeId] : [],
      employee_name: name,
      emp_code: empCode,
      correction_resubmit: Boolean(correctionResubmit)
    }
  };
}
