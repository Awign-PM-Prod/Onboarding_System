import { Router } from 'express';
import multer from 'multer';
import { supabaseAdmin } from '../supabase.js';
import {
  fetchClientPolicyBundle,
  upsertClientPolicyBundle,
  insertClientPolicyVersion,
  ensureBaselinePolicyVersion,
  monthYmToDate,
  validateAttendancePolicyPayload,
  validateHolidaysPayload,
  validateLeaveAllowancesPayload,
  normalizeHolidaySource,
  normalizeLeaveSource,
  applyHolidayCalendarPayload,
  applyLeaveConfigPayload,
  validateLeaveConfigRulesPayload
} from '../utils/clientPolicy.js';
import { normalizeAttendancePolicy } from '../utils/clientPolicyCore.js';
import { recalculateAllAttendanceSheetsForClient } from '../utils/attendanceRecalc.js';
import {
  diffClientCoreFields,
  diffClientPolicyBundles,
  summarizePolicyChanges
} from '../utils/clientPolicyDiff.js';
import { buildClientTemplateCsv, buildClientExportCsv, csvRowToClientPayload, parseClientCsvText } from '../utils/clientCsv.js';
import { logOrgActivityFromReq } from '../utils/orgActivityLog.js';
import {
  designationNameOf,
  normalizeSkillLevel,
  normalizedDesignationRows,
  parseClientCushion
} from '../utils/wageConfig.js';
import { canAccessClientAsLead, isSuperAdminRole, leadClientScope, loadUserRole } from '../utils/roleAccess.js';
import { fetchAllRowsByIds, fetchDashboardEmployees } from '../utils/supabasePaginate.js';
import { CLIENT_TYPES, normalizeClientType } from '../utils/clientType.js';
import {
  assertValidApproverPm,
  assertValidProgramManagers,
  attachProgramManagersToClient,
  fetchProgramManagersByClientIds,
  parseApproverPmId,
  parseProgramManagerIds,
  syncClientProgramManagers
} from '../utils/clientProgramManagers.js';
import { getPendingInviteUserIdSet } from '../utils/staffInvite.js';
import {
  allocateClientsToPayrollLead,
  fetchPayrollLeadsByClientIds,
  listClientIdsForPayrollLead
} from '../utils/clientPayrollLeads.js';
import { canActAsLead, payrollLeadNames } from '../utils/payrollLeadAllocationCore.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

async function assertLeadClientAccess(req, clientId, { select = 'id, created_by' } = {}) {
  const user = await loadUserRole(req.user.id);
  if (!user) return { ok: false, status: 403, error: 'User profile not found' };
  req.user.role = user.role;
  req.user.name = user.name ?? null;

  const { data: existing, error } = await supabaseAdmin
    .from('clients')
    .select(select)
    .eq('id', clientId)
    .maybeSingle();
  if (error) throw error;
  if (!existing || !(await canAccessClientAsLead(user, existing.id))) {
    return { ok: false, status: 404, error: 'Client not found' };
  }
  return { ok: true, client: existing, user };
}

async function savePolicyWithAudit(clientId, body, actor, { extraChanges = [] } = {}) {
  const beforeBundle = await fetchClientPolicyBundle(clientId);
  const savedPolicy = await upsertClientPolicyBundle(clientId, body);
  const afterBundle = await fetchClientPolicyBundle(clientId);

  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const effectiveFromMonth = body.effective_from_month ?? body.effectiveFromMonth ?? defaultMonth;
  const effectiveMonthDate = monthYmToDate(effectiveFromMonth);
  if (!effectiveMonthDate) {
    const err = new Error('effective_from_month must be YYYY-MM');
    err.status = 400;
    throw err;
  }

  await ensureBaselinePolicyVersion(clientId);
  await insertClientPolicyVersion(clientId, effectiveMonthDate, afterBundle, actor?.userId ?? null);

  const policyChanges = diffClientPolicyBundles(beforeBundle, afterBundle);
  const allChanges = [...(extraChanges ?? []), ...policyChanges];
  const effectiveLabel = String(effectiveFromMonth).slice(0, 7);
  const message = summarizePolicyChanges(
    allChanges,
    policyChanges.length ? effectiveLabel : null
  );

  if (allChanges.length) {
    try {
      await supabaseAdmin.from('client_policy_change_logs').insert({
        client_id: clientId,
        actor_user_id: actor?.userId ?? null,
        actor_role: actor?.role ?? null,
        changes_json: allChanges,
        message
      });
    } catch (logErr) {
      console.warn('[clients] policy change log insert skipped:', logErr?.message || logErr);
    }
  }

  return { savedPolicy, policyChanges: allChanges, afterBundle, effectiveFromMonth: effectiveLabel };
}

function mergeSavedPolicyResponse(full, savedPolicy) {
  return {
    ...full,
    attendance_policy: normalizeAttendancePolicy({
      ...(full.attendance_policy ?? {}),
      ...savedPolicy
    })
  };
}

const router = Router();

function emptyDashboardCounts() {
  return {
    clients: 0,
    employees: 0,
    onboarding_activations: 0,
    employees_submitted: 0,
    submission_pending: 0,
    awaiting_pm: 0,
    pm_approved: 0,
    pm_rejected: 0,
    pm_correction_requested: 0,
    awaiting_pl: 0,
    payroll_approved: 0,
    payroll_rejected: 0,
    total_onboarded: 0,
    total_dropout: 0,
    active_employees: 0
  };
}

