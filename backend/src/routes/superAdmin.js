import { Router } from 'express';
import multer from 'multer';
import {
  OFFER_LETTER_PLACEHOLDERS,
  SAMPLE_OFFER_LETTER_VALUES
} from '../utils/offerLetterRules.js';
import {
  fillTemplate,
  scanTemplatePlaceholders,
  validateTemplatePlaceholders
} from '../utils/offerLetterTemplate.js';
import { docxToPdf } from '../utils/offerLetterPdf.js';
import { DOCX_MIME, OFFER_LETTER_BUCKET, templateObjectPath } from '../utils/offerLetterStorage.js';
import { supabaseAdmin } from '../supabase.js';
import { requireRole } from '../middleware/requireRole.js';
import { INDIAN_STATES, normalizeIndianState } from '../utils/indianStates.js';
import { logOrgActivityFromReq } from '../utils/orgActivityLog.js';
import {
  SKILL_LEVELS,
  WAGE_ZONES,
  normalizeRegionName,
  normalizeSkillLevel,
  normalizeWageZone
} from '../utils/wageConfig.js';
import { runRemainingTaskDigest } from '../jobs/remainingTaskDigest.js';
import { invokeResendEmail } from '../utils/sendEmail.js';
import {
  buildLoginLink,
  buildPasswordResetEmail,
  filterUsersWithCompletedSetup
} from '../utils/staffInvite.js';
import { createStaffInviteUser, resendStaffInvite } from '../utils/createStaffInviteUser.js';
import { fetchAllRows, fetchAllRowsByIds, fetchDashboardEmployees } from '../utils/supabasePaginate.js';
import {
  EMPLOYEE_DUMP_FORM_COLUMNS,
  buildEmployeeDumpCsv,
  buildEmployeeDumpRow,
  isPlApproved,
  isUuid,
  matchesStatusFilter,
  parseEmployeeDumpBody,
  parseEmployeeDumpQuery
} from '../utils/employeeDump.js';
import { buildMasterReportCsv, buildMasterReportRow, parseMasterReportClientFilter } from '../utils/masterReport.js';
import {
  buildActivityLogCsv,
  buildActivityLogExportRow,
  parseActivityExportWindow
} from '../utils/activityLogExport.js';
import {
  KYC_DOCUMENT_FIELDS,
  createDrainWaiter,
  kycZipContentDisposition,
  withTimeout,
  kycFilesForEmployee,
  kycFolderName,
  storageObjectFromUrl,
  writeKycZip
} from '../utils/kycZip.js';
import { isNonComplianceClient } from '../utils/clientType.js';
import {
  allocateClientsToProgramManager,
  attachProgramManagersToClient,
  fetchProgramManagersByClientIds,
  listClientIdsForProgramManager,
  removeClientsFromProgramManager
} from '../utils/clientProgramManagers.js';
import {
  clientIdsLosingLastPm,
  describePmAllocationChange
} from '../utils/programManagerAllocationCore.js';
import {
  attachActivityEmployees,
  collectActivityEmployeeIds,
  fetchEmployeesForActivity
} from '../utils/activityLogEmployees.js';
import {
  applyWhatsappTrackerFilters,
  parseWhatsappTrackerFilters,
  summarizeWhatsappTrackerStats
} from '../utils/whatsappSendEvents.js';
import {
  allocateClientsToPayrollLead,
  fetchPayrollLeadsByClientIds,
  listClientIdsForPayrollLead,
  removeClientsFromPayrollLead
} from '../utils/clientPayrollLeads.js';
import {
  NOT_ALLOCATED_ERROR,
  describeAllocationChange,
  payrollLeadNames,
  planAllocationChange
} from '../utils/payrollLeadAllocationCore.js';
import { leadClientScope } from '../utils/roleAccess.js';
import {
  getRequestRouting,
  listDojExtendRequests,
  listJoiningStatusChangeRequests,
  reviewDojExtendRequest,
  reviewJoiningStatusChangeRequest
} from '../utils/changeRequestReview.js';
import {
  listHolidayCalendars,
  replaceHolidayCalendars,
  listHolidayCalendarDefs,
  createHolidayCalendarDef,
  findClientIdsForCalendarRecalc
} from '../utils/holidayCalendar.js';
import { buildHolidayCalendarTemplateCsv } from '../utils/holidayCalendarCsv.js';
import {
  listLeaveConfigRules,
  replaceLeaveConfigRules,
  listLeaveConfigDefs,
  createLeaveConfigDef,
  findClientIdsForLeaveConfigRecalc
} from '../utils/leaveConfig.js';
import { buildLeaveConfigTemplateCsv } from '../utils/leaveConfigCsv.js';
import { recalculateAllAttendanceSheetsForClient } from '../utils/attendanceRecalc.js';

const router = Router();

router.use(requireRole('SUPER_ADMIN'));

const ESIC_MONTHLY_LIMIT = 43900;

function effectiveMonthlyCTC(ctcType, ctcValue) {
  if (ctcValue == null) return null;
  const v = Number(ctcValue);
  if (!isFinite(v)) return null;
  if (String(ctcType).toUpperCase() === 'ANNUAL') return v / 12;
  return v;
}

function emptyPipelineCounts() {
  return {
    onboarding_activations: 0,
    employees_submitted: 0,
    submission_pending: 0,
    pm_approved: 0,
    pm_rejected: 0,
    pm_correction_requested: 0,
    payroll_approved: 0,
    payroll_rejected: 0
  };
}

function emptyComplianceCounts() {
  return {
    form_submitted: 0,
    with_uan: 0,
    without_uan: 0,
    with_esic_under_limit: 0,
    without_esic_under_limit: 0,
    outside_esic_limit: 0
  };
}

function applyPipelineCounts(target, employeeRow, formRow) {
  if (employeeRow?.onboarding_initiated) target.onboarding_activations += 1;

  const submissionStatus = String(formRow?.submission_status ?? '').trim();
  const reviewStatus = String(formRow?.review_status ?? '').trim();
  const payrollReviewStatus = String(formRow?.payroll_review_status ?? '').trim();

  if (submissionStatus === 'Submitted') target.employees_submitted += 1;
  else if (employeeRow?.onboarding_initiated) target.submission_pending += 1;

  if (reviewStatus === 'APPROVED') target.pm_approved += 1;
  if (reviewStatus === 'REJECTED') target.pm_rejected += 1;
  if (reviewStatus === 'CORRECTION_REQUESTED') target.pm_correction_requested += 1;

  if (payrollReviewStatus === 'PAYROLL_APPROVED') target.payroll_approved += 1;
  if (payrollReviewStatus === 'PAYROLL_REJECTED') target.payroll_rejected += 1;
}

