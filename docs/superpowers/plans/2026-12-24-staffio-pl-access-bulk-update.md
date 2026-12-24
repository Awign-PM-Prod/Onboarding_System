# Staffio rename, PL access, Aadhaar-before-DigiLocker, bulk Employee ID / LWD, dump filters, zoom: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the seven parts of the approved spec.

**Architecture:**
- Each part extends existing modules.
- Pure decision logic goes into small modules with smoke or vitest tests.
- Routes stay thin and reuse the existing helpers: the attendance row-change logic, the exit logic, `kycZip.js` and `employeeDump.js`. Two pieces of existing logic are extracted into shared functions so the bulk path behaves exactly like the manual one.

**Tech Stack:** Express (ESM), Supabase JS (service role), React 18 + Vite + Tailwind, vitest, node smoke scripts.

**Spec:** `docs/superpowers/specs/2026-12-24-staffio-pl-access-bulk-update-design.md`

## Global Constraints

- Leave the deployed URL, the email sender "Onboarding Awign", the SMS ids and the "StaffingGo Emp Code" labels unchanged.
- Keep CRLF line endings in files that use them. Don't write `.env*` files. Don't commit (the user commits).
- Migrations are idempotent (`add column if not exists`). The user runs them.
- PL access = SA or an allocated PL (`canReviewClientAsLead(user, clientId)` in `backend/src/utils/clientPayrollLeads.js`).
- Bulk template header exactly: `Employee Name,Mobile,Email,Employee ID,LWD,Exit Reason`. Dates are `DD-MM-YYYY`. Exit Reason ∈ {Resigned, Abscond, Termination}, with blank = Resigned.
- Attendance grids are calendar months (`isLwdInMonth`), so the sheet for an LWD is the one whose `attendance_month` is the LWD's calendar month. This corrects the spec's "payroll period" wording, which doesn't match how the grid works.

## Review Focus

1. **A file with Excel-formatted cells.** Mobile numbers may arrive as `9.87654E+09` or with a `+91` prefix, and dates as `2026-12-05` or `5/12/2026`. Mobile normalisation should strip `+91`, spaces and a trailing `.0`. A date that isn't DD-MM-YYYY gets a clear row error, not a silent misparse. (Test: Task 6.)
2. **The same mobile twice in one file, or an Employee ID given to two rows.** Both rows are errors. (Test: Task 6.)
3. **Changing an Employee ID to the person's current ID.** Treated as "no change", not an error. (Test: Task 6.)
4. **A PL opening a bookmarked URL for a client that was later unallocated.** The API returns 403 or 404, and the page shows the error instead of a blank screen. (Test: Task 4 guard smoke.)
5. **An Aadhaar mismatch followed by an employee who reloads the page.** The form shows the number box with the mismatch message, not "Verify via DigiLocker" again, because the DigiLocker data is saved and only the number needs fixing. (Test: Task 3.)

---

### Task 1: Rename to Staffio and new logo

**Files:**
- Create: `frontend/public/logo.png` (overwrite with the emblem only, 256×256), `frontend/public/logo-full.png` (emblem plus wordmark, 512×512). Both come from `Staffio Blue People Emblem.png` via a one-off PIL script in the scratchpad.
- Modify: `frontend/index.html`, `components/{CollapsibleAppSidebar,Navbar,TwoPaneSidebar,PayrollHeadLayout,PayrollLeadLayout,PmLayout,SuperAdminLayout}.jsx`, `pages/{Login,SetPasswordPage}.jsx`

- [ ] Crop the emblem: in the source, the emblem's bounding box is roughly y 180–780 and x 360–920. Pad it to a square on white and resize to 256.
- [ ] Replace the text "Staffing-Go" with "Staffio" everywhere in the files listed, including `alt` and `title`. Login and SetPasswordPage show `/logo-full.png` (h-24) and drop the duplicate text heading.
- [ ] Verify: `grep -rn "Staffing-Go" frontend/src frontend/index.html` returns nothing, and `npx vite build` passes.

### Task 2: Document zoom

**Files:**
- Create: `frontend/src/lib/docZoom.js`, `frontend/src/lib/docZoom.test.js`, `frontend/src/components/ZoomableImage.jsx`
- Modify: `frontend/src/components/EmployeeFormResponseModal.jsx` (image branch of the document panel)