function applyDashboardCounts(target, employeeRow, formRow) {
  const submissionStatus = String(formRow?.submission_status ?? '').trim();
  const reviewStatus = String(formRow?.review_status ?? '').trim();
  const payrollReviewStatus = String(formRow?.payroll_review_status ?? '').trim();

  if (employeeRow?.onboarding_initiated) target.onboarding_activations += 1;
  if (submissionStatus === 'Submitted') target.employees_submitted += 1;
  else if (employeeRow?.onboarding_initiated) target.submission_pending += 1;

  if (reviewStatus === 'APPROVED') target.pm_approved += 1;
  if (reviewStatus === 'REJECTED') target.pm_rejected += 1;
  if (reviewStatus === 'CORRECTION_REQUESTED') target.pm_correction_requested += 1;
  if (payrollReviewStatus === 'PAYROLL_APPROVED') {
    target.payroll_approved += 1;
    target.total_onboarded += 1;
    const js = String(employeeRow?.joining_status ?? '').trim();
    if (js === 'NOT_JOINED' || js === 'JOINED_ABSCONDED') {
      target.total_dropout += 1;
    }
  }
  if (payrollReviewStatus === 'PAYROLL_REJECTED') target.payroll_rejected += 1;
}

function finalizeDashboardTotals(target) {
  target.awaiting_pm = Math.max(
    0,
    (target.employees_submitted || 0) -
      (target.pm_approved || 0) -
      (target.pm_rejected || 0) -
      (target.pm_correction_requested || 0)
  );
  target.awaiting_pl = Math.max(
    0,
    (target.pm_approved || 0) - (target.payroll_approved || 0) - (target.payroll_rejected || 0)
  );
  target.active_employees = Math.max(0, (target.total_onboarded || 0) - (target.total_dropout || 0));
}

function parseOpenEnded(body) {
  if (typeof body.open_ended_contract === 'boolean') return body.open_ended_contract;
  const raw = String(body.open_ended_contract ?? '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === '') return false;
  return null;
}

function validateClientPayload(body) {
  const errors = {};
  const required = [
    'client_name',
    'contract_code',
    'contract_start_date',
    'entity',
    'state'
  ];
  for (const key of required) {
    if (body[key] === undefined || body[key] === null || String(body[key]).trim() === '') {
      errors[key] = 'required';
    }
  }
  const pmIds = parseProgramManagerIds(body);
  if (!pmIds.length) {
    errors.program_manager_ids = 'required';
  }
  const openEnded = parseOpenEnded(body);
  if (openEnded === null) {
    errors.open_ended_contract = 'must be boolean';
  }
  if (typeof body.insurance_applicable !== 'boolean') {
    errors.insurance_applicable = 'must be boolean';
  }
  if (typeof body.require_license_upload !== 'boolean') {
    errors.require_license_upload = 'must be boolean';
  }
  if (body.gratuity_applicable !== undefined && body.gratuity_applicable !== null
      && typeof body.gratuity_applicable !== 'boolean') {
    errors.gratuity_applicable = 'must be boolean';
  }
  if (normalizeClientType(body.client_type) === undefined) {
    errors.client_type = `must be one of ${CLIENT_TYPES.join(', ')}`;
  }
  if (typeof body.require_qualification_certificate_upload !== 'boolean') {
    errors.require_qualification_certificate_upload = 'must be boolean';
  }
  if (body.zone_dependency !== undefined && body.zone_dependency !== null
      && typeof body.zone_dependency !== 'boolean') {
    errors.zone_dependency = 'must be boolean';
  }
  const cushionParsed = parseClientCushion(body);
  if (cushionParsed.error) {
    errors.cushion_value = cushionParsed.error;
  }
  if (body.insurance_applicable === true) {
    if (!body.insurance_name || !String(body.insurance_name).trim()) {
      errors.insurance_name = 'required when insurance is applicable';
    }
    const amount = body.insurance_amount;
    if (amount === undefined || amount === null || amount === '') {
      errors.insurance_amount = 'required when insurance is applicable';
    } else {
      const n = Number(amount);
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
        errors.insurance_amount = 'must be a non-negative whole number (no decimals)';
      }
    }
  }
  if (openEnded === true) {
    if (body.contract_end_date) {
      errors.contract_end_date = 'must be empty when contract is open-ended';
    }
  } else if (openEnded === false) {
    if (!body.contract_end_date) {
      errors.contract_end_date = 'required';
    } else if (body.contract_start_date
        && new Date(body.contract_end_date) < new Date(body.contract_start_date)) {
      errors.contract_end_date = 'must be on or after contract_start_date';
    }
  }
  let designationNames = [];
  if (!Array.isArray(body.designations)) {
    errors.designations = 'must be an array of designations with skill_level';
  } else {
    let skillError = false;
    for (const d of body.designations) {
      const name = designationNameOf(d);
      if (!name) continue;
      if (d && typeof d === 'object' && d.skill_level != null && String(d.skill_level).trim() !== '') {
        if (normalizeSkillLevel(d.skill_level) === undefined) {
          errors.designations = 'skill_level must be SKILLED, SEMI_SKILLED, or UNSKILLED';
          skillError = true;
          break;
        }
      }
    }
    if (!skillError) {
      const rows = normalizedDesignationRows(body.designations);
      if (rows.length === 0) {
        errors.designations = 'at least one designation required';
      } else {
        designationNames = rows.map((r) => r.name);
      }
    }
  }

  validateAttendancePolicyPayload(body.attendance_policy, errors);
  if (designationNames.length) {
    validateLeaveAllowancesPayload(body.leave_allowances, designationNames, errors);
  }
  applyHolidayCalendarPayload(body);
  if (body.holiday_calendar_id || body.create_holiday_calendar) {
    validateHolidaysPayload(body.holidays ?? [], errors);
  }
  applyLeaveConfigPayload(body);
  if (body.leave_config_id || body.create_leave_config) {
    validateLeaveConfigRulesPayload(body.leave_rules ?? [], errors);
  }

  return errors;
}

