# Employee Dump Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Super Admin "Employee Dump" page that downloads a CSV of the 33 highlighted employee columns for **PL-approved employees only**, for one client or all clients, filtered by status.

**Architecture:**
- A pure row-mapping and CSV module (`backend/src/utils/employeeDump.js`), covered by a node smoke script.
- One Super Admin route that loads clients, employees, forms and assignments with the existing pagination helpers, then returns either a count or the CSV.
- A new frontend page, route and left-menu item that call that route.

**Tech Stack:** Express 5 + Supabase JS (backend, ESM, tests are `node:assert` smoke scripts); React 19 + Vite + Tailwind + vitest (frontend).

**Spec:** `docs/superpowers/specs/2026-12-09-employee-dump-design.md`

## Global Constraints

- **Access:** Super Admin only. The route lives on `backend/src/routes/superAdmin.js`, which already applies `router.use(requireRole('SUPER_ADMIN'))`.
- **Columns:** exactly the 33 headers below, in this order, spelled as in `Employee Dump.xlsx` (including "Aadhar" and "Maritial"-style spellings where present).
- **Constants:**
  - Working Country = `India`.
  - Billing Cost Center = `Awign Enterprises Pvt. Ltd.`.
  - Employment type = `Contractual`.
- **Dates:**
  - Output format is `DD-MM-YYYY`.
  - Timestamps (`assigned_at`, `left_at`) are converted to the Asia/Kolkata calendar date.
- **Rows:** only PL-approved employees: `job_app_form.review_status = 'APPROVED'` and `job_app_form.payroll_review_status = 'PAYROLL_APPROVED'` (the same rule as `PayrollClientFinalApprovedEmployeesPage.jsx:89-97`). Employees with `onboarding_status = 'AVAILABLE'` are never included.
- **Commits:** none unless the user asks. The user has not asked for commits in this session.

## Review Focus

1. **Spreadsheet formulas in typed text.** A name, address or city typed by a candidate may start with `=`, `+`, `-` or `@`. The cell must be prefixed with `'` so Excel does not run it as a formula. Tested in Task 1.
2. **Long numbers in Excel.** Aadhaar (12 digits), UAN (12 digits) and bank account numbers must not show as `1.23457E+11`. Digit-only values of 12 or more characters are written as `="<digits>"`. Tested in Task 1.
3. **Commas, quotes and line breaks.** Addresses containing any of these must stay in one quoted cell. Tested in Task 1.
4. **Missing assignment row or unapproved form.** A PL-approved employee with no `employee_project_assignments` row still gets a row, with start and end dates taken from the fallbacks. An employee with no form, or with the PM or PL status still pending or rejected, is left out. Tested in Task 1.
5. **More than 1000 employees.** The all-clients download must not be cut off at Supabase's 1000-row limit. Covered by the `fetchAllRowsByIds` use in Task 2 and checked in Task 2 Step 4.

---

### Task 1: Row mapper and CSV builder

**Files:**
- Create: `backend/src/utils/employeeDump.js`
- Create: `backend/scripts/smoke-employee-dump.mjs`
- Modify: `backend/package.json` (scripts: add `"smoke:employee-dump": "node scripts/smoke-employee-dump.mjs"`)

**Interfaces:**
- Consumes: `salutationFromGender(gender)` from `backend/src/utils/offerLetterRules.js`, which returns `'Mr.'`, `'Ms.'` or `''`.
- Produces:
  - `EMPLOYEE_DUMP_HEADERS: string[]`. The 33 headers, in order: `Client Contract Code, Working Country, Working State, Working Location, Client Name, Salutation, First Name, Middle Name, Last Name, E-Mail ID, Mobile No, Phone No (Alternate Mobile No), Gender, Date of Birth, Designation, PAN No, Name as per PAN, Aadhar No, Name as per Aadhar, UAN No, Bank Account No, IFSC Code, Date of Joining, Staffing Start Date, Staffing End Date, Staffing Status, Father Name, Present Address 1, Present State, Present City, Present Pin Code, Billing Cost Center, Employment type`.
  - `EMPLOYEE_DUMP_STATUS_FILTERS: string[]` = `['', 'joined', 'awaiting_joining', 'not_joined', 'exited']`. The empty string means All PL approved.
  - `isPlApproved(form | null) → boolean`. True only when `form.review_status === 'APPROVED'` and `form.payroll_review_status === 'PAYROLL_APPROVED'` (both trimmed).
  - `splitName(name: string) → { first: string, middle: string, last: string }`
  - `staffingStatus(employee) → 'Exited' | 'Joined' | 'Not Joined' | 'Absconded' | 'Awaiting Joining'`
  - `matchesStatusFilter(employee, filter: string) → boolean`
  - `formatDumpDate(value: string | null) → string`. Takes `YYYY-MM-DD` or an ISO timestamp and returns `DD-MM-YYYY`, or `''`.
  - `buildEmployeeDumpRow({ employee, client, form, assignment }) → Record<header, string>`. `form` and `assignment` may be null.
  - `buildEmployeeDumpCsv(rows) → string`. Starts with a UTF-8 BOM `﻿`; lines end in `\r\n`.