**Interfaces:**
- Produces: `ZOOM_MIN = 0.5`, `ZOOM_MAX = 4`, `ZOOM_STEP = 0.25`, `clampZoom(z: number) => number`, `nextZoom(z, dir: 1|-1) => number`, `nextRotation(deg) => (deg + 90) % 360`
- Produces: `<ZoomableImage src alt />`, which owns its own state. Mount it with `key={url}` so zoom resets when the tab or employee changes.

- [ ] Write tests:
  - `clampZoom(10) === 4`
  - `clampZoom(0.1) === 0.5`
  - `nextZoom(1, 1) === 1.25`
  - `nextZoom(0.5, -1) === 0.5`
  - `nextRotation(270) === 0`
- [ ] Run them: `npx vitest run src/lib/docZoom.test.js` should FAIL.
- [ ] Implement `docZoom.js` and `ZoomableImage`:
  - A toolbar with −, a % label, +, Reset and Rotate.
  - Wheel zoom only when Ctrl or Meta is held, so normal scrolling keeps working.
  - Pointer-drag pans when zoom is above 1.
  - CSS `transform: translate() scale() rotate()`.
- [ ] Use it in the modal's image branch.
- [ ] Run the tests again: PASS. `npx vite build` passes.

### Task 3: Aadhaar number before DigiLocker

**Files:**
- Modify: `backend/src/utils/aadhaarNumber.js` (+ `backend/scripts/smoke-aadhaar-number.mjs`), `backend/src/routes/publicOnboarding.js`, `frontend/src/pages/OnboardingForm.jsx`, `frontend/src/lib/api.js`

**Interfaces:**
- Produces: `AADHAAR_LAST4_MISMATCH = 'AADHAAR_LAST4_MISMATCH'`, and `digilockerNumberDecision(storedNumber: string|null, uidLast4: string|null) => 'match' | 'mismatch' | 'no_last4' | 'no_number'` in `aadhaarNumber.js`
- Produces: `POST /api/public/onboarding/aadhaar/digilocker/confirm-number {mobile, employee_id, aadhaar_number}` → `{ ok: true, kyc }` on success, or 400 `{ error, code }`
- `api.startAadhaarDigilocker({ mobile, employeeId, aadhaarNumber })` and `api.confirmDigilockerAadhaarNumber({ mobile, employeeId, aadhaarNumber })`

- [ ] Smoke test assertions:
  - `digilockerNumberDecision('234567890124','0124') === 'match'`
  - `digilockerNumberDecision('234567890124','9999') === 'mismatch'`
  - `digilockerNumberDecision('234567890124',null) === 'no_last4'`
  - `digilockerNumberDecision(null,'0124') === 'no_number'`
- [ ] Run `node backend/scripts/smoke-aadhaar-number.mjs`: FAIL. Then implement it and run again: PASS.
- [ ] `/digilocker/start`:
  - Require `aadhaar_number` and validate it with `checkAadhaarNumber(raw, null)`. Invalid → 400 `{error}`.
  - Include `aadhaar_number` in the upsert.
- [ ] `/digilocker/complete`:
  - Compute the decision from the stored number and `mapped.uidLast4`.
  - On `mismatch`, save everything as today (aad_*, aad_last4, name sync) but with `aadhaar_verified:false`, and respond 409 `{ error: 'The Aadhaar number you entered does not match the Aadhaar verified on DigiLocker. Please correct it.', code: AADHAAR_LAST4_MISMATCH, kyc }`.
  - On `no_number` (an old session started before this change), keep the current behaviour.
  - Remove the old "drop number if last-4 differs" expression.
- [ ] `confirm-number`:
  - Resolve the employee as the other public routes do.
  - Require a form with `aad_name` and `aad_last4`, and `checkAadhaarNumber(raw, form.aad_last4).ok`.
  - Update `aadhaar_number` and `aadhaar_verified:true`, and return the kyc in the shape `/digilocker/complete` returns.