function buildClientCorePayload(body, { includeCreatedBy = false, createdBy, programManagerIds, approverPmId } = {}) {
  const openEnded = parseOpenEnded(body) === true;
  const pmIds = programManagerIds ?? parseProgramManagerIds(body);
  const payload = {
    client_name: String(body.client_name).trim(),
    contract_code: String(body.contract_code).trim(),
    entity: String(body.entity).trim(),
    state: String(body.state).trim(),
    contract_start_date: body.contract_start_date,
    contract_end_date: openEnded ? null : body.contract_end_date,
    open_ended_contract: openEnded,
    program_manager_id: pmIds[0],
    approver_pm_id: approverPmId !== undefined ? approverPmId : parseApproverPmId(body),
    client_type: normalizeClientType(body.client_type),
    insurance_applicable: body.insurance_applicable,
    insurance_name: body.insurance_applicable ? String(body.insurance_name).trim() : null,
    insurance_amount: body.insurance_applicable
      ? Math.round(Number(body.insurance_amount))
      : null,
    require_license_upload: body.require_license_upload,
    require_qualification_certificate_upload: body.require_qualification_certificate_upload,
    zone_dependency: body.zone_dependency === true
  };
  const cushion = parseClientCushion(body);
  if (!cushion.error) {
    payload.cushion_type = cushion.cushion_type;
    payload.cushion_value = cushion.cushion_value;
  }
  // Only written when sent, so partial client updates (e.g. policy page) keep the stored value.
  if (typeof body.gratuity_applicable === 'boolean') {
    payload.gratuity_applicable = body.gratuity_applicable;
  }
  if (includeCreatedBy) payload.created_by = createdBy;
  return payload;
}

async function createClientRecord(body, creator) {
  const pmIds = parseProgramManagerIds(body);
  const approverPmId = parseApproverPmId(body);
  const insertPayload = buildClientCorePayload(body, {
    includeCreatedBy: true,
    createdBy: creator.id,
    programManagerIds: pmIds,
    approverPmId
  });

  const { data: created, error: insertErr } = await supabaseAdmin
    .from('clients')
    .insert(insertPayload)
    .select()
    .single();
  if (insertErr) throw insertErr;

  try {
    await syncClientProgramManagers(created.id, pmIds);
    // A Payroll Lead's new client is theirs; a Super Admin's stays unallocated until they pick a lead.
    if (creator.role === 'PAYROLL_LEAD') {
      await allocateClientsToPayrollLead(creator.id, [created.id], creator.id);
    }
  } catch (pmSyncErr) {
    await supabaseAdmin.from('clients').delete().eq('id', created.id);
    throw pmSyncErr;
  }

  const designations = normalizedDesignationRows(body.designations);
  if (designations.length) {
    const rows = designations.map((d) => ({
      client_id: created.id,
      name: d.name,
      skill_level: d.skill_level
    }));
    const { error: desigErr } = await supabaseAdmin.from('designations').insert(rows);
    if (desigErr) {
      await supabaseAdmin.from('clients').delete().eq('id', created.id);
      throw desigErr;
    }
  }

  try {
    await upsertClientPolicyBundle(created.id, body);
    await ensureBaselinePolicyVersion(created.id);
  } catch (policyErr) {
    await supabaseAdmin.from('clients').delete().eq('id', created.id);
    throw policyErr;
  }

  return fetchClientWithRelations(created.id);
}

async function syncClientDesignations(clientId, designationRows) {
  const { error: delErr } = await supabaseAdmin
    .from('designations')
    .delete()
    .eq('client_id', clientId);
  if (delErr) throw delErr;
  if (!designationRows.length) return;
  const rows = designationRows.map((d) => ({
    client_id: clientId,
    name: d.name,
    skill_level: d.skill_level
  }));
  const { error: insErr } = await supabaseAdmin.from('designations').insert(rows);
  if (insErr) throw insErr;
}