- [ ] **Step 1: Write the failing smoke script** `backend/scripts/smoke-employee-dump.mjs`, using `node:assert/strict`. Each check is a block that logs `ok - <name>`. The script ends with `console.log('employee-dump smoke: all passed')`. Assertions:

```js
assert.equal(EMPLOYEE_DUMP_HEADERS.length, 33);
assert.equal(EMPLOYEE_DUMP_HEADERS[0], 'Client Contract Code');
assert.equal(EMPLOYEE_DUMP_HEADERS[32], 'Employment type');

assert.deepEqual(splitName('  Amit  '), { first: 'Amit', middle: '', last: '' });
assert.deepEqual(splitName('Amit Das'), { first: 'Amit', middle: '', last: 'Das' });
assert.deepEqual(splitName('Amit Kumar Ravi Das'), { first: 'Amit', middle: 'Kumar Ravi', last: 'Das' });
assert.deepEqual(splitName(null), { first: '', middle: '', last: '' });

assert.equal(staffingStatus({ onboarding_status: 'EXITED', joining_status: null }), 'Exited');
assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: 'JOINED_OTHER_DATE' }), 'Joined');
assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: 'NOT_JOINED' }), 'Not Joined');
assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: 'JOINED_ABSCONDED' }), 'Absconded');
assert.equal(staffingStatus({ onboarding_status: 'Form Submitted', joining_status: null }), 'Awaiting Joining');

assert.equal(isPlApproved({ review_status: 'APPROVED', payroll_review_status: 'PAYROLL_APPROVED' }), true);
assert.equal(isPlApproved({ review_status: 'APPROVED', payroll_review_status: 'PENDING_PAYROLL_LEAD' }), false);
assert.equal(isPlApproved({ review_status: 'CORRECTION_REQUESTED', payroll_review_status: 'PAYROLL_APPROVED' }), false);
assert.equal(isPlApproved({ review_status: 'APPROVED', payroll_review_status: 'PAYROLL_REJECTED' }), false);
assert.equal(isPlApproved(null), false);

assert.equal(matchesStatusFilter({ onboarding_status: 'FORM_SENT', joining_status: null }, ''), true);
assert.equal(matchesStatusFilter({ onboarding_status: 'AVAILABLE', joining_status: null }, ''), false);
assert.equal(matchesStatusFilter({ onboarding_status: 'Form Submitted', joining_status: 'JOINED' }, 'joined'), true);
assert.equal(matchesStatusFilter({ onboarding_status: 'Form Submitted', joining_status: 'JOINED_ABSCONDED' }, 'not_joined'), true);
assert.equal(matchesStatusFilter({ onboarding_status: 'Form Submitted', joining_status: null }, 'awaiting_joining'), true);
assert.equal(matchesStatusFilter({ onboarding_status: 'EXITED', joining_status: null }, 'awaiting_joining'), false);
assert.equal(matchesStatusFilter({ onboarding_status: 'EXITED', joining_status: null }, 'exited'), true);

assert.equal(formatDumpDate('2026-11-23'), '23-11-2026');
assert.equal(formatDumpDate('2026-11-30T20:00:00Z'), '01-12-2026'); // IST is +05:30
assert.equal(formatDumpDate(null), '');

const employee = { name: 'Amit Kumar Das', mobile: '9876543210', email: 'old@x.com', state: null, region: 'North',
  designation: 'BDE', date_of_joining: '2026-11-20', joining_status: 'JOINED_OTHER_DATE', joining_actual_date: '2026-11-23',
  onboarding_status: 'Form Submitted', payroll_pf_uan_number: '100200300400' };
const client = { contract_code: 'C-001', client_name: 'Acme', state: 'Karnataka', contract_end_date: '2027-03-31' };
const form = { email: 'new@x.com', email_verified: true, pd_secondary_mobile: '9123456780', aad_gender: 'F',
  aad_dob: '1999-01-05', kyc_pan_number: 'ABCDE1234F', kyc_pan_api_name: null, kyc_pan_ocr_name: 'AMIT K DAS',
  aadhaar_number: '123412341234', aad_name: 'Amit Kumar Das', bp_pf_uan_number: null, kyc_account_number: '001122334455',
  kyc_ifsc_code: 'HDFC0000001', pd_father_name: 'Ravi Das', pd_current_address: '12, MG Road', pd_current_state: 'Karnataka',
  pd_current_city: 'Bengaluru', pd_current_pincode: '560001' };
const row = buildEmployeeDumpRow({ employee, client, form, assignment: { assigned_at: '2026-11-18T05:00:00Z', left_at: null } });
assert.equal(row['Working Country'], 'India');
assert.equal(row['Working State'], 'Karnataka');          // falls back to client.state
assert.equal(row['Working Location'], 'North');
assert.equal(row['Salutation'], 'Ms.');
assert.equal(row['First Name'], 'Amit');
assert.equal(row['Middle Name'], 'Kumar');
assert.equal(row['Last Name'], 'Das');
assert.equal(row['E-Mail ID'], 'new@x.com');              // verified form email wins
assert.equal(row['Gender'], 'Female');
assert.equal(row['Name as per PAN'], 'AMIT K DAS');       // OCR fallback
assert.equal(row['UAN No'], '100200300400');              // payroll UAN fallback
assert.equal(row['Date of Joining'], '23-11-2026');       // actual date for JOINED_OTHER_DATE
assert.equal(row['Staffing Start Date'], '18-11-2026');
assert.equal(row['Staffing End Date'], '31-03-2027');     // contract end, since left_at is null
assert.equal(row['Staffing Status'], 'Joined');
assert.equal(row['Billing Cost Center'], 'Awign Enterprises Pvt. Ltd.');
assert.equal(row['Employment type'], 'Contractual');

const bare = buildEmployeeDumpRow({ employee: { ...employee, email: 'e@x.com' }, client, form: { ...form, email: null, email_verified: false, kyc_pan_number: null }, assignment: null });
assert.equal(bare['E-Mail ID'], 'e@x.com');
assert.equal(bare['PAN No'], '');
assert.equal(bare['Staffing Start Date'], '23-11-2026');  // falls back to Date of Joining

const csv = buildEmployeeDumpCsv([
  { ...row, 'Present Address 1': 'Flat 2, "Rose" Apts\nMG Road', 'Father Name': '=HYPERLINK("x")' }
]);
assert.ok(csv.startsWith('﻿Client Contract Code,Working Country,'));
assert.ok(csv.includes('"Flat 2, ""Rose"" Apts\nMG Road"'));
assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
assert.ok(csv.includes('"=""123412341234"""'));           // Aadhaar kept as text
assert.ok(csv.includes(',9876543210,'));                  // 10-digit mobile left as-is
```