- [ ] OnboardingForm, Aadhaar phase `digilocker`:
  - Add a number input above the button, formatted with `formatAadhaarInput`. Disable the button while `aadhaarNumberError(n)` is truthy, and pass the number to start.
  - On a complete response with code `AADHAAR_LAST4_MISMATCH`, switch to a new phase `'fix_number'`. It shows the input, the error and a "Confirm number" button (calls confirm-number), plus a secondary "Verify via DigiLocker again".
  - `setupAadhaarStepFromForm`: if `aadhaar_verified === false` and the form has `aad_name` and `aad_last4`, use phase `'fix_number'` (Review Focus 5).
  - The KYC step's Aadhaar input shows only when `!hasAadhaarNumber(jobForm)`. That's already its correction-mode rule; extend it to normal mode.
- [ ] Verify: the smoke passes, `node -e "import('./backend/src/routes/publicOnboarding.js')"` loads, and the Vite build passes.

### Task 4: PL sees only allocated clients, plus PL downloads and the per-employee KYC zip

**Files:**
- Modify: `backend/src/utils/roleAccess.js`, `backend/src/routes/{clients,attendance,employees,search,superAdmin}.js`, `backend/src/index.js`
- Create: `backend/src/routes/reports.js`, `backend/scripts/smoke-pl-client-scope.mjs` (+ `package.json` script `smoke:pl-scope`)
- Modify (frontend): `lib/api.js`, `lib/payrollLeadAllocation.js` (+ its test), `PayrollLeadClientsPage.jsx`, `PayrollLeadLayout.jsx`, `PayrollLeadDashboardHome.jsx`, the salary-change and approved pages (remove view-only), `EmployeeFormResponseModal.jsx` (remove `isViewOnly`), `PayrollClientFinalApprovedEmployeesPage.jsx`

**Interfaces:**
- Produces in `roleAccess.js`: `async canAccessClientAsLead(user, clientId) => boolean` (SA: true; PL: allocated; others: false). This replaces the old sync `(user, client)` helper, and all callers are updated. `listAccessibleClientIds` returns the allocated ids for a PL.
- Produces `routes/reports.js`, mounted at `/api/reports` (requireAuth), with roles SA and PL:
  - `GET /master-report?client_id=`: a PL is limited to allocated clients. Asking for an unallocated `client_id` → 403.
  - `GET /clients/:id/kyc-zip?employee_id=`: with `employee_id`, the zip holds only that PL-approved employee and is named `KYC_<employee name>_<Employee ID>.zip` (name sanitising as in `kycZipFilename`).
  - The SA URLs `/api/super-admin/master-report` and `/clients/:id/kyc-zip` call the same handler functions (exported from `reports.js`).
- Produces in the frontend: `api.downloadMasterReport(clientId?)` and `api.downloadClientKycZip(clientId, employeeId?)` both point to `/api/reports/...`.

- [ ] Smoke (`smoke-pl-client-scope.mjs`, pure): extract `leadScopeForUser(user, allocatedIds) => null | string[]` into `payrollLeadAllocationCore.js`. Assert:
  - SA → `null`
  - PL → `allocatedIds`
  - PM → `[]`
  - a PL with no allocations → `[]` (an empty list, never `null`)
- [ ] Run it: FAIL, then implement, then PASS.
- [ ] Backend gates, all through `canAccessClientAsLead`:
  - clients.js: `assertLeadClientAccess`; `GET /` filters to the allocated ids for a PL; `dashboard-stats` already filters.
  - attendance.js: `resolveClientAccess` (`isPl` becomes the allocation check, so `canReview === isPl`).
  - employees.js: `fetchOwnedClient` and `fetchPayrollLeadOwnedClient` return null for an unallocated PL; `listAccessibleClientIds` is fixed.
  - search.js: `resolveClientScope` returns the allocated ids for a PL.
- [ ] Frontend:
  - Remove the view-only banner and labels and `isViewOnly`.
  - PayrollLeadClientsPage shows the Master report and per-client KYC buttons for PL as well as SA. A PL with zero clients sees "No clients are allocated to you yet. Ask a Super Admin to allocate clients."
  - PayrollLeadDashboardHome no longer filters by `can_act_as_lead`, since the server already scopes.
- [ ] Approved Employees page: a new "KYC" column with a download icon button per row. It calls `downloadClientKycZip(clientId, employee.id)` and shows a spinner while running and an error toast on failure.
- [ ] Verify:
  - smoke:pl-scope, smoke:pl-allocation, smoke:kyc-zip and smoke:master-report pass
  - vitest passes and the Vite build passes
  - all route modules load