async function fetchClientWithRelations(clientId) {
  const { data: client, error: clientErr } = await supabaseAdmin
    .from('clients')
    .select(
      '*, program_manager:program_manager_id(id, name, email), approver_pm:approver_pm_id(id, name, email)'
    )
    .eq('id', clientId)
    .single();
  if (clientErr) throw clientErr;

  const managersByClient = await fetchProgramManagersByClientIds([clientId]);
  const managers = managersByClient.get(clientId) ?? [];

  const { data: designations, error: desigErr } = await supabaseAdmin
    .from('designations')
    .select('name, skill_level')
    .eq('client_id', clientId)
    .order('created_at', { ascending: true });
  if (desigErr) throw desigErr;

  const { data: employeeDesigs, error: empDesigErr } = await supabaseAdmin
    .from('employees')
    .select('designation')
    .eq('client_id', clientId)
    .not('designation', 'is', null);
  if (empDesigErr) throw empDesigErr;

  // Attendance rows carry designation snapshots from CSV import, which may not
  // exist on the employees table — include them so leave allowances can be
  // configured for every designation that appears in attendance.
  const { data: clientSheets, error: sheetsErr } = await supabaseAdmin
    .from('attendance_sheets')
    .select('id')
    .eq('client_id', clientId);
  if (sheetsErr) throw sheetsErr;

  let attendanceRowDesigs = [];
  if (clientSheets?.length) {
    const { data: rowDesigs, error: rowDesigErr } = await supabaseAdmin
      .from('attendance_rows')
      .select('designation')
      .in('sheet_id', clientSheets.map((s) => s.id))
      .not('designation', 'is', null);
    if (rowDesigErr) throw rowDesigErr;
    attendanceRowDesigs = rowDesigs ?? [];
  }

  const employeeDesignations = [];
  const seenEmpDesig = new Set();
  for (const row of [...(employeeDesigs ?? []), ...attendanceRowDesigs]) {
    const name = String(row.designation ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase().replace(/\s+/g, '');
    if (seenEmpDesig.has(key)) continue;
    seenEmpDesig.add(key);
    employeeDesignations.push(name);
  }
  employeeDesignations.sort((a, b) => a.localeCompare(b));

  const policyBundle = await fetchClientPolicyBundle(clientId);

  const withPms = attachProgramManagersToClient(client, managers);
  return {
    ...withPms,
    approver_pm_id: client.approver_pm_id ?? null,
    approver_pm: client.approver_pm ?? null,
    approver_pm_name: client.approver_pm?.name ?? null,
    designations: (designations ?? []).map((d) => ({
      name: d.name,
      skill_level: d.skill_level || 'UNSKILLED'
    })),
    employee_designations: employeeDesignations,
    ...policyBundle
  };
}

router.get('/', async (req, res, next) => {
  try {
    const user = await loadUserRole(req.user.id);
    if (!user) return res.status(403).json({ error: 'User profile not found' });
    if (user.role !== 'PAYROLL_LEAD' && !isSuperAdminRole(user.role)) {
      return res.status(403).json({ error: 'Forbidden: requires role PAYROLL_LEAD or SUPER_ADMIN' });
    }
    req.user.role = user.role;

    // A Payroll Lead sees only the clients allocated to them.
    const scope = await leadClientScope(user);
    if (scope && scope.length === 0) return res.json([]);
    let listQuery = supabaseAdmin
      .from('clients')
      .select(
        '*, program_manager:program_manager_id(id, name, email), approver_pm:approver_pm_id(id, name, email)'
      )
      .order('created_at', { ascending: false });
    if (scope) listQuery = listQuery.in('id', scope);
    const { data: clients, error } = await listQuery;
    if (error) throw error;

    if (clients.length === 0) return res.json([]);

    const ids = clients.map(c => c.id);
    const { data: desigs, error: desigErr } = await supabaseAdmin
      .from('designations')
      .select('client_id, name, skill_level')
      .in('client_id', ids);
    if (desigErr) throw desigErr;

    const byClient = new Map();
    for (const d of desigs) {
      if (!byClient.has(d.client_id)) byClient.set(d.client_id, []);
      byClient.get(d.client_id).push({
        name: d.name,
        skill_level: d.skill_level || 'UNSKILLED'
      });
    }

    const policyBundles = await Promise.all(
      ids.map((id) => fetchClientPolicyBundle(id))
    );
    const policyByClient = new Map(ids.map((id, i) => [id, policyBundles[i]]));
    const [managersByClient, leadsByClient] = await Promise.all([
      fetchProgramManagersByClientIds(ids),
      fetchPayrollLeadsByClientIds(ids)
    ]);

    res.json(clients.map(c => ({
      ...attachProgramManagersToClient(c, managersByClient.get(c.id) ?? []),
      payroll_leads: leadsByClient.get(c.id),
      payroll_lead_name: payrollLeadNames(leadsByClient.get(c.id)),
      can_act_as_lead: canActAsLead(user, leadsByClient.get(c.id).map((l) => l.id)),
      approver_pm_id: c.approver_pm_id ?? null,
      approver_pm: c.approver_pm ?? null,
      approver_pm_name: c.approver_pm?.name ?? null,
      designations: byClient.get(c.id) ?? [],
      ...policyByClient.get(c.id)
    })));
  } catch (err) {
    next(err);
  }
});

// GET /api/clients/dashboard-stats
// Optional query: from, to (YYYY-MM-DD) — scopes to employees created in that inclusive range.
// Optional query: client_id — restrict stats to a single accessible client.
router.get('/dashboard-stats', async (req, res, next) => {
  try {
    const user = await loadUserRole(req.user.id);
    if (!user) return res.status(403).json({ error: 'User profile not found' });
    if (user.role !== 'PAYROLL_LEAD' && !isSuperAdminRole(user.role)) {
      return res.status(403).json({ error: 'Forbidden: requires role PAYROLL_LEAD or SUPER_ADMIN' });
    }
    req.user.role = user.role;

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
      .select('id, client_name, contract_code')
      .order('client_name', { ascending: true });
    if (filterClientId) {
      clientsQuery = clientsQuery.eq('id', filterClientId);
    }
    const { data: clients, error: cErr } = await clientsQuery;
    if (cErr) throw cErr;

    // Payroll Leads see numbers for the clients allocated to them.
    const allocatedIds =
      user.role === 'PAYROLL_LEAD' ? new Set(await listClientIdsForPayrollLead(user.id)) : null;
    const clientRows = (clients ?? []).filter((c) => !allocatedIds || allocatedIds.has(c.id));
    if (clientRows.length === 0) {
      return res.json({ totals: emptyDashboardCounts(), clients: [] });
    }

    const clientIds = clientRows.map((c) => c.id);
    const clientIdSet = new Set(clientIds);

    const employeeRows = (
      await fetchDashboardEmployees({
        select: 'id, client_id, onboarding_initiated, joining_status, created_at',
        clientIds,
        dateFiltered,
        fromRaw,
        toRaw,
        filterClientId
      })
    ).filter((e) => clientIdSet.has(e.client_id));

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
          ...emptyDashboardCounts(),
          client_id: c.id,
          client_name: c.client_name,
          contract_code: c.contract_code,
          employee_count: 0
        }
      ])
    );
    const totals = emptyDashboardCounts();
    for (const employee of employeeRows) {
      const current = byClient.get(employee.client_id);
      if (!current) continue;
      clientsWithEmployees.add(employee.client_id);
      current.employee_count += 1;
      const form = formMap.get(employee.id);
      applyDashboardCounts(current, employee, form);
      applyDashboardCounts(totals, employee, form);
    }

    for (const row of byClient.values()) finalizeDashboardTotals(row);
    finalizeDashboardTotals(totals);
    totals.clients = dateFiltered ? clientsWithEmployees.size : clientRows.length;
    totals.employees = employeeRows.length;

    const resultClients = dateFiltered
      ? clientRows.filter((c) => clientsWithEmployees.has(c.id)).map((c) => byClient.get(c.id))
      : clientRows.map((c) => byClient.get(c.id));

    return res.json({
      totals,
      clients: resultClients
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const user = await loadUserRole(req.user.id);
    if (!user || (user.role !== 'PAYROLL_LEAD' && !isSuperAdminRole(user.role))) {
      return res.status(403).json({ error: 'Forbidden: requires role PAYROLL_LEAD or SUPER_ADMIN' });
    }
    req.user.role = user.role;

    const errors = validateClientPayload(req.body || {});
    if (Object.keys(errors).length) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    const pmIds = parseProgramManagerIds(req.body || {});
    const pmCheck = await assertValidProgramManagers(pmIds);
    if (!pmCheck.ok) {
      return res.status(400).json({ error: pmCheck.error });
    }
    const approverPmId = parseApproverPmId(req.body || {});
    const approverCheck = await assertValidApproverPm(approverPmId);
    if (!approverCheck.ok) {
      return res.status(400).json({ error: approverCheck.error });
    }

    const full = await createClientRecord(
      {
        ...req.body,
        program_manager_ids: pmIds,
        program_manager_id: pmIds[0],
        approver_pm_id: approverCheck.id
      },
      user
    );
    await logOrgActivityFromReq(req, {
      action: 'CLIENT_CREATED',
      entityType: 'client',
      entityId: full.id,
      clientId: full.id,
      summary: `Created client ${full.client_name || full.contract_code || full.id}`
    });
    res.status(201).json(full);
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'contract_code already exists' });
    }
    next(err);
  }
});