- [ ] **Step 2: Run it and check it fails**

Run: `cd backend && npm run smoke:employee-dump`
Expected: FAIL with `Cannot find module ... employeeDump.js`.

- [ ] **Step 3: Implement `backend/src/utils/employeeDump.js`** with the Produces signatures above. Mapping rules are in the spec's column table; the gender map is `M → Male`, `F → Female`, `X → Other`.
  - **Text clean-up for each cell** (`String(value ?? '').trim()`), applied in this order:
    - (a) if the value matches `/^\d{12,}$/`, it becomes `="<digits>"`;
    - (b) otherwise, if it starts with `=`, `+`, `-` or `@`, prefix it with `'`;
    - (c) quote the cell if it contains `"`, `,`, `\n` or `\r`, doubling any `"`.
  - **Date conversion:** for timestamps, use `Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' })` and join the parts with `-`.

- [ ] **Step 4: Run it and check it passes**

Run: `cd backend && npm run smoke:employee-dump`
Expected: every check logs `ok - …`, followed by `employee-dump smoke: all passed`.

---

### Task 2: `GET /api/super-admin/employee-dump`

**Files:**
- Modify: `backend/src/routes/superAdmin.js`. Add the route after the `/master-report` handler (around line 535). Extend the existing `supabasePaginate.js` import with `fetchAllRows`.