### Task 5: Employee dump nested filters

**Files:**
- Modify: `backend/src/utils/employeeDump.js` (+ `backend/scripts/smoke-employee-dump.mjs`), `backend/src/routes/superAdmin.js`, `frontend/src/lib/api.js`, `frontend/src/pages/SuperAdminEmployeeDumpPage.jsx`

**Interfaces:**
- Produces: `parseEmployeeDumpBody(body) => { clientIds: string[], employeeIds: string[]|null, status, wantCount } | { error }`. Every id must be a uuid. `employeeIds === null` means all employees of the chosen clients. An empty array is an error ("Select at least one employee").
- Produces `POST /api/super-admin/employee-dump {client_ids, employee_ids, status, format}`. It keeps the GET for backward compatibility.
- Produces `GET /api/super-admin/employee-dump/employees?client_ids=a,b&status=` → `[{ id, name, mobile, emp_code, client_id, client_name }]`, listing the PL-approved employees that match the status filter.
- `EMPLOYEE_DUMP_HEADERS` gets `'Employee ID'`, inserted after `'Client Name'`.

- [ ] Smoke assertions:
  - parse cases: bad uuid → error; `employee_ids: []` → error; omitted → null
  - the row builder fills `'Employee ID'` from `employee.emp_code`, falling back to `assignment.emp_code` (the Task 6 snapshot)
- [ ] Run it: FAIL, then implement, then PASS.
- [ ] Page:
  - A client multi-select (chips plus a searchable list).
  - Then an employee checklist for the chosen clients, with "select all" and search by name, mobile or Employee ID.
  - The status filter stays.
  - Count and Download use POST with the ticked ids. Download is disabled when nothing is ticked.

### Task 6: Bulk Employee ID / LWD upload

**Files:**
- Create: `supabase/migrations/20261224120000_assignment_lwd_emp_code.sql`, `backend/src/utils/bulkEmployeeUpdateCore.js`, `backend/scripts/smoke-bulk-employee-update.mjs` (+ script `smoke:bulk-employee-update`), `backend/src/services/employeeExit.js`, `frontend/src/components/BulkEmployeeUpdateModal.jsx`
- Modify: `backend/src/routes/employees.js` (exit-project and transfer-project use the shared exit; new bulk routes), `backend/src/routes/attendance.js` (extract and export the row-change function), `frontend/src/lib/api.js`, `PmClientDetail.jsx`, `PayrollClientFinalApprovedEmployeesPage.jsx`, `SuperAdminActivityPage.jsx` (labels)

**Interfaces:**
- Migration: `alter table public.employee_project_assignments add column if not exists last_working_day date, add column if not exists emp_code text;`
- `bulkEmployeeUpdateCore.js` (pure):
  - `BULK_TEMPLATE_HEADER = ['Employee Name','Mobile','Email','Employee ID','LWD','Exit Reason']`
  - `normalizeMobile(raw) => string|null`: 10 digits; strips `+91`/`91` prefix, spaces, dashes and a trailing `.0`.
  - `parseDdMmYyyy(raw) => 'YYYY-MM-DD' | null`
  - `parseExitReason(raw) => 'R'|'AB'|'T'|null` (blank → `'R'`, unknown → `null`)
  - `planBulkRows({ rows, employeesByMobile: Map, empCodeOwners: Map<code, employeeId>, today: 'YYYY-MM-DD' }) => Array<{ line, mobile, employeeId, name, empCode: {from,to}|null, lwd: {date, exitCode}|null, status: 'update'|'no_change'|'error', errors: string[] }>`