router.post('/import', upload.single('file'), async (req, res, next) => {
  try {
    const user = await loadUserRole(req.user.id);
    if (!user || (user.role !== 'PAYROLL_LEAD' && !isSuperAdminRole(user.role))) {
      return res.status(403).json({ error: 'Forbidden: requires role PAYROLL_LEAD or SUPER_ADMIN' });
    }
    req.user.role = user.role;

    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'CSV file is required.' });
    }
    const text = req.file.buffer.toString('utf8');
    let rows;
    try {
      rows = parseClientCsvText(text);
    } catch (parseErr) {
      return res.status(400).json({ error: parseErr.message || 'Could not parse CSV.' });
    }
    if (!rows.length) {
      return res.status(400).json({ error: 'CSV has no data rows.' });
    }

    const emails = [...new Set(
      rows
        .flatMap((r) => {
          const raw = String(r.program_manager_email ?? '').trim().toLowerCase();
          const approver = String(r.approver_pm_email ?? '').trim().toLowerCase();
          const fromPm = raw ? raw.split(/[;,]/).map((e) => e.trim()).filter(Boolean) : [];
          return approver ? [...fromPm, approver] : fromPm;
        })
    )];
    const pmByEmail = new Map();
    if (emails.length) {
      const { data: pms, error: pmErr } = await supabaseAdmin
        .from('users')
        .select('id, email, role')
        .eq('role', 'PROGRAM_MANAGER')
        .is('access_revoked_at', null);
      if (pmErr) throw pmErr;
      const pending = await getPendingInviteUserIdSet((pms ?? []).map((pm) => pm.id));
      for (const pm of pms ?? []) {
        if (pending.has(pm.id)) continue;
        const key = String(pm.email ?? '').trim().toLowerCase();
        if (key && emails.includes(key)) pmByEmail.set(key, pm);
      }
    }

    let created = 0;
    let skipped = 0;
    const errors = [];
    const createdClients = [];

    for (let i = 0; i < rows.length; i += 1) {
      const rowNumber = i + 2; // header is row 1
      try {
        const payload = csvRowToClientPayload(rows[i]);
        const pmEmails = payload.program_manager_emails?.length
          ? payload.program_manager_emails
          : (payload.program_manager_email ? [payload.program_manager_email] : []);
        if (!pmEmails.length) {
          errors.push({ row: rowNumber, error: 'program_manager_email is required' });
          skipped += 1;
          continue;
        }
        const resolvedPms = [];
        let unknownEmail = null;
        for (const email of pmEmails) {
          const pm = pmByEmail.get(email);
          if (!pm) {
            unknownEmail = email;
            break;
          }
          resolvedPms.push(pm);
        }
        if (unknownEmail) {
          errors.push({
            row: rowNumber,
            error: `Unknown program manager email: ${unknownEmail}`
          });
          skipped += 1;
          continue;
        }
        const pmIds = [...new Set(resolvedPms.map((pm) => pm.id))];
        let approverPmId = null;
        if (payload.approver_pm_email) {
          const approverPm = pmByEmail.get(payload.approver_pm_email);
          if (!approverPm) {
            errors.push({
              row: rowNumber,
              error: `Unknown approver PM email: ${payload.approver_pm_email}`
            });
            skipped += 1;
            continue;
          }
          approverPmId = approverPm.id;
        }
        const body = {
          ...payload,
          program_manager_ids: pmIds,
          program_manager_id: pmIds[0],
          approver_pm_id: approverPmId
        };
        const validationErrors = validateClientPayload(body);
        if (Object.keys(validationErrors).length) {
          errors.push({ row: rowNumber, error: 'Validation failed', details: validationErrors });
          skipped += 1;
          continue;
        }
        const full = await createClientRecord(body, user);
        created += 1;
        createdClients.push({
          id: full.id,
          client_name: full.client_name,
          contract_code: full.contract_code
        });
      } catch (rowErr) {
        if (rowErr?.code === '23505') {
          errors.push({ row: rowNumber, error: 'contract_code already exists' });
        } else {
          errors.push({ row: rowNumber, error: rowErr.message || 'Failed to create client' });
        }
        skipped += 1;
      }
    }

    return res.json({
      created,
      skipped,
      total: rows.length,
      errors,
      clients: createdClients
    });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;

    const access = await assertLeadClientAccess(req, id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    const errors = validateClientPayload(req.body || {});
    if (Object.keys(errors).length) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    const pmIds = parseProgramManagerIds(req.body || {});
    const pmCheck = await assertValidProgramManagers(pmIds);
    if (!pmCheck.ok) {
      return res.status(400).json({ error: pmCheck.error });
    }
    const approverPmId = parseApproverPmId(req.body || {});
    const approverCheck = await assertValidApproverPm(approverPmId);
    if (!approverCheck.ok) {
      return res.status(400).json({ error: approverCheck.error });
    }

    const beforeClient = await fetchClientWithRelations(id);
    const updatePayload = buildClientCorePayload(req.body, {
      programManagerIds: pmIds,
      approverPmId: approverCheck.id
    });
    const designations = normalizedDesignationRows(req.body.designations);
    const pmNames = pmCheck.users.map((u) => u.name).filter(Boolean).join(', ');
    const coreChanges = diffClientCoreFields(beforeClient, {
      ...updatePayload,
      program_manager_name: pmNames,
      program_manager_ids: pmIds,
      approver_pm_name: approverCheck.user?.name ?? null,
      designations
    });

    const { error: updateErr } = await supabaseAdmin
      .from('clients')
      .update(updatePayload)
      .eq('id', id);
    if (updateErr) {
      if (updateErr.code === '23505') {
        return res.status(409).json({ error: 'contract_code already exists' });
      }
      throw updateErr;
    }

    await syncClientProgramManagers(id, pmIds);
    await syncClientDesignations(id, designations);

    const { savedPolicy, policyChanges, effectiveFromMonth } = await savePolicyWithAudit(
      id,
      req.body,
      {
        userId: req.user.id,
        role: req.user.role || 'PAYROLL_LEAD'
      },
      { extraChanges: coreChanges }
    );

    let attendanceRecalc = { sheets_recalculated: 0, sheet_ids: [], recalc_error: null };
    try {
      attendanceRecalc = await recalculateAllAttendanceSheetsForClient(id, {
        fromMonthYm: effectiveFromMonth
      });
    } catch (recalcErr) {
      console.error('[clients] attendance recalc after policy save failed:', recalcErr?.message || recalcErr);
      attendanceRecalc = {
        sheets_recalculated: 0,
        sheet_ids: [],
        recalc_error: recalcErr?.message || String(recalcErr)
      };
    }

    const full = mergeSavedPolicyResponse(await fetchClientWithRelations(id), savedPolicy);
    const clientUpdateChanges = Array.isArray(policyChanges) ? policyChanges.slice(0, 100) : [];
    await logOrgActivityFromReq(req, {
      action: 'CLIENT_UPDATED',
      entityType: 'client',
      entityId: id,
      clientId: id,
      summary: `Updated client ${full.client_name || id}`,
      metadata: {
        policy_change_count: clientUpdateChanges.length,
        changes: clientUpdateChanges
      }
    });
    res.json({
      ...full,
      policy_changes: policyChanges,
      effective_from_month: effectiveFromMonth,
      attendance_recalculated: attendanceRecalc.sheets_recalculated,
      attendance_recalc_error: attendanceRecalc.recalc_error
    });
  } catch (err) {
    next(err);
  }
});