**Interfaces:**
- Consumes:
  - Task 1's `buildEmployeeDumpRow`, `buildEmployeeDumpCsv`, `isPlApproved`, `matchesStatusFilter`, `EMPLOYEE_DUMP_STATUS_FILTERS`.
  - `fetchAllRows(buildQuery)` and `fetchAllRowsByIds(buildQueryForIds, ids)` from `backend/src/utils/supabasePaginate.js`.
  - `logOrgActivityFromReq(req, entry)` from `backend/src/utils/orgActivityLog.js`.
- Produces (for Task 3):
  - `GET /api/super-admin/employee-dump?client_id=<uuid?>&status=<''|joined|awaiting_joining|not_joined|exited>&format=<count|csv>`.
  - `format=count` → `200 { count: number }`.
  - Anything else → `200 text/csv; charset=utf-8` with `Content-Disposition: attachment; filename="employee-dump.csv"`. The frontend names the saved file.
  - Unknown `status` → `400 { error: 'Invalid status filter.' }`.

- [ ] **Step 1: Implement the handler.**
  - **Load clients:** `clients` (`id, contract_code, client_name, state, contract_end_date`), filtered by `client_id` when given.
  - **Load employees:** `employees` for those client ids (`id, client_id, name, mobile, email, state, region, designation, date_of_joining, joining_status, joining_actual_date, onboarding_status, payroll_pf_uan_number`), with `.neq('onboarding_status', 'AVAILABLE')`, via `fetchAllRowsByIds` on `client_id`.
  - **Load forms** via `fetchAllRowsByIds` on `employee_id`: `job_app_form` with `employee_id, review_status, payroll_review_status` plus the form columns the mapper reads.
  - **Filter:** keep employees where `isPlApproved(form)` and `matchesStatusFilter(employee, status)`.
  - **Load assignments** for the remaining employee ids, via `fetchAllRowsByIds` on `employee_id`: `employee_project_assignments` (`employee_id, client_id, assigned_at, left_at`).
  - **Pick the assignment** whose `client_id` equals the employee's `client_id`.
  - **Sort** by client name, then employee name.
  - **Count response:** for `format=count`, return the count and stop.
  - **CSV response:** build the CSV, then call `logOrgActivityFromReq(req, { action: 'EMPLOYEE_DUMP_DOWNLOADED', entityType: 'employees', clientId: clientId || null, summary: \`Downloaded employee dump (${rows.length} rows)\`, metadata: { status, row_count: rows.length } })`, then send.

- [ ] **Step 2: Syntax check**

Run: `cd backend && node --check src/routes/superAdmin.js && npm run smoke:employee-dump`
Expected: no output from `--check`, and the smoke script passes.

- [ ] **Step 3: Start the backend**

Run: `cd backend && npm run dev`
Expected: the server listens on 8089 with no import errors.