- `services/employeeExit.js`: `exitEmployeeFromClient({ employeeId, clientId, reason, actorUserId, lastWorkingDay = null }) => { employee, exitedAt }`. It snapshots `emp_code` onto the assignment being closed and sets `last_working_day`. Its errors carry `.status` (400/404). The PM exit route and the bulk path both call it. `transfer-project` writes the same snapshot into the assignment it closes.
- `attendance.js` exports `applyAttendanceRowChanges({ clientId, sheet, changes, actorUserId, actorRole })`. This is the body of `PATCH /:sheetId/rows` from the change loop through to the SUBMITTED→DRAFT step, and the PATCH route calls it. It also exports `removeEmployeesFromLaterSheets`.
- Routes, open to PM (their client), allocated PL and SA, all with `?client_id=`:
  - `GET /api/employees/bulk-update/template` returns the header-only CSV `employee-update-template.csv`.
  - `POST /api/employees/bulk-update/preview` (multipart `file`) → `{ rows: plan, summary: {update, no_change, error}, warnings: string[] }`. The warnings include "Attendance for <Mon YYYY> is locked — ask to unlock to apply the LWD there".
  - `POST /api/employees/bulk-update/apply` (multipart `file`) re-plans on the server. If any row is an error, it refuses with 409 `{ rows }`. Otherwise it applies the rows and returns `{ updated, exited, warnings }`.
- Apply order per row:
  1. Employee ID: update `employees.emp_code`, then update the rows in the client's unlocked attendance sheets matching `employee_id`, or the old code, to the new code.
  2. LWD:
     - Find the client's sheet for the LWD's calendar month. If it's unlocked, call `applyAttendanceRowChanges` with `{ row_id, lwd, status_label: statusFromExitCode(code) }`. If it's locked, add a warning. If there's no sheet, call `removeEmployeesFromLaterSheets` directly.
     - Then `exitEmployeeFromClient` with reason `Last working day DD-MM-YYYY (bulk upload)`.
  3. Activity logs: `EMPLOYEE_BULK_UPDATE` once per upload, and `EMPLOYEE_ID_UPDATED` / `EMPLOYEE_EXITED` per employee.

- [ ] Smoke assertions for the pure core (`planBulkRows`):
  - unknown mobile → error
  - duplicate mobile across two rows → both error
  - the same Employee ID on two rows → error
  - an Employee ID owned by another employee → error "Employee ID X already belongs to another employee"
  - same as current → `no_change`
  - not Joined with an Employee ID → error "Mark them Joined first"
  - LWD `31/12/2026` → error "LWD must be DD-MM-YYYY"
  - LWD in the future → error
  - LWD before DOJ → error
  - LWD on a non-Joined employee → error
  - Exit Reason "abscond" → `AB`
  - Exit Reason "left" → error
  - mobile `+91 98765 43210` and `9876543210.0` → `9876543210`
  - both Employee ID and LWD on one row → one `update` with both
- [ ] Run it: FAIL, then implement the core, then PASS.
- [ ] Extract `exitEmployeeFromClient` and point exit-project at it (the response shape is unchanged). Extract `applyAttendanceRowChanges` and point the PATCH route at it (the response shape is unchanged). Run `smoke:attendance-*` and all the other smokes: PASS.
- [ ] Add the bulk routes. Reuse the existing multer `upload` and the CSV/XLSX matrix parser used by `/identity-numbers/import`.
- [ ] Frontend `BulkEmployeeUpdateModal`:
  1. Download template.
  2. Choose file → preview table (row, name, mobile, change, status or error), plus warnings.
  3. "Apply N changes", disabled while any row is an error.
  4. Result summary.
  - Button "Bulk update Employee ID / LWD": in PmClientDetail, next to the other employee actions; on the PL/SA Approved Employees page header.
- [ ] Downloads (Part 7): the master report and KYC zip folder names use `employee.emp_code || latest closed assignment.emp_code`. `kycFolderName` becomes `<name>_<Employee ID>` when present, keeping the mobile/id fallback. Update the kyc-zip and master-report smokes.
- [ ] Verify:
  - all smokes pass, vitest passes and the Vite build passes
  - all route modules load
  - lint shows no new findings in the touched files

## Self-review notes

- **Spec coverage:** Parts 1–7 map to Tasks 1–6. Part 7 is split across Task 5 (dump), Task 4 (per-employee zip name) and Task 6 (snapshot fallback, folder names).
- **Deviation:** the LWD sheet uses the calendar month, because grids are calendar months. This is recorded in Global Constraints.
- **Names used in more than one task:** `canAccessClientAsLead` is now async with `(user, clientId)`. `assignment.emp_code` is produced in Task 6 and consumed in Task 5's dump row builder, so Task 5's fallback only takes effect once the migration has run. It's harmless before that, because the value is just undefined.