router.get('/csv-template', (_req, res) => {
  const csv = buildClientTemplateCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="client-creation-template.csv"');
  return res.send(csv);
});

router.get('/:id/export', async (req, res, next) => {
  try {
    const { id } = req.params;
    const access = await assertLeadClientAccess(req, id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const full = await fetchClientWithRelations(id);
    const csv = buildClientExportCsv(full);
    const safeCode = String(full.contract_code || 'client')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .slice(0, 40);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="client-${safeCode}-export.csv"`
    );
    return res.send(csv);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const access = await assertLeadClientAccess(req, id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const full = await fetchClientWithRelations(id);
    res.json(full);
  } catch (err) {
    next(err);
  }
});

router.get('/:id/policy-changes', async (req, res, next) => {
  try {
    const { id } = req.params;
    const access = await assertLeadClientAccess(req, id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    const { data: rows, error } = await supabaseAdmin
      .from('client_policy_change_logs')
      .select('*')
      .eq('client_id', id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;

    const actorIds = new Set((rows ?? []).map((r) => r.actor_user_id).filter(Boolean));
    let nameById = new Map();
    if (actorIds.size) {
      const { data: users, error: uErr } = await supabaseAdmin
        .from('users')
        .select('id, name, email')
        .in('id', Array.from(actorIds));
      if (uErr) throw uErr;
      nameById = new Map((users ?? []).map((u) => [u.id, u]));
    }

    res.json((rows ?? []).map((row) => ({
      ...row,
      actor_name: nameById.get(row.actor_user_id)?.name ?? null,
      actor_email: nameById.get(row.actor_user_id)?.email ?? null
    })));
  } catch (err) {
    next(err);
  }
});

router.put('/:id/policy', async (req, res, next) => {
  try {
    const { id } = req.params;

    const access = await assertLeadClientAccess(req, id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    const { data: designations, error: desigErr } = await supabaseAdmin
      .from('designations')
      .select('name, skill_level')
      .eq('client_id', id)
      .order('created_at', { ascending: true });
    if (desigErr) throw desigErr;
    const beforeDesignations = (designations ?? []).map((d) => d.name);
    let designationRows = (designations ?? []).map((d) => ({
      name: d.name,
      skill_level: d.skill_level || 'UNSKILLED'
    }));
    let designationNames = beforeDesignations;
    let designationChanges = [];
    if (Array.isArray(req.body?.designations)) {
      designationRows = normalizedDesignationRows(req.body.designations);
      designationNames = designationRows.map((d) => d.name);
      if (!designationNames.length) {
        return res.status(400).json({ error: 'Validation failed', details: { designations: 'at least one required' } });
      }
      designationChanges = diffClientCoreFields(
        { designations: beforeDesignations },
        { designations: designationNames }
      );
      await syncClientDesignations(id, designationRows);
    }

    const errors = {};
    validateAttendancePolicyPayload(req.body?.attendance_policy, errors);
    if (designationNames.length) {
      validateLeaveAllowancesPayload(req.body?.leave_allowances, designationNames, errors);
    }
    req.body.holiday_source = normalizeHolidaySource(
      req.body?.holiday_source ?? req.body?.attendance_policy?.holiday_source
    );
    applyHolidayCalendarPayload(req.body);
    if (req.body.holiday_calendar_id || req.body.create_holiday_calendar) {
      validateHolidaysPayload(req.body.holidays ?? [], errors);
    }
    req.body.leave_source = normalizeLeaveSource(
      req.body?.leave_source ?? req.body?.attendance_policy?.leave_source
    );
    applyLeaveConfigPayload(req.body);
    if (req.body.leave_config_id || req.body.create_leave_config) {
      validateLeaveConfigRulesPayload(req.body.leave_rules ?? [], errors);
    }
    const effectiveFrom = req.body?.effective_from_month ?? req.body?.effectiveFromMonth;
    if (effectiveFrom && !monthYmToDate(effectiveFrom)) {
      errors.effective_from_month = 'must be YYYY-MM';
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    const { savedPolicy, policyChanges, effectiveFromMonth } = await savePolicyWithAudit(
      id,
      req.body,
      {
        userId: req.user.id,
        role: req.user.role || 'PAYROLL_LEAD'
      },
      { extraChanges: designationChanges }
    );

    let attendanceRecalc = { sheets_recalculated: 0, sheet_ids: [], recalc_error: null };
    try {
      attendanceRecalc = await recalculateAllAttendanceSheetsForClient(id, {
        fromMonthYm: effectiveFromMonth
      });
    } catch (recalcErr) {
      console.error('[clients] attendance recalc after policy save failed:', recalcErr?.message || recalcErr);
      attendanceRecalc = {
        sheets_recalculated: 0,
        sheet_ids: [],
        recalc_error: recalcErr?.message || String(recalcErr)
      };
    }

    const full = mergeSavedPolicyResponse(await fetchClientWithRelations(id), savedPolicy);
    const policyUpdateChanges = Array.isArray(policyChanges) ? policyChanges.slice(0, 100) : [];
    await logOrgActivityFromReq(req, {
      action: 'POLICY_UPDATED',
      entityType: 'client',
      entityId: id,
      clientId: id,
      summary: `Updated policy for ${full.client_name || id}`,
      metadata: {
        policy_change_count: policyUpdateChanges.length,
        changes: policyUpdateChanges
      }
    });
    res.json({
      ...full,
      policy_changes: policyChanges,
      effective_from_month: effectiveFromMonth,
      attendance_recalculated: attendanceRecalc.sheets_recalculated,
      attendance_recalc_error: attendanceRecalc.recalc_error
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/pm-transfers', async (req, res, next) => {
  try {
    const { id } = req.params;

    const access = await assertLeadClientAccess(req, id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    const { data: rows, error } = await supabaseAdmin
      .from('client_pm_transfers')
      .select('*')
      .eq('client_id', id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;

    const userIds = new Set();
    for (const row of rows ?? []) {
      if (row.from_program_manager_id) userIds.add(row.from_program_manager_id);
      if (row.to_program_manager_id) userIds.add(row.to_program_manager_id);
      if (row.transferred_by) userIds.add(row.transferred_by);
    }

    let nameById = new Map();
    if (userIds.size) {
      const { data: users, error: uErr } = await supabaseAdmin
        .from('users')
        .select('id, name, email')
        .in('id', Array.from(userIds));
      if (uErr) throw uErr;
      nameById = new Map((users ?? []).map((u) => [u.id, u]));
    }

    res.json((rows ?? []).map((row) => ({
      ...row,
      from_program_manager_name: nameById.get(row.from_program_manager_id)?.name ?? null,
      to_program_manager_name: nameById.get(row.to_program_manager_id)?.name ?? null,
      transferred_by_name: nameById.get(row.transferred_by)?.name ?? null
    })));
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/program-manager', async (req, res, next) => {
  try {
    const { id } = req.params;
    const reason = String(req.body?.reason ?? '').trim() || null;
    const pmIds = parseProgramManagerIds(req.body || {});

    if (!pmIds.length) {
      return res.status(400).json({
        error: 'program_manager_ids (or program_manager_id) is required'
      });
    }

    const access = await assertLeadClientAccess(req, id, {
      select: 'id, created_by, program_manager_id'
    });
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    const existing = access.client;

    const pmCheck = await assertValidProgramManagers(pmIds);
    if (!pmCheck.ok) {
      return res.status(400).json({ error: pmCheck.error });
    }

    const before = await fetchClientWithRelations(id);
    const beforeIds = before.program_manager_ids?.length
      ? before.program_manager_ids
      : (existing.program_manager_id ? [existing.program_manager_id] : []);

    const syncResult = await syncClientProgramManagers(id, pmIds);
    const sameSet =
      beforeIds.length === pmIds.length
      && beforeIds.every((pmId) => pmIds.includes(pmId));
    if (sameSet) {
      return res.json(await fetchClientWithRelations(id));
    }

    // Log transfer rows for adds (from primary → new) and keep audit trail.
    const transferRows = [];
    for (const addedId of syncResult.added) {
      transferRows.push({
        client_id: id,
        from_program_manager_id: existing.program_manager_id,
        to_program_manager_id: addedId,
        transferred_by: req.user.id,
        reason
      });
    }
    if (!syncResult.added.length && syncResult.removed.length) {
      transferRows.push({
        client_id: id,
        from_program_manager_id: existing.program_manager_id,
        to_program_manager_id: pmIds[0],
        transferred_by: req.user.id,
        reason
      });
    }
    if (transferRows.length) {
      const { error: logErr } = await supabaseAdmin.from('client_pm_transfers').insert(transferRows);
      if (logErr) throw logErr;
    }

    const full = await fetchClientWithRelations(id);
    await logOrgActivityFromReq(req, {
      action: 'PM_ASSIGNED',
      entityType: 'client',
      entityId: id,
      clientId: id,
      summary: `Assigned PM(s) ${full.program_manager_name || pmIds.join(', ')} on ${full.client_name || id}`,
      metadata: {
        from_program_manager_ids: beforeIds,
        to_program_manager_ids: pmIds,
        added: syncResult.added,
        removed: syncResult.removed,
        reason
      }
    });
    res.json(full);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/clients/:id/status — Super Admin only. Body: { is_active: boolean }
router.patch('/:id/status', async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await loadUserRole(req.user.id);
    if (!user || !isSuperAdminRole(user.role)) {
      return res.status(403).json({ error: 'Forbidden: requires role SUPER_ADMIN' });
    }
    req.user.role = user.role;
    req.user.name = user.name ?? null;

    if (typeof req.body?.is_active !== 'boolean') {
      return res.status(400).json({
        error: 'Validation failed',
        details: { is_active: 'must be boolean' }
      });
    }
    const isActive = req.body.is_active;

    const { data: existing, error: loadErr } = await supabaseAdmin
      .from('clients')
      .select('id, client_name, contract_code, is_active')
      .eq('id', id)
      .maybeSingle();
    if (loadErr) throw loadErr;
    if (!existing) return res.status(404).json({ error: 'Client not found' });
    if (existing.is_active === isActive) {
      return res.status(409).json({
        error: isActive ? 'Client is already active.' : 'Client is already inactive.'
      });
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabaseAdmin
      .from('clients')
      .update({
        is_active: isActive,
        status_changed_at: nowIso,
        status_changed_by: req.user.id
      })
      .eq('id', id)
      .select('id, is_active, status_changed_at, status_changed_by')
      .single();
    if (updErr) throw updErr;

    const label = existing.client_name || existing.contract_code || id;
    await logOrgActivityFromReq(req, {
      action: isActive ? 'CLIENT_ACTIVATED' : 'CLIENT_DEACTIVATED',
      entityType: 'client',
      entityId: id,
      clientId: id,
      summary: `Marked client ${label} as ${isActive ? 'Active' : 'Inactive'}`
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

export default router;