- [ ] **Step 4: Manual check (do it in Task 3's browser pass).** In the browser as Super Admin, with All clients selected:
  - the count equals the number of rows on that client's "Approved" page, when one client is selected;
  - the count is greater than 1000 if the database holds that many PL-approved employees;
  - the downloaded CSV's line count minus 1 equals the count shown.

---

### Task 3: Super Admin page, route and menu item

**Files:**
- Create: `frontend/src/lib/employeeDump.js`
- Create: `frontend/src/lib/employeeDump.test.js`
- Create: `frontend/src/pages/SuperAdminEmployeeDumpPage.jsx`
- Modify: `frontend/src/lib/api.js`. Add the two calls next to `downloadSuperAdminMasterReport` (around line 691).
- Modify: `frontend/src/App.jsx`. Add `<Route path="employee-dump" element={<SuperAdminEmployeeDumpPage />} />` inside the `/super-admin` block, after `bulk-alerts` (around line 170).
- Modify: `frontend/src/components/SuperAdminLayout.jsx`:
  - add `const isEmployeeDumpPage = pathname.startsWith('/super-admin/employee-dump');` next to the other `is…Page` flags (around line 228);
  - add a rail item after `bulk-alerts` (around line 380): `{ id: 'employee-dump', to: '/super-admin/employee-dump', label: 'Employee Dump', active: isEmployeeDumpPage, icon: <IconDocument className="h-full w-full" />, onClick: () => setPanelOpenPersist(false) }`.

**Interfaces:**
- Consumes: Task 2's endpoint; `FilterSelect` from `frontend/src/components/SuperAdminDateRangeFilters.jsx`; `api.listClients()`.
- Produces:
  - `EMPLOYEE_DUMP_STATUS_OPTIONS`:
    ```js
    [{ value: '', label: 'All PL approved' },
     { value: 'joined', label: 'Joined' },
     { value: 'awaiting_joining', label: 'Awaiting joining' },
     { value: 'not_joined', label: 'Not joined / Absconded' },
     { value: 'exited', label: 'Exited' }]
    ```
  - `employeeDumpFilename(client: { contract_code } | null, date: Date) → string`
  - `api.getEmployeeDumpCount({ clientId, status }) → Promise<{ count }>`
  - `api.downloadEmployeeDump({ clientId, status }) → Promise<Blob>`

- [ ] **Step 1: Write the failing test** `frontend/src/lib/employeeDump.test.js`:

```js
expect(employeeDumpFilename(null, new Date('2026-12-09T10:00:00'))).toBe('employee-dump-all-clients-2026-12-09.csv');
expect(employeeDumpFilename({ contract_code: 'AWG/BLR 01' }, new Date('2026-12-09T10:00:00'))).toBe('employee-dump-AWG-BLR-01-2026-12-09.csv');
expect(EMPLOYEE_DUMP_STATUS_OPTIONS.map((o) => o.value)).toEqual(['', 'joined', 'awaiting_joining', 'not_joined', 'exited']);
```

- [ ] **Step 2: Run it and check it fails**

Run: `cd frontend && npx vitest run src/lib/employeeDump.test.js`
Expected: FAIL, the module cannot be found.

- [ ] **Step 3: Implement `frontend/src/lib/employeeDump.js`.** In the contract code, replace each run of characters outside `[A-Za-z0-9_-]` with a single `-`. Take the date from the local `YYYY-MM-DD`.

- [ ] **Step 4: Run it and check it passes**

Run: `cd frontend && npx vitest run src/lib/employeeDump.test.js`
Expected: PASS (3 assertions).

- [ ] **Step 5: Add the API calls, the page, the route and the menu item.**
  - **API calls:** both use `fileRequest` / `request` against `/api/super-admin/employee-dump`; the count call adds `format=count`.
  - **Page layout:** follows the sketch in the spec. Title "Employee Dump" and a one-line subtitle: "PL-approved employees for the selected client and status (33 columns). Contains PAN, Aadhaar and bank numbers."
  - **Filters:** two `FilterSelect`s, Client (All clients plus one option per client from `api.listClients()`, labelled `client_name (contract_code)`) and Status.
  - **Count:** "N employees match". Re-fetch it when either filter changes.
  - **Download button:** disabled while loading or when the count is 0. On click, call `api.downloadEmployeeDump` and save the file with the page's local `downloadBlob` (copy the one in `SuperAdminClientDetailPage.jsx:19`) using `employeeDumpFilename`.
  - **Errors:** shown inline in red text, matching other Super Admin pages.

- [ ] **Step 6: Lint, test and build**

Run: `cd frontend && npx eslint src/pages/SuperAdminEmployeeDumpPage.jsx src/lib/employeeDump.js src/components/SuperAdminLayout.jsx src/App.jsx && npm test && npm run build`
Expected: no lint errors, all vitest suites pass, and the build succeeds.

- [ ] **Step 7: Browser check.** Run backend `npm run dev` and frontend `npm run dev`, then log in as Super Admin.
  - "Employee Dump" appears in the left menu and opens `/super-admin/employee-dump`.
  - Changing the client or status updates the count.
  - Download saves `employee-dump-<…>.csv`. Opened in Excel, it shows the 33 headers in order, Aadhaar and account numbers as full digits, and Indian-language names readable.
  - The Activity Logs page shows an `EMPLOYEE_DUMP_DOWNLOADED` entry.
  - Task 2 Step 4's count-versus-lines check passes.