// GET /api/super-admin/dashboard-stats
// Optional query: from, to (YYYY-MM-DD) — scopes to employees created in that inclusive range.
// Optional query: client_id — restrict stats to a single client.
router.get('/dashboard-stats', async (req, res, next) => {
  try {
    const fromRaw = String(req.query.from ?? '').trim();
    const toRaw = String(req.query.to ?? '').trim();
    const filterClientId = String(req.query.client_id ?? '').trim() || null;
    const isoDay = /^\d{4}-\d{2}-\d{2}$/;
    if (fromRaw && !isoDay.test(fromRaw)) {
      return res.status(400).json({ error: 'from must be YYYY-MM-DD.' });
    }
    if (toRaw && !isoDay.test(toRaw)) {
      return res.status(400).json({ error: 'to must be YYYY-MM-DD.' });
    }
    if (fromRaw && toRaw && fromRaw > toRaw) {
      return res.status(400).json({ error: 'from must be on or before to.' });
    }
    const dateFiltered = Boolean(fromRaw || toRaw);

    let clientsQuery = supabaseAdmin
      .from('clients')
      .select('id, client_name, contract_code, client_type')
      .order('client_name', { ascending: true });
    if (filterClientId) {
      clientsQuery = clientsQuery.eq('id', filterClientId);
    }
    const { data: clients, error: cErr } = await clientsQuery;
    if (cErr) throw cErr;

    const clientRows = clients ?? [];
    const totals = emptyPipelineCounts();
    const compliance = emptyComplianceCounts();
    let totalEmployees = 0;
    let totalOnboarded = 0;
    let totalDropout = 0;

    if (clientRows.length === 0) {
      return res.json({
        totals: {
          ...totals,
          clients: 0,
          employees: 0,
          total_onboarded: 0,
          total_dropout: 0,
          active_employees: 0
        },
        compliance,
        clients: []
      });
    }

    const clientIds = clientRows.map((c) => c.id);
    const clientIdSet = new Set(clientIds);
    const nonComplianceClientIds = new Set(
      clientRows.filter((c) => isNonComplianceClient(c)).map((c) => c.id)
    );

    // When a date range is set, filter by created_at first (cohort of employees added
    // in that period). Avoid chaining a huge .in(client_id) with date bounds.
    const employeeRows = (
      await fetchDashboardEmployees({
        select:
          'id, client_id, onboarding_initiated, joining_status, ctc_type, ctc_value, payroll_pf_uan_number, payroll_esic_number, created_at',
        clientIds,
        dateFiltered,
        fromRaw,
        toRaw,
        filterClientId
      })
    ).filter((e) => clientIdSet.has(e.client_id));

    totalEmployees = employeeRows.length;
    const employeeIds = employeeRows.map((e) => e.id);
    const formMap = new Map();
    if (employeeIds.length > 0) {
      const forms = await fetchAllRowsByIds(
        (idChunk) =>
          supabaseAdmin
            .from('job_app_form')
            .select('employee_id, submission_status, review_status, payroll_review_status')
            .in('employee_id', idChunk),
        employeeIds
      );
      for (const form of forms) {
        formMap.set(form.employee_id, form);
      }
    }

    const clientsWithEmployees = new Set();
    const byClient = new Map(
      clientRows.map((c) => [
        c.id,
        {
          ...emptyPipelineCounts(),
          client_id: c.id,
          client_name: c.client_name,
          contract_code: c.contract_code,
          employee_count: 0,
          total_onboarded: 0,
          total_dropout: 0,
          active_employees: 0
        }
      ])
    );

    for (const employee of employeeRows) {
      const current = byClient.get(employee.client_id);
      if (!current) continue;
      clientsWithEmployees.add(employee.client_id);
      current.employee_count += 1;
      const form = formMap.get(employee.id);
      applyPipelineCounts(current, employee, form);
      applyPipelineCounts(totals, employee, form);

      if (form?.submission_status === 'Submitted') compliance.form_submitted += 1;

      const monthlyCTC = effectiveMonthlyCTC(employee.ctc_type, employee.ctc_value);
      if (monthlyCTC !== null && !nonComplianceClientIds.has(employee.client_id)) {
        const hasUan =
          typeof employee.payroll_pf_uan_number === 'string' &&
          employee.payroll_pf_uan_number.trim() !== '';
        if (hasUan) compliance.with_uan += 1;
        else compliance.without_uan += 1;

        const hasEsic =
          typeof employee.payroll_esic_number === 'string' &&
          employee.payroll_esic_number.trim() !== '';
        if (monthlyCTC <= ESIC_MONTHLY_LIMIT) {
          if (hasEsic) compliance.with_esic_under_limit += 1;
          else compliance.without_esic_under_limit += 1;
        } else {
          compliance.outside_esic_limit += 1;
        }
      }

      if (form?.payroll_review_status === 'PAYROLL_APPROVED') {
        totalOnboarded += 1;
        current.total_onboarded += 1;
        const js = employee.joining_status;
        if (js === 'NOT_JOINED' || js === 'JOINED_ABSCONDED') {
          totalDropout += 1;
          current.total_dropout += 1;
        }
      }
      current.active_employees = current.total_onboarded - current.total_dropout;
    }

    const resultClients = dateFiltered
      ? clientRows.filter((c) => clientsWithEmployees.has(c.id)).map((c) => byClient.get(c.id))
      : clientRows.map((c) => byClient.get(c.id));

    return res.json({
      totals: {
        ...totals,
        clients: dateFiltered ? clientsWithEmployees.size : clientRows.length,
        employees: totalEmployees,
        total_onboarded: totalOnboarded,
        total_dropout: totalDropout,
        active_employees: totalOnboarded - totalDropout
      },
      compliance,
      clients: resultClients
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/clients
router.get('/clients', async (req, res, next) => {
  try {
    const { data: clients, error } = await supabaseAdmin
      .from('clients')
      .select(
        'id, client_name, contract_code, state, entity, created_at, program_manager:program_manager_id(id, name, email)'
      )
      .order('created_at', { ascending: false });
    if (error) throw error;

    const clientRows = clients ?? [];
    if (clientRows.length === 0) return res.json([]);

    const ids = clientRows.map((c) => c.id);
    const { data: employees, error: eErr } = await supabaseAdmin
      .from('employees')
      .select('client_id')
      .in('client_id', ids);
    if (eErr) throw eErr;

    const countByClient = new Map();
    for (const e of employees ?? []) {
      countByClient.set(e.client_id, (countByClient.get(e.client_id) ?? 0) + 1);
    }

    const [managersByClient, leadsByClient] = await Promise.all([
      fetchProgramManagersByClientIds(ids),
      fetchPayrollLeadsByClientIds(ids)
    ]);

    res.json(
      clientRows.map((c) => {
        const withPms = attachProgramManagersToClient(c, managersByClient.get(c.id) ?? []);
        const leads = leadsByClient.get(c.id);
        return {
          id: c.id,
          client_name: c.client_name,
          contract_code: c.contract_code,
          state: c.state,
          entity: c.entity,
          created_at: c.created_at,
          program_manager_name: withPms.program_manager_name,
          program_manager_email: withPms.program_managers?.map((pm) => pm.email).filter(Boolean).join('; ')
            || c.program_manager?.email
            || null,
          program_managers: withPms.program_managers,
          program_manager_ids: withPms.program_manager_ids,
          payroll_lead_name: payrollLeadNames(leads),
          payroll_lead_email: leads.map((l) => l.email).filter(Boolean).join('; ') || null,
          employee_count: countByClient.get(c.id) ?? 0
        };
      })
    );
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/clients/:id/employees
router.get('/clients/:id/employees', async (req, res, next) => {
  try {
    const clientId = req.params.id;
    const { data: client, error: cErr } = await supabaseAdmin
      .from('clients')
      .select(
        'id, client_name, contract_code, state, entity, program_manager:program_manager_id(id, name, email)'
      )
      .eq('id', clientId)
      .maybeSingle();
    if (cErr) throw cErr;
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const [managersByClient, leadsByClient] = await Promise.all([
      fetchProgramManagersByClientIds([clientId]),
      fetchPayrollLeadsByClientIds([clientId])
    ]);
    const withPms = attachProgramManagersToClient(client, managersByClient.get(clientId) ?? []);

    const { data: employees, error: eErr } = await supabaseAdmin
      .from('employees')
      .select(
        'id, emp_code, name, mobile, email, onboarding_status, onboarding_initiated, pay_type, ctc_type, ctc_value, state, designation, date_of_joining, joining_status, created_at'
      )
      .eq('client_id', clientId)
      .order('created_at', { ascending: false });
    if (eErr) throw eErr;

    const employeeRows = employees ?? [];
    const employeeIds = employeeRows.map((e) => e.id);
    const formMap = new Map();
    if (employeeIds.length > 0) {
      const { data: forms, error: fErr } = await supabaseAdmin
        .from('job_app_form')
        .select('employee_id, submission_status, review_status, payroll_review_status')
        .in('employee_id', employeeIds);
      if (fErr) throw fErr;
      for (const form of forms ?? []) {
        formMap.set(form.employee_id, form);
      }
    }

    res.json({
      client: {
        id: withPms.id,
        client_name: withPms.client_name,
        contract_code: withPms.contract_code,
        state: withPms.state,
        entity: withPms.entity,
        program_manager_name: withPms.program_manager_name,
        program_managers: withPms.program_managers,
        program_manager_ids: withPms.program_manager_ids,
        payroll_lead_name: payrollLeadNames(leadsByClient.get(clientId))
      },
      employees: employeeRows.map((e) => {
        const form = formMap.get(e.id);
        return {
          ...e,
          form_submission_status: form?.submission_status ?? null,
          form_review_status: form?.review_status ?? null,
          form_payroll_review_status: form?.payroll_review_status ?? null
        };
      })
    });
  } catch (err) {
    next(err);
  }
});

/** Clients a Super Admin (all) or Payroll Lead (allocated) may download from; sends 403 and returns undefined otherwise. */
async function reportClientScope(req, res, clientIds) {
  const scope = await leadClientScope({ id: req.user.id, role: req.user.role });
  if (scope && scope.length === 0) {
    res.status(403).json({ error: 'No clients are allocated to you yet. Ask a Super Admin to allocate clients.' });
    return undefined;
  }
  const requested = Array.isArray(clientIds) ? clientIds : clientIds ? [clientIds] : [];
  if (scope && requested.some((clientId) => clientId && !scope.includes(clientId))) {
    res.status(403).json({ error: NOT_ALLOCATED_ERROR });
    return undefined;
  }
  return scope;
}

// GET /api/super-admin/master-report?client_id=&client_ids=  (also /api/reports/master-report for Payroll Leads)
// Every employee regardless of PM / PL approval: the original columns plus the 33 Employee Dump columns.
// A Payroll Lead gets only their allocated clients.
export async function masterReportHandler(req, res, next) {
  try {
    const parsed = parseMasterReportClientFilter(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const filterClientIds = parsed.clientIds;
    const filterClientId = filterClientIds?.length === 1 ? filterClientIds[0] : null;
    const scope = await reportClientScope(req, res, filterClientIds);
    if (scope === undefined) return;

    const clients = await fetchAllRows(() => {
      let q = supabaseAdmin
        .from('clients')
        .select(
          'id, client_name, contract_code, state, contract_end_date, program_manager:program_manager_id(name)'
        )
        .order('id', { ascending: true });
      if (filterClientIds) q = q.in('id', filterClientIds);
      else if (scope) q = q.in('id', scope);
      return q;
    });
    const leadsByClient = await fetchPayrollLeadsByClientIds(clients.map((c) => c.id));
    const clientMap = new Map(
      clients.map((c) => [c.id, { ...c, payroll_lead_name: payrollLeadNames(leadsByClient.get(c.id)) }])
    );

    const employees = await fetchAllRows(() => {
      const q = supabaseAdmin
        .from('employees')
        .select(`${EMPLOYEE_DUMP_EMPLOYEE_COLUMNS}, emp_code, pay_type, ctc_type, ctc_value`)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });
      if (filterClientIds) return q.in('client_id', filterClientIds);
      return scope ? q.in('client_id', scope) : q.not('client_id', 'is', null);
    });
    const employeeIds = employees.map((e) => e.id);

    const [forms, assignments] = await Promise.all([
      fetchAllRowsByIds(
        (ids) =>
          supabaseAdmin
            .from('job_app_form')
            .select(['submission_status', ...EMPLOYEE_DUMP_FORM_COLUMNS].join(', '))
            .in('employee_id', ids)
            .order('employee_id', { ascending: true }),
        employeeIds
      ),
      fetchAllRowsByIds(
        (ids) =>
          supabaseAdmin
            .from('employee_project_assignments')
            .select('id, employee_id, client_id, assigned_at, left_at, emp_code')
            .in('employee_id', ids)
            .order('id', { ascending: true }),
        employeeIds
      )
    ]);
    const formMap = new Map(forms.map((f) => [f.employee_id, f]));
    const assignmentMap = new Map(assignments.map((a) => [`${a.employee_id}:${a.client_id}`, a]));

    const rows = employees.map((e) =>
      buildMasterReportRow({
        employee: e,
        client: clientMap.get(e.client_id),
        form: formMap.get(e.id),
        assignment: assignmentMap.get(`${e.id}:${e.client_id}`)
      })
    );

    await logOrgActivityFromReq(req, {
      action: 'MASTER_REPORT_DOWNLOADED',
      entityType: 'employees',
      clientId: filterClientId,
      summary: `Downloaded master report (${rows.length} rows)`,
      metadata: { row_count: rows.length, client_ids: filterClientIds }
    });

    const filename = filterClientId
      ? `master-report-${filterClientId.slice(0, 8)}.csv`
      : filterClientIds
        ? 'master-report-selected-clients.csv'
        : 'master-report-all-clients.csv';

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buildMasterReportCsv(rows));
  } catch (err) {
    next(err);
  }
}

router.get('/master-report', masterReportHandler);

const EMPLOYEE_DUMP_EMPLOYEE_COLUMNS =
  'id, client_id, name, mobile, email, state, region, designation, date_of_joining, joining_status, joining_actual_date, onboarding_status, payroll_pf_uan_number';

/**
 * PL-approved employees of the chosen clients ([] = every client) matching the status filter,
 * optionally narrowed to employeeIds. Returns { clientMap, selected, formMap }.
 */
async function loadEmployeeDumpSelection({ clientIds, employeeIds, status, formColumns }) {
  const clients = await fetchAllRows(() => {
    let q = supabaseAdmin
      .from('clients')
      .select('id, contract_code, client_name, state, contract_end_date')
      .order('id', { ascending: true });
    if (clientIds.length) q = q.in('id', clientIds);
    return q;
  });
  const clientMap = new Map(clients.map((c) => [c.id, c]));

  let employees = await fetchAllRowsByIds(
    (ids) =>
      supabaseAdmin
        .from('employees')
        .select(`${EMPLOYEE_DUMP_EMPLOYEE_COLUMNS}, emp_code`)
        .in('client_id', ids)
        .neq('onboarding_status', 'AVAILABLE')
        .order('id', { ascending: true }),
    [...clientMap.keys()]
  );
  if (employeeIds) {
    const wanted = new Set(employeeIds);
    employees = employees.filter((e) => wanted.has(e.id));
  }

  // Approval filter runs in SQL so large dumps only pull approved forms.
  const forms = await fetchAllRowsByIds(
    (ids) =>
      supabaseAdmin
        .from('job_app_form')
        .select(formColumns)
        .in('employee_id', ids)
        .eq('review_status', 'APPROVED')
        .eq('payroll_review_status', 'PAYROLL_APPROVED')
        .order('employee_id', { ascending: true }),
    employees.map((e) => e.id)
  );
  const formMap = new Map(forms.map((f) => [f.employee_id, f]));
  const selected = employees.filter((e) => isPlApproved(formMap.get(e.id)) && matchesStatusFilter(e, status));
  return { clientMap, selected, formMap };
}

// GET /api/super-admin/employee-dump/employees?client_ids=a,b&status=
// The employees a dump with these filters would contain, for the "pick employees" list.
router.get('/employee-dump/employees', async (req, res, next) => {
  try {
    const parsed = parseEmployeeDumpBody({
      client_ids: String(req.query.client_ids ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      status: req.query.status ?? ''
    });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { clientMap, selected } = await loadEmployeeDumpSelection({
      ...parsed,
      formColumns: 'employee_id, review_status, payroll_review_status'
    });
    const rows = selected
      .map((e) => ({
        id: e.id,
        name: e.name ?? '',
        mobile: e.mobile ?? '',
        emp_code: e.emp_code ?? '',
        client_id: e.client_id,
        client_name: clientMap.get(e.client_id)?.client_name ?? ''
      }))
      .sort((a, b) => a.client_name.localeCompare(b.client_name) || a.name.localeCompare(b.name));
    return res.json({ employees: rows });
  } catch (err) {
    next(err);
  }
});

// GET  /api/super-admin/employee-dump?client_id=&status=&format=count|csv
// POST /api/super-admin/employee-dump { client_ids, employee_ids?, status, format }
// PL-approved employees only (PM APPROVED + PAYROLL_APPROVED): the Employee Dump template columns + Employee ID.
router.get('/employee-dump', async (req, res, next) => {
  const parsed = parseEmployeeDumpQuery(req.query);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  return sendEmployeeDump(req, res, next, {
    clientIds: parsed.clientId ? [parsed.clientId] : [],
    employeeIds: null,
    status: parsed.status,
    wantCount: parsed.wantCount
  });
});

router.post('/employee-dump', async (req, res, next) => {
  const parsed = parseEmployeeDumpBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  return sendEmployeeDump(req, res, next, parsed);
});

async function sendEmployeeDump(req, res, next, { clientIds, employeeIds, status, wantCount }) {
  try {
    const filterClientId = clientIds.length === 1 ? clientIds[0] : null;
    // count mode needs no PII, so it fetches only the status columns.
    const { clientMap, selected, formMap } = await loadEmployeeDumpSelection({
      clientIds,
      employeeIds,
      status,
      formColumns: wantCount
        ? 'employee_id, review_status, payroll_review_status'
        : EMPLOYEE_DUMP_FORM_COLUMNS.join(', ')
    });

    if (wantCount) return res.json({ count: selected.length });

    const assignments = await fetchAllRowsByIds(
      (ids) =>
        supabaseAdmin
          .from('employee_project_assignments')
          .select('id, employee_id, client_id, assigned_at, left_at, emp_code')
          .in('employee_id', ids)
          .order('id', { ascending: true }),
      selected.map((e) => e.id)
    );
    const assignmentMap = new Map(assignments.map((a) => [`${a.employee_id}:${a.client_id}`, a]));

    const byClientThenName = (a, b) =>
      String(clientMap.get(a.client_id)?.client_name ?? '').localeCompare(
        String(clientMap.get(b.client_id)?.client_name ?? '')
      ) || String(a.name ?? '').localeCompare(String(b.name ?? ''));

    const rows = [...selected].sort(byClientThenName).map((e) =>
      buildEmployeeDumpRow({
        employee: e,
        client: clientMap.get(e.client_id),
        form: formMap.get(e.id),
        assignment: assignmentMap.get(`${e.id}:${e.client_id}`) ?? null
      })
    );

    await logOrgActivityFromReq(req, {
      action: 'EMPLOYEE_DUMP_DOWNLOADED',
      entityType: 'employees',
      clientId: filterClientId,
      summary: `Downloaded employee dump (${rows.length} rows)`,
      metadata: {
        status,
        row_count: rows.length,
        client_count: clientIds.length || null,
        picked_employees: employeeIds ? employeeIds.length : null
      }
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="employee-dump.csv"');
    return res.send(buildEmployeeDumpCsv(rows));
  } catch (err) {
    next(err);
  }
}

// Per-file storage limit. Kept well under the load balancer's 60s idle timeout (AWS ALB default),
// which would otherwise drop the whole download if one file hung with no bytes sent.
const KYC_FILE_TIMEOUT_MS = 30_000;
// Files fetched from storage at once; ~3–5x faster than one at a time, memory ≈ this many files.
const KYC_FETCH_CONCURRENCY = 5;

// GET /api/super-admin/clients/:id/kyc-zip?employee_id=  (also /api/reports/clients/:id/kyc-zip for Payroll Leads)
// Zip of PL-approved employees' uploaded onboarding documents + signed offer letters, one folder per employee.
// With employee_id: that one PL-approved employee only.
export async function kycZipHandler(req, res, next) {
  const clientId = String(req.params.id ?? '').trim();
  const employeeId = String(req.query.employee_id ?? '').trim() || null;
  try {
    if (!isUuid(clientId)) return res.status(400).json({ error: 'Invalid client id.' });
    if (employeeId && !isUuid(employeeId)) return res.status(400).json({ error: 'Invalid employee id.' });
    if ((await reportClientScope(req, res, clientId)) === undefined) return;

    const { data: client, error: cErr } = await supabaseAdmin
      .from('clients')
      .select('id, client_name')
      .eq('id', clientId)
      .maybeSingle();
    if (cErr) throw cErr;
    if (!client) return res.status(404).json({ error: 'Client not found.' });

    const employees = await fetchAllRows(() => {
      let q = supabaseAdmin
        .from('employees')
        .select('id, name, mobile, emp_code, onboarding_status')
        .eq('client_id', clientId)
        .neq('onboarding_status', 'AVAILABLE')
        .order('id', { ascending: true });
      if (employeeId) q = q.eq('id', employeeId);
      return q;
    });

    const docColumns = KYC_DOCUMENT_FIELDS.map((d) => d.field);
    const forms = await fetchAllRowsByIds(
      (ids) =>
        supabaseAdmin
          .from('job_app_form')
          .select(['employee_id', 'review_status', 'payroll_review_status', ...docColumns].join(', '))
          .in('employee_id', ids)
          .eq('review_status', 'APPROVED')
          .eq('payroll_review_status', 'PAYROLL_APPROVED')
          .order('employee_id', { ascending: true }),
      employees.map((e) => e.id)
    );
    const formMap = new Map(forms.map((f) => [f.employee_id, f]));
    const approved = employees
      .filter((e) => isPlApproved(formMap.get(e.id)))
      .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
    if (approved.length === 0) {
      return res.status(404).json({
        error: employeeId
          ? 'This employee is not PL-approved yet, so there is no KYC to download.'
          : 'No PL-approved employees for this client.'
      });
    }

    // Exit clears employees.emp_code; use the Employee ID kept on their assignment for the folder name.
    const withoutCode = approved.filter((e) => !String(e.emp_code ?? '').trim()).map((e) => e.id);
    if (withoutCode.length) {
      const snapshots = await fetchAllRowsByIds(
        (ids) =>
          supabaseAdmin
            .from('employee_project_assignments')
            .select('id, employee_id, emp_code')
            .in('employee_id', ids)
            .eq('client_id', clientId)
            .order('id', { ascending: true }),
        withoutCode
      );
      const codeById = new Map(snapshots.filter((s) => s.emp_code).map((s) => [s.employee_id, s.emp_code]));
      for (const e of approved) if (!String(e.emp_code ?? '').trim() && codeById.has(e.id)) e.emp_code = codeById.get(e.id);
    }

    const letters = await fetchAllRowsByIds(
      (ids) =>
        supabaseAdmin
          .from('offer_letters')
          .select('id, employee_id, signed_pdf_path')
          .in('employee_id', ids)
          .eq('client_id', clientId)
          .eq('status', 'SIGNED')
          .order('id', { ascending: true }),
      approved.map((e) => e.id)
    );
    const letterMap = new Map(letters.map((l) => [l.employee_id, l]));

    const entries = approved.map((e) => ({
      folder: kycFolderName(e),
      files: kycFilesForEmployee(formMap.get(e.id), letterMap.get(e.id))
    }));

    const fetchFile = async (source) => {
      const target =
        source.kind === 'storage'
          ? { bucket: source.bucket, path: source.path }
          : storageObjectFromUrl(source.url, process.env.SUPABASE_URL, source.bucket);
      if (!target) throw new Error('not a storage URL');
      // A hung storage response must not stall the whole zip: give up on this file after 30s (→ missing-files.txt).
      const { data, error } = await withTimeout(
        supabaseAdmin.storage.from(target.bucket).download(target.path),
        KYC_FILE_TIMEOUT_MS,
        'storage did not respond within 30 seconds'
      );
      if (error) throw new Error(error.message || 'download failed');
      return new Uint8Array(await data.arrayBuffer());
    };

    res.setHeader('Content-Type', 'application/zip');
    const single = employeeId ? approved[0] : null;
    res.setHeader(
      'Content-Disposition',
      kycZipContentDisposition(single ? [single.name, single.emp_code].filter(Boolean).join('_') : client.client_name)
    );
    // Resolves on drain, or fails fast if the browser went away (drain would never fire).
    const drainWaiter = createDrainWaiter(res);
    let result;
    try {
      result = await writeKycZip({
        entries,
        fetchFile,
        write: (chunk) => res.write(chunk),
        waitForDrain: () => drainWaiter.wait(),
        concurrency: KYC_FETCH_CONCURRENCY
      });
    } finally {
      drainWaiter.dispose();
    }
    res.end();

    await logOrgActivityFromReq(req, {
      action: 'KYC_ZIP_DOWNLOADED',
      entityType: 'clients',
      entityId: clientId,
      clientId,
      summary: single
        ? `Downloaded KYC zip for ${single.name || 'employee'} (${client.client_name})`
        : `Downloaded KYC zip for ${client.client_name} (${approved.length} employees)`,
      metadata: { employee_count: approved.length, file_count: result.fileCount, missing_count: result.missing.length }
    });
  } catch (err) {
    if (res.headersSent) {
      console.error('[super-admin/kyc-zip]', err?.message || err);
      res.destroy(err);
      return;
    }
    next(err);
  }
}

router.get('/clients/:id/kyc-zip', kycZipHandler);

// GET /api/super-admin/activity
router.get('/activity', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const cursor = String(req.query.cursor ?? '').trim() || null;
    const clientId = String(req.query.client_id ?? '').trim() || null;
    const action = String(req.query.action ?? '').trim() || null;
    const actorRole = String(req.query.actor_role ?? '').trim() || null;
    const fromRaw = String(req.query.from ?? '').trim();
    const toRaw = String(req.query.to ?? '').trim();

    const isoDay = /^\d{4}-\d{2}-\d{2}$/;
    if (fromRaw && !isoDay.test(fromRaw)) {
      return res.status(400).json({ error: 'from must be YYYY-MM-DD.' });
    }
    if (toRaw && !isoDay.test(toRaw)) {
      return res.status(400).json({ error: 'to must be YYYY-MM-DD.' });
    }
    if (fromRaw && toRaw && fromRaw > toRaw) {
      return res.status(400).json({ error: 'from must be on or before to.' });
    }

    let query = supabaseAdmin
      .from('org_activity_logs')
      .select(
        'id, created_at, actor_user_id, actor_role, actor_name, action, entity_type, entity_id, client_id, summary, metadata'
      )
      .order('created_at', { ascending: false })
      .limit(limit + 1);

    if (cursor) query = query.lt('created_at', cursor);
    if (clientId) query = query.eq('client_id', clientId);
    if (action) query = query.eq('action', action);
    if (actorRole) query = query.eq('actor_role', actorRole);
    // Inclusive calendar-day bounds in UTC date strings (matches FE YYYY-MM-DD filters).
    if (fromRaw) query = query.gte('created_at', `${fromRaw}T00:00:00.000Z`);
    if (toRaw) query = query.lte('created_at', `${toRaw}T23:59:59.999Z`);

    const { data, error } = await query;
    if (error) throw error;

    const rows = data ?? [];
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? items[items.length - 1]?.created_at ?? null : null;

    // Attach client names for display
    const clientIds = [...new Set(items.map((r) => r.client_id).filter(Boolean))];
    const clientNameById = new Map();
    if (clientIds.length > 0) {
      const { data: clients, error: cErr } = await supabaseAdmin
        .from('clients')
        .select('id, client_name')
        .in('id', clientIds);
      if (cErr) throw cErr;
      for (const c of clients ?? []) clientNameById.set(c.id, c.client_name);
    }

    const withClients = items.map((row) => ({
      ...row,
      client_name: row.client_id ? clientNameById.get(row.client_id) ?? null : null
    }));
    const employeeIds = [...new Set(withClients.flatMap((row) => collectActivityEmployeeIds(row)))];
    const employees = employeeIds.length > 0 ? await fetchEmployeesForActivity(employeeIds) : [];

    res.json({
      items: attachActivityEmployees(withClients, employees),
      next_cursor: nextCursor
    });
  } catch (err) {
    next(err);
  }
});

function pickNearestPolicyLog(entries, activityRow) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const targetMs = new Date(activityRow.created_at).getTime();
  if (!Number.isFinite(targetMs)) return entries[0];
  let best = null;
  let bestScore = Infinity;
  for (const entry of entries) {
    const entryMs = new Date(entry.created_at).getTime();
    if (!Number.isFinite(entryMs)) continue;
    const delta = Math.abs(entryMs - targetMs);
    const actorBonus =
      activityRow.actor_user_id && entry.actor_user_id === activityRow.actor_user_id ? -1 : 0;
    const score = delta + actorBonus;
    if (score < bestScore) {
      bestScore = score;
      best = entry;
    }
  }
  return best;
}

// GET /api/super-admin/activity/export?from=&to=&export_all=1&actor_role=&action=
router.get('/activity/export', async (req, res, next) => {
  try {
    const window = parseActivityExportWindow(req.query);
    if (window.error) return res.status(400).json({ error: window.error });
    const action = String(req.query.action ?? '').trim() || null;
    const actorRole = String(req.query.actor_role ?? '').trim() || null;

    const logs = await fetchAllRows(() => {
      let query = supabaseAdmin
        .from('org_activity_logs')
        .select(
          'id, created_at, actor_user_id, actor_role, actor_name, action, entity_type, entity_id, client_id, summary, metadata'
        )
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
      if (action) query = query.eq('action', action);
      if (actorRole) query = query.eq('actor_role', actorRole);
      if (window.fromIso) query = query.gte('created_at', window.fromIso);
      if (window.toIso) query = query.lte('created_at', window.toIso);
      return query;
    });

    const clientIds = [...new Set(logs.map((r) => r.client_id).filter(Boolean))];
    const clientNameById = new Map();
    if (clientIds.length > 0) {
      const clients = await fetchAllRowsByIds(
        (ids) => supabaseAdmin.from('clients').select('id, client_name').in('id', ids),
        clientIds
      );
      for (const c of clients) clientNameById.set(c.id, c.client_name);
    }

    const withClients = logs.map((row) => ({
      ...row,
      client_name: row.client_id ? clientNameById.get(row.client_id) ?? null : null
    }));
    const employeeIds = [...new Set(withClients.flatMap((row) => collectActivityEmployeeIds(row)))];
    const employees = employeeIds.length > 0 ? await fetchEmployeesForActivity(employeeIds) : [];
    const detailed = attachActivityEmployees(withClients, employees);

    const policyClientIds = [...new Set(
      detailed
        .filter((row) => (row.action === 'CLIENT_UPDATED' || row.action === 'POLICY_UPDATED') && row.client_id)
        .filter((row) => !Array.isArray(row.metadata?.changes) || row.metadata.changes.length === 0)
        .map((row) => row.client_id)
    )];
    const policyByClient = new Map();
    for (const clientId of policyClientIds) {
      const { data, error } = await supabaseAdmin
        .from('client_policy_change_logs')
        .select('created_at, actor_user_id, changes_json, message')
        .eq('client_id', clientId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      policyByClient.set(clientId, data ?? []);
    }

    const csvRows = detailed.map((row) => {
      let changes = Array.isArray(row.metadata?.changes) ? row.metadata.changes : [];
      if (
        changes.length === 0 &&
        (row.action === 'CLIENT_UPDATED' || row.action === 'POLICY_UPDATED') &&
        row.client_id
      ) {
        const nearest = pickNearestPolicyLog(policyByClient.get(row.client_id), row);
        changes = Array.isArray(nearest?.changes_json) ? nearest.changes_json : [];
        if (changes.length === 0 && nearest?.message) changes = [nearest.message];
      }
      return buildActivityLogExportRow(row, { changes });
    });

    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="activity-logs-${stamp}.csv"`);
    return res.send(buildActivityLogCsv(csvRows));
  } catch (err) {
    next(err);
  }
});

function parseMailTrackerFilters(query) {
  const fromRaw = String(query.from ?? '').trim();
  const toRaw = String(query.to ?? '').trim();
  const mailType = String(query.mail_type ?? '').trim() || null;
  const sendKind = String(query.send_kind ?? '').trim() || null;
  const status = String(query.status ?? '').trim() || null;
  const isoDay = /^\d{4}-\d{2}-\d{2}$/;

  if (fromRaw && !isoDay.test(fromRaw)) {
    return { error: 'from must be YYYY-MM-DD.' };
  }
  if (toRaw && !isoDay.test(toRaw)) {
    return { error: 'to must be YYYY-MM-DD.' };
  }
  if (fromRaw && toRaw && fromRaw > toRaw) {
    return { error: 'from must be on or before to.' };
  }
  if (mailType && !['onboarding', 'staff_invite', 'offer_letter', 'offer_letter_signed'].includes(mailType)) {
    return { error: 'mail_type must be onboarding, staff_invite, offer_letter or offer_letter_signed.' };
  }
  if (sendKind && !['send', 'resend'].includes(sendKind)) {
    return { error: 'send_kind must be send or resend.' };
  }
  if (status && !['sent', 'failed', 'skipped'].includes(status)) {
    return { error: 'status must be sent, failed, or skipped.' };
  }

  return { fromRaw, toRaw, mailType, sendKind, status };
}

function applyMailTrackerFilters(query, { fromRaw, toRaw, mailType, sendKind, status }) {
  let q = query;
  if (mailType) q = q.eq('mail_type', mailType);
  if (sendKind) q = q.eq('send_kind', sendKind);
  if (status) q = q.eq('status', status);
  if (fromRaw) q = q.gte('created_at', `${fromRaw}T00:00:00.000Z`);
  if (toRaw) q = q.lte('created_at', `${toRaw}T23:59:59.999Z`);
  return q;
}

function emptyMailTypeStats() {
  return { total: 0, send: 0, resend: 0 };
}

// GET /api/super-admin/mail-tracker/stats
router.get('/mail-tracker/stats', async (req, res, next) => {
  try {
    const parsed = parseMailTrackerFilters(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    let query = supabaseAdmin.from('mail_send_events').select('mail_type, send_kind, status');
    query = applyMailTrackerFilters(query, parsed);

    const { data, error } = await query;
    if (error) throw error;

    const by_type = {
      onboarding: emptyMailTypeStats(),
      staff_invite: emptyMailTypeStats(),
      offer_letter: emptyMailTypeStats(),
      offer_letter_signed: emptyMailTypeStats()
    };
    const by_status = { sent: 0, failed: 0, skipped: 0 };
    let total = 0;
    let send = 0;
    let resend = 0;

    for (const row of data ?? []) {
      total += 1;
      if (row.send_kind === 'send') send += 1;
      else if (row.send_kind === 'resend') resend += 1;
      if (by_status[row.status] != null) by_status[row.status] += 1;
      const typeBucket = by_type[row.mail_type];
      if (typeBucket) {
        typeBucket.total += 1;
        if (row.send_kind === 'send') typeBucket.send += 1;
        else if (row.send_kind === 'resend') typeBucket.resend += 1;
      }
    }

    res.json({ total, send, resend, by_type, by_status });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/mail-tracker
router.get('/mail-tracker', async (req, res, next) => {
  try {
    const parsed = parseMailTrackerFilters(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const cursor = String(req.query.cursor ?? '').trim() || null;

    let query = supabaseAdmin
      .from('mail_send_events')
      .select(
        'id, created_at, mail_type, send_kind, status, recipient_email, recipient_name, actor_user_id, client_id, employee_id, target_user_id, error'
      )
      .order('created_at', { ascending: false })
      .limit(limit + 1);

    query = applyMailTrackerFilters(query, parsed);
    if (cursor) query = query.lt('created_at', cursor);

    const { data, error } = await query;
    if (error) throw error;

    const rows = data ?? [];
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? items[items.length - 1]?.created_at ?? null : null;

    const clientIds = [...new Set(items.map((r) => r.client_id).filter(Boolean))];
    const actorIds = [...new Set(items.map((r) => r.actor_user_id).filter(Boolean))];
    const clientNameById = new Map();
    const actorNameById = new Map();

    if (clientIds.length > 0) {
      const { data: clients, error: cErr } = await supabaseAdmin
        .from('clients')
        .select('id, client_name')
        .in('id', clientIds);
      if (cErr) throw cErr;
      for (const c of clients ?? []) clientNameById.set(c.id, c.client_name);
    }
    if (actorIds.length > 0) {
      const { data: actors, error: aErr } = await supabaseAdmin
        .from('users')
        .select('id, name, email')
        .in('id', actorIds);
      if (aErr) throw aErr;
      for (const u of actors ?? []) {
        actorNameById.set(u.id, u.name || u.email || null);
      }
    }

    res.json({
      items: items.map((row) => ({
        ...row,
        client_name: row.client_id ? clientNameById.get(row.client_id) ?? null : null,
        actor_name: row.actor_user_id ? actorNameById.get(row.actor_user_id) ?? null : null
      })),
      next_cursor: nextCursor
    });
  } catch (err) {
    next(err);
  }
});

async function attachCommunicationNames(items) {
  const clientIds = [...new Set(items.map((r) => r.client_id).filter(Boolean))];
  const actorIds = [...new Set(items.map((r) => r.actor_user_id).filter(Boolean))];
  const clientNameById = new Map();
  const actorNameById = new Map();

  if (clientIds.length > 0) {
    const { data: clients, error: cErr } = await supabaseAdmin
      .from('clients')
      .select('id, client_name')
      .in('id', clientIds);
    if (cErr) throw cErr;
    for (const c of clients ?? []) clientNameById.set(c.id, c.client_name);
  }
  if (actorIds.length > 0) {
    const { data: actors, error: aErr } = await supabaseAdmin
      .from('users')
      .select('id, name, email')
      .in('id', actorIds);
    if (aErr) throw aErr;
    for (const u of actors ?? []) {
      actorNameById.set(u.id, u.name || u.email || null);
    }
  }

  return items.map((row) => ({
    ...row,
    client_name: row.client_id ? clientNameById.get(row.client_id) ?? null : null,
    actor_name: row.actor_user_id ? actorNameById.get(row.actor_user_id) ?? null : null
  }));
}

// GET /api/super-admin/communication-tracker/whatsapp/stats
router.get('/communication-tracker/whatsapp/stats', async (req, res, next) => {
  try {
    const parsed = parseWhatsappTrackerFilters(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    let query = supabaseAdmin.from('whatsapp_send_events').select('message_type, send_kind, status');
    query = applyWhatsappTrackerFilters(query, parsed);
    const { data, error } = await query;
    if (error) throw error;
    res.json(summarizeWhatsappTrackerStats(data ?? []));
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/communication-tracker/whatsapp
router.get('/communication-tracker/whatsapp', async (req, res, next) => {
  try {
    const parsed = parseWhatsappTrackerFilters(req.query);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const cursor = String(req.query.cursor ?? '').trim() || null;

    let query = supabaseAdmin
      .from('whatsapp_send_events')
      .select(
        'id, created_at, message_type, send_kind, status, recipient_mobile, recipient_name, actor_user_id, client_id, employee_id, error'
      )
      .order('created_at', { ascending: false })
      .limit(limit + 1);

    query = applyWhatsappTrackerFilters(query, parsed);
    if (cursor) query = query.lt('created_at', cursor);

    const { data, error } = await query;
    if (error) throw error;

    const rows = data ?? [];
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? items[items.length - 1]?.created_at ?? null : null;

    res.json({
      items: await attachCommunicationNames(items),
      next_cursor: nextCursor
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/salary-minimums — full state × zone × skill matrix
router.get('/salary-minimums', async (req, res, next) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('state_wage_minimums')
      .select('state, zone, skill_level, min_monthly_ctc, updated_by, updated_at');
    if (error) throw error;

    const byKey = new Map(
      (data ?? []).map((r) => [`${r.state}|${r.zone}|${r.skill_level}`, r])
    );
    const rows = [];
    for (const state of INDIAN_STATES) {
      for (const zone of WAGE_ZONES) {
        for (const skill_level of SKILL_LEVELS) {
          const existing = byKey.get(`${state}|${zone}|${skill_level}`);
          rows.push({
            state,
            zone,
            skill_level,
            min_monthly_ctc: existing ? Number(existing.min_monthly_ctc) : null,
            updated_by: existing?.updated_by ?? null,
            updated_at: existing?.updated_at ?? null
          });
        }
      }
    }

    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// PUT /api/super-admin/salary-minimums — body: { items: [{ state, zone, skill_level, min_monthly_ctc }] }
router.put('/salary-minimums', async (req, res, next) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items || items.length === 0) {
      return res.status(400).json({ error: 'items array is required' });
    }

    const upserts = [];
    const errors = [];
    for (const item of items) {
      const state = normalizeIndianState(item?.state);
      if (!state) {
        errors.push(`Invalid state: ${item?.state}`);
        continue;
      }
      const zone = normalizeWageZone(item?.zone);
      if (!zone) {
        errors.push(`Invalid zone for ${state}: ${item?.zone}`);
        continue;
      }
      const skill_level = normalizeSkillLevel(item?.skill_level);
      if (!skill_level) {
        errors.push(`Invalid skill_level for ${state}/${zone}: ${item?.skill_level}`);
        continue;
      }
      const min = Number(item?.min_monthly_ctc);
      if (!Number.isFinite(min) || min < 0) {
        errors.push(`Invalid min_monthly_ctc for ${state}/${zone}/${skill_level}`);
        continue;
      }
      upserts.push({
        state,
        zone,
        skill_level,
        min_monthly_ctc: min,
        updated_by: req.user.id,
        updated_at: new Date().toISOString()
      });
    }

    if (errors.length) {
      return res.status(400).json({ error: errors.join('; ') });
    }

    const { data, error } = await supabaseAdmin
      .from('state_wage_minimums')
      .upsert(upserts, { onConflict: 'state,zone,skill_level' })
      .select('state, zone, skill_level, min_monthly_ctc, updated_by, updated_at');
    if (error) throw error;

    await logOrgActivityFromReq(req, {
      action: 'SALARY_MINIMUMS_UPDATED',
      entityType: 'state_wage_minimums',
      summary: `Updated wage minimums for ${upserts.length} cell(s)`,
      metadata: {
        items: upserts.map((u) => ({
          state: u.state,
          zone: u.zone,
          skill_level: u.skill_level,
          min_monthly_ctc: u.min_monthly_ctc
        }))
      }
    });

    res.json(data ?? []);
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/region-zones — optional ?state=
router.get('/region-zones', async (req, res, next) => {
  try {
    let query = supabaseAdmin
      .from('state_region_zones')
      .select('id, state, region, zone, updated_by, updated_at')
      .order('state', { ascending: true })
      .order('region', { ascending: true });

    const stateRaw = req.query.state;
    if (stateRaw !== undefined && stateRaw !== null && String(stateRaw).trim() !== '') {
      const state = normalizeIndianState(String(stateRaw));
      if (!state) {
        return res.status(400).json({ error: 'Invalid Indian state/UT' });
      }
      query = query.eq('state', state);
    }

    const { data, error } = await query;
    if (error) throw error;
    res.json(data ?? []);
  } catch (err) {
    next(err);
  }
});

// PUT /api/super-admin/region-zones — replace all regions for one state
// body: { state, items: [{ region, zone }] }
router.put('/region-zones', async (req, res, next) => {
  try {
    const state = normalizeIndianState(req.body?.state);
    if (!state) {
      return res.status(400).json({ error: 'Valid state is required' });
    }

    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items) {
      return res.status(400).json({ error: 'items array is required' });
    }

    const upserts = [];
    const errors = [];
    const seenRegions = new Set();

    for (const item of items) {
      const region = normalizeRegionName(item?.region);
      if (!region) {
        errors.push('region is required and must be non-empty');
        continue;
      }
      const regionKey = region.toLowerCase();
      if (seenRegions.has(regionKey)) {
        errors.push(`Duplicate region "${region}" for ${state}`);
        continue;
      }
      seenRegions.add(regionKey);

      const zone = normalizeWageZone(item?.zone);
      if (!zone) {
        errors.push(`Invalid zone for region "${region}" (expected zone1, zone2, or zone3)`);
        continue;
      }

      upserts.push({
        state,
        region,
        zone,
        updated_by: req.user.id,
        updated_at: new Date().toISOString()
      });
    }

    if (errors.length) {
      return res.status(400).json({ error: errors.join('; ') });
    }

    const { error: delError } = await supabaseAdmin
      .from('state_region_zones')
      .delete()
      .eq('state', state);
    if (delError) throw delError;

    let data = [];
    if (upserts.length) {
      const { data: inserted, error: insError } = await supabaseAdmin
        .from('state_region_zones')
        .insert(upserts)
        .select('id, state, region, zone, updated_by, updated_at');
      if (insError) throw insError;
      data = inserted ?? [];
    }

    await logOrgActivityFromReq(req, {
      action: 'REGION_ZONES_UPDATED',
      entityType: 'state_region_zones',
      summary: `Updated region→zone mapping for ${state} (${upserts.length} region(s))`,
      metadata: {
        state,
        items: upserts.map((u) => ({ region: u.region, zone: u.zone }))
      }
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

const STAFF_ROLES = ['PROGRAM_MANAGER', 'PAYROLL_LEAD'];

async function listPmAndPlUsers() {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('id, name, email, role')
    .in('role', STAFF_ROLES)
    .is('access_revoked_at', null);
  if (error) throw error;

  const ready = await filterUsersWithCompletedSetup(data ?? []);
  return sortStaffUsers(ready);
}

function sortStaffUsers(users) {
  const roleOrder = { PROGRAM_MANAGER: 0, PAYROLL_LEAD: 1 };
  return users.slice().sort((a, b) => {
    const ro = (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9);
    if (ro !== 0) return ro;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

/** Latest invite per user, with who sent it. */
async function fetchLatestInvitesByUserId(userIds) {
  const byUser = new Map();
  if (!userIds.length) return byUser;

  const { data, error } = await supabaseAdmin
    .from('staff_account_invites')
    .select('user_id, created_at, expires_at, consumed_at, inviter:invited_by ( id, name, email, role )')
    .in('user_id', userIds)
    .order('created_at', { ascending: false });
  if (error) throw error;

  for (const row of data ?? []) {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, row);
  }
  return byUser;
}

function staffStatus(user, invite, nowMs) {
  if (user.access_revoked_at) return 'REVOKED';
  if (invite && !invite.consumed_at) {
    return new Date(invite.expires_at).getTime() < nowMs ? 'INVITE_EXPIRED' : 'INVITE_PENDING';
  }
  return 'ACTIVE';
}

async function loadStaffUserForAccessChange(userId) {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('id, name, email, role, access_revoked_at')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// GET /api/super-admin/staff-users — all PMs/PLs incl. pending invites and revoked accounts
router.get('/staff-users', async (_req, res, next) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('users')
      .select('id, name, email, role, created_at, access_revoked_at')
      .in('role', STAFF_ROLES);
    if (error) throw error;

    const users = data ?? [];
    const invites = await fetchLatestInvitesByUserId(users.map((u) => u.id));
    const nowMs = Date.now();

    const rows = users.map((u) => {
      const invite = invites.get(u.id) ?? null;
      const inviter = invite?.inviter ?? null;
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        created_at: u.created_at,
        status: staffStatus(u, invite, nowMs),
        access_revoked_at: u.access_revoked_at,
        invited_at: invite?.created_at ?? null,
        invited_by: inviter
          ? { id: inviter.id, name: inviter.name, email: inviter.email, role: inviter.role }
          : null
      };
    });

    res.json(sortStaffUsers(rows));
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/users/:userId/revoke-access
router.post('/users/:userId/revoke-access', async (req, res, next) => {
  try {
    const userId = String(req.params.userId ?? '').trim();
    const profile = await loadStaffUserForAccessChange(userId);
    if (!profile) {
      return res.status(404).json({ error: 'User not found.' });
    }
    if (!STAFF_ROLES.includes(profile.role)) {
      return res.status(403).json({
        error: 'Access can only be revoked for Program Managers and Payroll Leads.'
      });
    }
    if (profile.access_revoked_at) {
      return res.status(409).json({ error: 'Access is already revoked for this user.' });
    }

    // Ban blocks new sign-ins and refresh-token use; requireAuth blocks live access tokens.
    const { error: banErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      ban_duration: '876000h'
    });
    if (banErr) {
      return res.status(400).json({ error: banErr.message || 'Could not revoke access.' });
    }

    const nowIso = new Date().toISOString();
    const { error: updErr } = await supabaseAdmin
      .from('users')
      .update({ access_revoked_at: nowIso, access_revoked_by: req.user?.id ?? null })
      .eq('id', userId);
    if (updErr) {
      await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: 'none' });
      throw updErr;
    }

    await supabaseAdmin
      .from('password_reset_requests')
      .update({ status: 'CANCELLED' })
      .eq('user_id', userId)
      .eq('status', 'PENDING');

    await logOrgActivityFromReq(req, {
      action: 'STAFF_ACCESS_REVOKED',
      entityType: 'users',
      entityId: userId,
      summary: `Revoked portal access for ${profile.name || profile.email} (${profile.role})`,
      metadata: {
        target_user_id: userId,
        target_email: profile.email,
        target_role: profile.role
      }
    });

    res.json({ ok: true, access_revoked_at: nowIso });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/users/:userId/restore-access
router.post('/users/:userId/restore-access', async (req, res, next) => {
  try {
    const userId = String(req.params.userId ?? '').trim();
    const profile = await loadStaffUserForAccessChange(userId);
    if (!profile) {
      return res.status(404).json({ error: 'User not found.' });
    }
    if (!STAFF_ROLES.includes(profile.role)) {
      return res.status(403).json({
        error: 'Access can only be restored for Program Managers and Payroll Leads.'
      });
    }
    if (!profile.access_revoked_at) {
      return res.status(409).json({ error: 'This user already has access.' });
    }

    const { error: unbanErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      ban_duration: 'none'
    });
    if (unbanErr) {
      return res.status(400).json({ error: unbanErr.message || 'Could not restore access.' });
    }

    const { error: updErr } = await supabaseAdmin
      .from('users')
      .update({ access_revoked_at: null, access_revoked_by: null })
      .eq('id', userId);
    if (updErr) throw updErr;

    await logOrgActivityFromReq(req, {
      action: 'STAFF_ACCESS_RESTORED',
      entityType: 'users',
      entityId: userId,
      summary: `Restored portal access for ${profile.name || profile.email} (${profile.role})`,
      metadata: {
        target_user_id: userId,
        target_email: profile.email,
        target_role: profile.role
      }
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/users/:userId/resend-invite — new link + 7-day expiry for unfinished setup
router.post('/users/:userId/resend-invite', async (req, res, next) => {
  try {
    const userId = String(req.params.userId ?? '').trim();
    const profile = await loadStaffUserForAccessChange(userId);
    if (!profile) {
      return res.status(404).json({ error: 'User not found.' });
    }
    if (!STAFF_ROLES.includes(profile.role)) {
      return res.status(403).json({
        error: 'Invites can only be resent to Program Managers and Payroll Leads.'
      });
    }
    if (profile.access_revoked_at) {
      return res.status(409).json({
        error: 'Access is revoked for this user. Restore access before resending the invite.'
      });
    }

    const roleLabel = profile.role === 'PAYROLL_LEAD' ? 'Payroll Lead' : 'Program Manager';
    const result = await resendStaffInvite({
      user: profile,
      invitedBy: req.user?.id ?? null,
      roleLabel
    });

    await logOrgActivityFromReq(req, {
      action: 'STAFF_INVITE_RESENT',
      entityType: 'users',
      entityId: userId,
      summary: `Resent ${roleLabel} invite to ${profile.email}`,
      metadata: {
        target_user_id: userId,
        target_email: profile.email,
        target_role: profile.role,
        invite_email_sent: result.invite_email_sent,
        expires_at: result.expires_at
      }
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    if (err?.status) {
      return res.status(err.status).json({ error: err.message });
    }
    next(err);
  }
});

// POST /api/super-admin/payroll-leads — invite Payroll Lead (same flow as PM invite)
router.post('/payroll-leads', async (req, res, next) => {
  try {
    const result = await createStaffInviteUser({
      email: req.body?.email,
      role: 'PAYROLL_LEAD',
      invitedBy: req.user?.id ?? null,
      roleLabel: 'Payroll Lead',
      logLabel: 'pl-invite-email',
      warnLabel: 'super-admin/payroll-leads'
    });
    res.status(201).json(result);
  } catch (err) {
    if (err?.status) {
      return res.status(err.status).json({ error: err.message });
    }
    next(err);
  }
});

// GET /api/super-admin/payroll-lead-allocations — every client with its allocated Payroll Leads
router.get('/payroll-lead-allocations', async (_req, res, next) => {
  try {
    const clients = await fetchAllRows(() =>
      supabaseAdmin
        .from('clients')
        .select('id, client_name, contract_code, is_active')
        .order('client_name', { ascending: true })
        .order('id', { ascending: true })
    );
    const leadsByClient = await fetchPayrollLeadsByClientIds(clients.map((c) => c.id));
    res.json({ clients: clients.map((c) => ({ ...c, payroll_leads: leadsByClient.get(c.id) })) });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/payroll-leads/:userId/clients — { add_client_ids, remove_client_ids }
// Sends only what changed, so two admins editing different clients do not undo each other.
router.post('/payroll-leads/:userId/clients', async (req, res, next) => {
  try {
    const userId = String(req.params.userId ?? '').trim();
    const add = req.body?.add_client_ids ?? [];
    const remove = req.body?.remove_client_ids ?? [];
    if (!isUuid(userId)) return res.status(404).json({ error: 'Payroll Lead not found.' });
    if (![add, remove].every((ids) => Array.isArray(ids) && ids.every(isUuid))) {
      return res.status(400).json({ error: 'add_client_ids and remove_client_ids must be lists of client ids.' });
    }

    const lead = await loadStaffUserForAccessChange(userId);
    if (!lead || lead.role !== 'PAYROLL_LEAD') {
      return res.status(404).json({ error: 'Payroll Lead not found.' });
    }
    if (add.length) {
      const [ready] = await filterUsersWithCompletedSetup([lead]);
      if (lead.access_revoked_at || !ready) {
        return res.status(409).json({
          error: 'Clients can only be allocated to a Payroll Lead with an active account.'
        });
      }
    }

    let plan;
    try {
      plan = planAllocationChange({ current: await listClientIdsForPayrollLead(userId), add, remove });
    } catch (planErr) {
      return res.status(400).json({ error: planErr.message });
    }

    const changed = await fetchAllRowsByIds(
      (ids) =>
        supabaseAdmin.from('clients').select('id, client_name').in('id', ids).order('id', { ascending: true }),
      [...plan.toAdd, ...plan.toRemove]
    );
    const nameById = new Map(changed.map((c) => [c.id, c.client_name]));
    if (plan.toAdd.some((id) => !nameById.has(id))) {
      return res.status(404).json({ error: 'One or more clients no longer exist. Reload and try again.' });
    }

    await allocateClientsToPayrollLead(userId, plan.toAdd, req.user?.id ?? null);
    await removeClientsFromPayrollLead(userId, plan.toRemove);

    if (plan.toAdd.length || plan.toRemove.length) {
      await logOrgActivityFromReq(req, {
        action: 'PL_CLIENTS_ALLOCATED',
        entityType: 'users',
        entityId: userId,
        summary: describeAllocationChange(lead.name || lead.email, {
          added: plan.toAdd.map((id) => nameById.get(id)),
          removed: plan.toRemove.map((id) => nameById.get(id) ?? id)
        }),
        metadata: {
          target_user_id: userId,
          target_email: lead.email,
          added_client_ids: plan.toAdd,
          removed_client_ids: plan.toRemove
        }
      });
    }

    res.json({ ok: true, added: plan.toAdd.length, removed: plan.toRemove.length });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/program-manager-allocations — every client with its assigned Program Managers
router.get('/program-manager-allocations', async (_req, res, next) => {
  try {
    const clients = await fetchAllRows(() =>
      supabaseAdmin
        .from('clients')
        .select('id, client_name, contract_code, is_active')
        .order('client_name', { ascending: true })
        .order('id', { ascending: true })
    );
    const pmsByClient = await fetchProgramManagersByClientIds(clients.map((c) => c.id));
    res.json({
      clients: clients.map((c) => ({ ...c, program_managers: pmsByClient.get(c.id) ?? [] }))
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/program-managers/:userId/clients — { add_client_ids, remove_client_ids }
router.post('/program-managers/:userId/clients', async (req, res, next) => {
  try {
    const userId = String(req.params.userId ?? '').trim();
    const add = req.body?.add_client_ids ?? [];
    const remove = req.body?.remove_client_ids ?? [];
    if (!isUuid(userId)) return res.status(404).json({ error: 'Program Manager not found.' });
    if (![add, remove].every((ids) => Array.isArray(ids) && ids.every(isUuid))) {
      return res.status(400).json({ error: 'add_client_ids and remove_client_ids must be lists of client ids.' });
    }

    const pm = await loadStaffUserForAccessChange(userId);
    if (!pm || pm.role !== 'PROGRAM_MANAGER') {
      return res.status(404).json({ error: 'Program Manager not found.' });
    }
    if (add.length) {
      const [ready] = await filterUsersWithCompletedSetup([pm]);
      if (pm.access_revoked_at || !ready) {
        return res.status(409).json({
          error: 'Clients can only be allocated to a Program Manager with an active account.'
        });
      }
    }

    let plan;
    try {
      plan = planAllocationChange({ current: await listClientIdsForProgramManager(userId), add, remove });
    } catch (planErr) {
      return res.status(400).json({ error: planErr.message });
    }

    const changed = await fetchAllRowsByIds(
      (ids) =>
        supabaseAdmin.from('clients').select('id, client_name, program_manager_id').in('id', ids).order('id', { ascending: true }),
      [...plan.toAdd, ...plan.toRemove]
    );
    const nameById = new Map(changed.map((c) => [c.id, c.client_name]));
    if (plan.toAdd.some((id) => !nameById.has(id)) || plan.toRemove.some((id) => !nameById.has(id))) {
      return res.status(404).json({ error: 'One or more clients no longer exist. Reload and try again.' });
    }

    const beforeById = new Map(changed.map((c) => [c.id, c.program_manager_id]));
    if (plan.toRemove.length) {
      const pmsByClient = await fetchProgramManagersByClientIds(plan.toRemove);
      const blockedIds = clientIdsLosingLastPm({
        removeClientIds: plan.toRemove,
        pmId: userId,
        pmsByClient
      });
      if (blockedIds.length) {
        const names = blockedIds.map((id) => nameById.get(id) || id);
        return res.status(409).json({
          error:
            names.length === 1
              ? `${names[0]} must keep at least one Program Manager.`
              : `${names.join(', ')} must keep at least one Program Manager.`
        });
      }
    }
    await allocateClientsToProgramManager(userId, plan.toAdd);
    const removed = await removeClientsFromProgramManager(userId, plan.toRemove);

    const transferRows = [];
    for (const clientId of plan.toAdd) {
      transferRows.push({
        client_id: clientId,
        from_program_manager_id: beforeById.get(clientId) ?? null,
        to_program_manager_id: userId,
        transferred_by: req.user.id,
        reason: 'Allocated from Staff Accounts'
      });
    }
    for (const row of removed) {
      if (!row.nextPrimary) continue;
      transferRows.push({
        client_id: row.clientId,
        from_program_manager_id: userId,
        to_program_manager_id: row.nextPrimary,
        transferred_by: req.user.id,
        reason: 'Removed from Staff Accounts'
      });
    }
    if (transferRows.length) {
      const { error: logErr } = await supabaseAdmin.from('client_pm_transfers').insert(transferRows);
      if (logErr) throw logErr;
    }

    if (plan.toAdd.length || plan.toRemove.length) {
      await logOrgActivityFromReq(req, {
        action: 'PM_ASSIGNED',
        entityType: 'users',
        entityId: userId,
        summary: describePmAllocationChange(pm.name || pm.email, {
          added: plan.toAdd.map((id) => nameById.get(id)),
          removed: plan.toRemove.map((id) => nameById.get(id) ?? id)
        }),
        metadata: {
          target_user_id: userId,
          target_email: pm.email,
          added_client_ids: plan.toAdd,
          removed_client_ids: plan.toRemove
        }
      });
    }

    res.json({ ok: true, added: plan.toAdd.length, removed: plan.toRemove.length });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/digest-recipients
router.get('/digest-recipients', async (_req, res, next) => {
  try {
    res.json(await listPmAndPlUsers());
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/password-reset-requests
router.get('/password-reset-requests', async (req, res, next) => {
  try {
    const status = String(req.query?.status ?? 'PENDING').trim().toUpperCase() || 'PENDING';
    if (!['PENDING', 'FULFILLED', 'CANCELLED', 'REJECTED'].includes(status)) {
      return res
        .status(400)
        .json({ error: 'status must be PENDING, FULFILLED, CANCELLED, or REJECTED.' });
    }

    const { data, error } = await supabaseAdmin
      .from('password_reset_requests')
      .select(
        `
        id,
        user_id,
        status,
        requested_at,
        fulfilled_at,
        rejected_at,
        users:user_id ( id, name, email, role, access_revoked_at )
      `
      )
      .eq('status', status)
      .order('requested_at', { ascending: false });
    if (error) throw error;

    const rows = (data ?? [])
      .filter((row) => status !== 'PENDING' || !row.users?.access_revoked_at)
      .map((row) => {
        const u = row.users || {};
        return {
          id: row.id,
          user_id: row.user_id,
          status: row.status,
          requested_at: row.requested_at,
          fulfilled_at: row.fulfilled_at,
          rejected_at: row.rejected_at,
          name: u.name || '',
          email: u.email || '',
          role: u.role || ''
        };
      });

    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/password-reset-requests/:requestId/reject
router.post('/password-reset-requests/:requestId/reject', async (req, res, next) => {
  try {
    const requestId = String(req.params.requestId ?? '').trim();
    const { data: resetReq, error: findErr } = await supabaseAdmin
      .from('password_reset_requests')
      .select('id, user_id, status, users:user_id ( name, email, role )')
      .eq('id', requestId)
      .maybeSingle();
    if (findErr) throw findErr;
    if (!resetReq) {
      return res.status(404).json({ error: 'Password reset request not found.' });
    }
    if (resetReq.status !== 'PENDING') {
      return res.status(409).json({ error: 'This request has already been handled.' });
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabaseAdmin
      .from('password_reset_requests')
      .update({ status: 'REJECTED', rejected_by: req.user?.id ?? null, rejected_at: nowIso })
      .eq('id', requestId)
      .eq('status', 'PENDING')
      .select('id');
    if (updErr) throw updErr;
    if (!updated?.length) {
      return res.status(409).json({ error: 'This request has already been handled.' });
    }

    const u = resetReq.users || {};
    await logOrgActivityFromReq(req, {
      action: 'PASSWORD_RESET_REJECTED',
      entityType: 'users',
      entityId: resetReq.user_id,
      summary: `Rejected password reset request from ${u.name || u.email || 'user'} (${u.role || '—'})`,
      metadata: {
        request_id: requestId,
        target_user_id: resetReq.user_id,
        target_email: u.email ?? null,
        target_role: u.role ?? null
      }
    });

    res.json({ ok: true, rejected_at: nowIso });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/users/:userId/password
router.post('/users/:userId/password', async (req, res, next) => {
  try {
    const userId = String(req.params.userId ?? '').trim();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword =
      typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : null;
    const sendEmail = Boolean(req.body?.sendEmail);

    if (!userId) {
      return res.status(400).json({ error: 'userId is required.' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (confirmPassword !== null && password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }

    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('users')
      .select('id, name, email, role, access_revoked_at')
      .eq('id', userId)
      .maybeSingle();
    if (profileErr) throw profileErr;
    if (!profile) {
      return res.status(404).json({ error: 'User not found.' });
    }
    if (!STAFF_ROLES.includes(profile.role)) {
      return res.status(403).json({
        error: 'Password reset is only allowed for Program Managers and Payroll Leads.'
      });
    }
    if (profile.access_revoked_at) {
      return res.status(409).json({
        error: 'Access is revoked for this user. Restore access before resetting the password.'
      });
    }

    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      password
    });
    if (authErr) {
      return res.status(400).json({ error: authErr.message || 'Could not update password.' });
    }

    let emailed = false;
    if (sendEmail) {
      const mail = buildPasswordResetEmail({
        name: profile.name,
        password,
        loginLink: buildLoginLink()
      });
      const sendResult = await invokeResendEmail({
        toEmail: profile.email,
        toName: profile.name,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        logLabel: 'staff-password-reset-email'
      });
      emailed = Boolean(sendResult?.ok);
      if (!emailed && !sendResult?.skipped) {
        console.warn('[super-admin] password reset email failed', sendResult?.error);
      }
    }

    const nowIso = new Date().toISOString();
    await supabaseAdmin
      .from('password_reset_requests')
      .update({
        status: 'FULFILLED',
        fulfilled_by: req.user?.id ?? null,
        fulfilled_at: nowIso
      })
      .eq('user_id', userId)
      .eq('status', 'PENDING');

    await logOrgActivityFromReq(req, {
      action: 'PASSWORD_RESET',
      entityType: 'users',
      entityId: userId,
      summary: `Reset password for ${profile.name || profile.email} (${profile.role})`,
      metadata: {
        target_user_id: userId,
        target_email: profile.email,
        target_role: profile.role,
        emailed
      }
    });

    res.json({ ok: true, emailed });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/remaining-task-digest
router.post('/remaining-task-digest', async (req, res, next) => {
  try {
    const scope = String(req.body?.scope ?? '').trim().toLowerCase();
    const role = String(req.body?.role ?? '').trim().toUpperCase();
    const userId = String(req.body?.userId ?? '').trim();
    const remarksRaw = req.body?.remarks;
    const remarks =
      remarksRaw == null ? '' : String(remarksRaw).trim();

    if (!['all', 'role', 'user'].includes(scope)) {
      return res.status(400).json({ error: 'scope must be all, role, or user.' });
    }
    if (scope === 'role' && !['PROGRAM_MANAGER', 'PAYROLL_LEAD'].includes(role)) {
      return res.status(400).json({ error: 'role must be PROGRAM_MANAGER or PAYROLL_LEAD.' });
    }
    if (scope === 'user' && !userId) {
      return res.status(400).json({ error: 'userId is required when scope is user.' });
    }
    if (remarks.length > 2000) {
      return res.status(400).json({ error: 'remarks must be at most 2000 characters.' });
    }

    const roleLabel = (r) =>
      r === 'PROGRAM_MANAGER' ? 'Program Manager' : r === 'PAYROLL_LEAD' ? 'Payroll Lead' : r;

    // Remarks are only applied for specific-user sends (matches Super Admin UI).
    const appliedRemarks = scope === 'user' && remarks ? remarks : undefined;

    let userIds;
    let targetUser = null;
    if (scope === 'all') {
      userIds = undefined;
    } else if (scope === 'role') {
      const { data, error } = await supabaseAdmin
        .from('users')
        .select('id')
        .eq('role', role);
      if (error) throw error;
      userIds = (data ?? []).map((r) => r.id);
    } else {
      const { data, error } = await supabaseAdmin
        .from('users')
        .select('id, name, email, role')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw error;
      if (!data || !['PROGRAM_MANAGER', 'PAYROLL_LEAD'].includes(data.role)) {
        return res.status(400).json({ error: 'userId must be a Program Manager or Payroll Lead.' });
      }
      targetUser = data;
      userIds = [data.id];
    }

    const summary = await runRemainingTaskDigest(
      userIds === undefined
        ? {}
        : { userIds, ...(appliedRemarks ? { remarks: appliedRemarks } : {}) }
    );

    const counts = `sent ${summary.sent}, skipped ${summary.skipped}, failed ${summary.failed}`;
    let digestSummary;
    if (scope === 'all') {
      digestSummary = `Sent remaining-task digests to all Program Managers and Payroll Leads (${counts})`;
    } else if (scope === 'role') {
      digestSummary = `Sent remaining-task digests to all ${roleLabel(role)}s (${counts})`;
    } else {
      const who = targetUser?.name || targetUser?.email || 'user';
      digestSummary = `Sent remaining-task digest to ${who} (${roleLabel(targetUser?.role)}) (${counts})`;
    }

    await logOrgActivityFromReq(req, {
      action: 'REMAINING_TASK_DIGEST_TRIGGERED',
      entityType: 'users',
      entityId: scope === 'user' ? userId : null,
      summary: digestSummary,
      metadata: {
        scope,
        role: scope === 'role' ? role : null,
        userId: scope === 'user' ? userId : null,
        target_name: targetUser?.name ?? null,
        target_email: targetUser?.email ?? null,
        target_role: targetUser?.role ?? null,
        remarks: appliedRemarks ?? null,
        sent: summary.sent,
        skipped: summary.skipped,
        failed: summary.failed
      }
    });

    res.json({ ok: true, ...summary });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/doj-extend-requests?status=PENDING
router.get('/doj-extend-requests', async (req, res, next) => {
  try {
    const statusFilter = String(req.query.status ?? 'PENDING').trim().toUpperCase() || 'PENDING';
    const requests = await listDojExtendRequests({ statusFilter });
    return res.json({ requests });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /api/super-admin/doj-extend-requests/:id/review
router.post('/doj-extend-requests/:id/review', async (req, res, next) => {
  try {
    const requestId = String(req.params.id ?? '').trim();
    const { data: requestRow, error: reqErr } = await supabaseAdmin
      .from('doj_extend_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();
    if (reqErr) throw reqErr;
    if (!requestRow) return res.status(404).json({ error: 'Request not found.' });

    const routing = await getRequestRouting(requestRow);
    if (routing.reviewByApproverPm) {
      return res.status(403).json({
        error: `This request is assigned to Approver PM ${routing.approverPmName}.`
      });
    }

    const result = await reviewDojExtendRequest(req, requestId, req.body || {});
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ request: result.request });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/joining-status-change-requests?status=PENDING
router.get('/joining-status-change-requests', async (req, res, next) => {
  try {
    const statusFilter = String(req.query.status ?? 'PENDING').trim().toUpperCase() || 'PENDING';
    const requests = await listJoiningStatusChangeRequests({ statusFilter });
    return res.json({ requests });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /api/super-admin/joining-status-change-requests/:id/review
router.post('/joining-status-change-requests/:id/review', async (req, res, next) => {
  try {
    const requestId = String(req.params.id ?? '').trim();
    const { data: requestRow, error: reqErr } = await supabaseAdmin
      .from('joining_status_change_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();
    if (reqErr) throw reqErr;
    if (!requestRow) return res.status(404).json({ error: 'Request not found.' });

    const routing = await getRequestRouting(requestRow);
    if (routing.reviewByApproverPm) {
      return res.status(403).json({
        error: `This request is assigned to Approver PM ${routing.approverPmName}.`
      });
    }

    const result = await reviewJoiningStatusChangeRequest(req, requestId, req.body || {});
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ request: result.request });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/holiday-calendar-defs
router.get('/holiday-calendar-defs', async (_req, res, next) => {
  try {
    const items = await listHolidayCalendarDefs({ includeAll: true });
    res.json(items);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /api/super-admin/holiday-calendar-defs
router.post('/holiday-calendar-defs', async (req, res, next) => {
  try {
    const created = await createHolidayCalendarDef({
      name: req.body?.name,
      states: req.body?.states,
      year: req.body?.year,
      items: req.body?.items
    });
    const imported = Array.isArray(req.body?.items) ? req.body.items.length : 0;
    await logOrgActivityFromReq(req, {
      action: 'HOLIDAY_CALENDAR_CREATED',
      entityType: 'holiday_calendar_defs',
      entityId: created.id,
      summary: imported
        ? `Created holiday calendar ${created.name} from CSV (${imported} date(s))`
        : `Created holiday calendar ${created.name}`,
      metadata: {
        calendar_id: created.id,
        states: req.body?.states ?? [],
        year: req.body?.year ?? null,
        imported_count: imported
      }
    });
    res.status(201).json(created);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, details: err.details });
    next(err);
  }
});

// GET /api/super-admin/holiday-calendars?year=&state=&calendar_id=
router.get('/holiday-calendars', async (req, res, next) => {
  try {
    const items = await listHolidayCalendars({
      calendarId: req.query.calendar_id ?? req.query.calendarId,
      state: req.query.state,
      year: req.query.year
    });
    res.json(items);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// GET /api/super-admin/holiday-calendars/template
router.get('/holiday-calendars/template', (_req, res) => {
  const csv = buildHolidayCalendarTemplateCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="holiday-calendar-template.csv"');
  return res.send(csv);
});

// PUT /api/super-admin/holiday-calendars — replace each (state, year) present in items
router.put('/holiday-calendars', async (req, res, next) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!rawItems) {
      return res.status(400).json({ error: 'items array is required' });
    }

    const calendarId = req.body?.calendar_id ?? req.body?.calendarId ?? req.query.calendar_id;
    const { items, replaced, calendar_id, is_default } = await replaceHolidayCalendars(rawItems, {
      calendarId
    });

    let sheetsRecalculated = 0;
    const recalcErrors = [];
    try {
      const clientIds = await findClientIdsForCalendarRecalc(calendar_id);
      const years = [...new Set((replaced ?? []).map((p) => p.year).filter(Boolean))];
      for (const year of years) {
        for (const clientId of clientIds) {
          const result = await recalculateAllAttendanceSheetsForClient(clientId, { year });
          sheetsRecalculated += Number(result?.sheets_recalculated) || 0;
        }
      }
    } catch (recalcErr) {
      recalcErrors.push(recalcErr?.message || String(recalcErr));
    }

    await logOrgActivityFromReq(req, {
      action: 'HOLIDAY_CALENDAR_UPDATED',
      entityType: 'holiday_calendars',
      entityId: calendar_id,
      summary: `Updated holiday calendar for ${replaced.length} state-year set(s) (${items.length} date(s))`,
      metadata: {
        calendar_id,
        is_default,
        replaced,
        item_count: items.length,
        sheets_recalculated: sheetsRecalculated
      }
    });

    res.json({
      items,
      replaced,
      calendar_id,
      is_default,
      sheets_recalculated: sheetsRecalculated,
      recalc_errors: recalcErrors
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message, details: err.details });
    }
    next(err);
  }
});

// GET /api/super-admin/leave-config-defs
router.get('/leave-config-defs', async (_req, res, next) => {
  try {
    const items = await listLeaveConfigDefs({ includeAll: true });
    res.json(items);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /api/super-admin/leave-config-defs
router.post('/leave-config-defs', async (req, res, next) => {
  try {
    const created = await createLeaveConfigDef({
      name: req.body?.name,
      states: req.body?.states,
      items: req.body?.items
    });
    const imported = Array.isArray(req.body?.items) ? req.body.items.length : 0;
    await logOrgActivityFromReq(req, {
      action: 'LEAVE_CONFIG_CREATED',
      entityType: 'leave_config_defs',
      entityId: created.id,
      summary: imported
        ? `Created leave configuration ${created.name} from CSV (${imported} rule(s))`
        : `Created leave configuration ${created.name}`,
      metadata: {
        config_id: created.id,
        states: req.body?.states ?? [],
        imported_count: imported
      }
    });
    res.status(201).json(created);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, details: err.details });
    next(err);
  }
});

// GET /api/super-admin/leave-config-rules?state=&config_id=&leave_type=
router.get('/leave-config-rules', async (req, res, next) => {
  try {
    const items = await listLeaveConfigRules({
      configId: req.query.config_id ?? req.query.configId,
      state: req.query.state,
      leaveType: req.query.leave_type ?? req.query.leaveType
    });
    res.json(items);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// GET /api/super-admin/leave-config-rules/template
router.get('/leave-config-rules/template', (_req, res) => {
  const csv = buildLeaveConfigTemplateCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="leave-config-template.csv"');
  return res.send(csv);
});

// PUT /api/super-admin/leave-config-rules — replace each (state, leave_type) present in items
router.put('/leave-config-rules', async (req, res, next) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!rawItems) {
      return res.status(400).json({ error: 'items array is required' });
    }

    const configId = req.body?.config_id ?? req.body?.configId ?? req.query.config_id;
    const { items, replaced, config_id, is_default } = await replaceLeaveConfigRules(rawItems, {
      configId
    });

    let sheetsRecalculated = 0;
    const recalcErrors = [];
    try {
      const clientIds = await findClientIdsForLeaveConfigRecalc(config_id);
      for (const clientId of clientIds) {
        const result = await recalculateAllAttendanceSheetsForClient(clientId);
        sheetsRecalculated += Number(result?.sheets_recalculated) || 0;
      }
    } catch (recalcErr) {
      recalcErrors.push(recalcErr?.message || String(recalcErr));
    }

    await logOrgActivityFromReq(req, {
      action: 'LEAVE_CONFIG_UPDATED',
      entityType: 'leave_config_rules',
      entityId: config_id,
      summary: `Updated leave configuration for ${replaced.length} state-type rule(s)`,
      metadata: {
        config_id,
        is_default,
        replaced,
        item_count: items.length,
        sheets_recalculated: sheetsRecalculated
      }
    });

    res.json({
      items,
      replaced,
      config_id,
      is_default,
      sheets_recalculated: sheetsRecalculated,
      recalc_errors: recalcErrors
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message, details: err.details });
    }
    next(err);
  }
});

// ---------- Offer letter templates ----------

const OFFER_TEMPLATE_MAX_BYTES = 5 * 1024 * 1024;
const offerTemplateUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: OFFER_TEMPLATE_MAX_BYTES }
});

function handleOfferTemplateUpload(req, res, next) {
  offerTemplateUpload.single('file')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Template must be 5 MB or smaller' });
    if (err) return next(err);
    return next();
  });
}

async function loadOfferTemplate(id) {
  const { data, error } = await supabaseAdmin.from('offer_letter_templates').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ?? null;
}

async function downloadOfferTemplate(row) {
  const { data, error } = await supabaseAdmin.storage.from(OFFER_LETTER_BUCKET).download(row.docx_path);
  if (error || !data) throw new Error(`Could not read template v${row.version}`);
  return Buffer.from(await data.arrayBuffer());
}

router.get('/offer-letter-templates', async (_req, res, next) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('offer_letter_templates')
      .select('id, version, is_active, placeholders, original_filename, uploaded_by, uploaded_at, activated_at')
      .order('version', { ascending: false });
    if (error) throw error;
    const userIds = [...new Set((data ?? []).map((t) => t.uploaded_by).filter(Boolean))];
    let names = new Map();
    if (userIds.length) {
      const { data: users, error: uErr } = await supabaseAdmin.from('users').select('id, name').in('id', userIds);
      if (uErr) throw uErr;
      names = new Map((users ?? []).map((u) => [u.id, u.name ?? null]));
    }
    res.json({
      templates: (data ?? []).map((t) => ({ ...t, uploaded_by_name: t.uploaded_by ? names.get(t.uploaded_by) ?? null : null })),
      placeholders: OFFER_LETTER_PLACEHOLDERS
    });
  } catch (err) {
    next(err);
  }
});

router.post('/offer-letter-templates', handleOfferTemplateUpload, async (req, res, next) => {
  try {
    const file = req.file;
    const name = String(file?.originalname ?? '');
    if (!file || !/\.docx$/i.test(name)) {
      return res.status(400).json({ error: 'Upload a .docx file' });
    }
    let placeholders;
    try {
      placeholders = await scanTemplatePlaceholders(file.buffer);
    } catch {
      return res.status(400).json({ error: 'Could not read this file as a Word (.docx) document' });
    }
    const check = validateTemplatePlaceholders(placeholders);
    if (!check.ok) {
      const parts = [];
      if (check.unknown.length) parts.push(`Unknown placeholders: ${check.unknown.map((n) => `{{${n}}}`).join(', ')}`);
      if (check.missingRequired.length) parts.push(`Missing required placeholders: ${check.missingRequired.map((n) => `{{${n}}}`).join(', ')}`);
      return res.status(422).json({ error: parts.join('. '), details: { unknown: check.unknown, missingRequired: check.missingRequired } });
    }
    const { data: latest, error: latestErr } = await supabaseAdmin
      .from('offer_letter_templates')
      .select('version')
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestErr) throw latestErr;
    const version = (latest?.version ?? 0) + 1;
    const path = templateObjectPath(version);
    const { error: upErr } = await supabaseAdmin.storage
      .from(OFFER_LETTER_BUCKET)
      .upload(path, file.buffer, { contentType: DOCX_MIME, upsert: false });
    if (upErr) throw upErr;
    const { data: row, error: insErr } = await supabaseAdmin
      .from('offer_letter_templates')
      .insert({
        version,
        docx_path: path,
        placeholders,
        original_filename: name,
        is_active: false,
        uploaded_by: req.user.id
      })
      .select('id, version, is_active, placeholders, original_filename, uploaded_at')
      .single();
    if (insErr) {
      await supabaseAdmin.storage.from(OFFER_LETTER_BUCKET).remove([path]);
      if (insErr.code === '23505') return res.status(409).json({ error: 'Another template was uploaded at the same time — try again' });
      throw insErr;
    }
    await logOrgActivityFromReq(req, {
      action: 'OFFER_LETTER_TEMPLATE_UPLOADED',
      entityType: 'offer_letter_templates',
      entityId: row.id,
      summary: `Uploaded offer letter template v${version}`,
      metadata: { version, original_filename: name, placeholders }
    });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

router.get('/offer-letter-templates/:id/preview', async (req, res, next) => {
  try {
    const row = await loadOfferTemplate(req.params.id);
    if (!row) return res.status(404).json({ error: 'Template not found' });
    const docx = await downloadOfferTemplate(row);
    const pdf = await docxToPdf(await fillTemplate(docx, SAMPLE_OFFER_LETTER_VALUES));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="offer-letter-v${row.version}-preview.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  } catch (err) {
    if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
    next(err);
  }
});

router.post('/offer-letter-templates/:id/activate', async (req, res, next) => {
  try {
    const row = await loadOfferTemplate(req.params.id);
    if (!row) return res.status(404).json({ error: 'Template not found' });
    if (!row.is_active) {
      const { error: offErr } = await supabaseAdmin
        .from('offer_letter_templates')
        .update({ is_active: false })
        .eq('is_active', true);
      if (offErr) throw offErr;
      const { error: onErr } = await supabaseAdmin
        .from('offer_letter_templates')
        .update({ is_active: true, activated_by: req.user.id, activated_at: new Date().toISOString() })
        .eq('id', row.id);
      if (onErr) throw onErr;
      await logOrgActivityFromReq(req, {
        action: 'OFFER_LETTER_TEMPLATE_ACTIVATED',
        entityType: 'offer_letter_templates',
        entityId: row.id,
        summary: `Activated offer letter template v${row.version}`,
        metadata: { version: row.version }
      });
    }
    res.json({ ok: true, id: row.id, version: row.version });
  } catch (err) {
    next(err);
  }
});

router.get('/offer-letter-templates/:id/download', async (req, res, next) => {
  try {
    const row = await loadOfferTemplate(req.params.id);
    if (!row) return res.status(404).json({ error: 'Template not found' });
    const docx = await downloadOfferTemplate(row);
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="offer-letter-v${row.version}.docx"`);
    res.send(docx);
  } catch (err) {
    next(err);
  }
});

export default router;
