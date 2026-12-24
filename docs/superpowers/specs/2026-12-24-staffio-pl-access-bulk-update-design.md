# Staffio rename, PL access, Aadhaar-before-DigiLocker, bulk Employee ID / LWD, dump filters, document zoom

Date: 2026-12-24
Status: approved 2026-12-24

## Why

The operations team (Awign 360 PM team) is renaming the product and closing gaps that came up in daily use:

- Payroll Leads (PLs) need to work like Super Admin (SA), but only on the clients allocated to them.
- Aadhaar numbers are missing on most submitted forms because DigiLocker returns only a masked number.
- Employee IDs and last working days (LWD) are entered one person at a time today.
- The employee dump can only filter by one client.
- Reviewers can't zoom in on documents to check small details.

These are seven independent pieces, built in the order below. Each one ships on its own.

## Goals, non-goals, anti-goals

**Goals:** the seven parts below, as specified.

**Non-goals:**
- Changing the deployed URL or domain.
- Changing the email sender name ("Onboarding Awign").
- Changing the SMS sender ID or the `staffing_go` caller id.
- Changing the "StaffingGo Emp Code" labels.
- Giving PLs the Employee dump page.
- A Zoom (video call) integration. "Zoom" here means zooming in on images.

**Anti-goals:**
- A PL can see or act on a client that isn't allocated to them.
- A bulk upload silently changes rows the uploader didn't see in the preview.
- An employee gets marked Exited with a wrong or future LWD.
- An Aadhaar number that doesn't belong to the verified person gets saved.

## Constraints

- Express backend (ES modules) and React/Vite frontend, with Supabase Postgres and edge functions.
- Many files use CRLF line endings. Keep them.
- Env files are the user's to edit. If a new variable is needed, name it; never write it.
- Migrations are run by the user. Each new migration must be idempotent (`if not exists`).
- Tests:
  - Backend: smoke scripts in `backend/scripts/smoke-*.mjs`, registered in `backend/package.json`.
  - Frontend: vitest.
  - Keep pure logic in small testable modules (as in `payrollLeadAllocationCore.js`).
- Don't commit or push unless the user asks.

## Approaches considered

There is one sensible way for most parts, because each extends something the app already has. The two real choices:

1. **Logo placement.**
   - (a) Use the full emblem-plus-wordmark image everywhere: the wordmark is unreadable at 28 px.
   - (b) Crop an emblem-only icon for small spots and use the full logo on the login and set-password pages. **Chosen: (b).**
   - The emblem sits on a white rounded tile, because its dark-navy stroke disappears on the navy sidebar.
2. **Where an LWD is stored.**
   - (a) Only in attendance rows: these are per month and keyed by emp_code, so they're lost when no sheet exists for that month.
   - (b) A new `employees.last_working_day` column: the exit flow clears engagement fields, and a rehire would carry a stale value.
   - (c) A new `employee_project_assignments.last_working_day` on the closed assignment, also written to any existing attendance row for that client and month. **Chosen: (c).** The LWD belongs to that stint at that client.

## Part 1: Rename to Staffio

- Source logo: `Staffio Blue People Emblem.png` (repo root, 1254×1254 RGB, white background).
- Generate two files, and leave the source file where the user put it:
  - `frontend/public/logo.png`: the emblem only, cropped and square, about 256 px.
  - `frontend/public/logo-full.png`: emblem plus wordmark, about 512 px.
- Replace "Staffing-Go" with "Staffio" in:
  - `frontend/index.html` (`<title>`)
  - CollapsibleAppSidebar, Navbar, TwoPaneSidebar
  - the PayrollHead, PayrollLead, Pm and SuperAdmin layouts
  - Login and SetPasswordPage
  - logo `alt` text
- Login and SetPasswordPage use `logo-full.png`. Since the wordmark is in the image, the separate "Staffio" heading next to it may be dropped. That's the builder's call; keep the page looking balanced.
- The favicon stays pointed at `/logo.png`, which is now the emblem.
- Leave alone: StaffingGo Emp Code labels, migrations, the SMS ids, code comments and email sender names.

## Part 2: Document zoom

- In the document viewer of `EmployeeFormResponseModal` (the image branch inside the 440 px panel), add these controls for images:
  - Zoom in and zoom out (steps of about 25%, from 50% to 400%).
  - Reset (fit to the panel).
  - Rotate 90°.
  - Mouse-wheel zoom (with or without Ctrl is the builder's call, as long as normal scrolling still works when not zoomed).
  - Drag to move the image when zoomed.
- Zoom and rotation reset when switching document tab or employee.
- PDFs keep their native iframe viewer, and the "Open in new tab" link stays.
- No new dependency is needed: CSS transform plus pointer events is enough.
- PM, PL and SA all use this viewer.

## Part 3: Aadhaar number before DigiLocker

**Flow**
- The employee types their 12-digit Aadhaar number above the "Verify via DigiLocker" button in the Aadhaar step of `OnboardingForm`.
- The button stays disabled until the number passes `aadhaarNumberError`, which is the Verhoeff check in `frontend/src/lib/aadhaarNumber.js`.

**Backend `POST /public/onboarding/aadhaar/digilocker/start`**
- Accepts `aadhaar_number` and validates it with `checkAadhaarNumber`. Invalid → 400.
- Saves it to `job_app_form.aadhaar_number` in the same upsert.

**Backend `.../digilocker/complete`**
- If the provider's last 4 digits (`uidLast4`) don't match the stored number, verification is **not** completed. **User decision: the DigiLocker data is still kept.**
  - Save the `aad_*` fields, `aad_last4`, profile photo, DOB and address, and run the Aadhaar-name sync, exactly as on success.
  - Set `aadhaar_verified: false`.
  - Return the error code `AADHAAR_LAST4_MISMATCH`. The form says the number doesn't match the Aadhaar they verified and shows the number box again.
- **Correcting after a mismatch, without a second DigiLocker trip:** a new public endpoint (e.g. `POST /aadhaar/digilocker/confirm-number`) takes the corrected number.
  - If it passes Verhoeff, ends with the saved `aad_last4`, and the DigiLocker KYC data is present: save it and set `aadhaar_verified: true`.
  - Otherwise return 400.
  - The employee can still choose to verify through DigiLocker again instead.
- If the provider returns no last 4 digits, keep the typed number and complete as today. The PL panel remains the safety net.
- These rules replace the current "keep existing number only if it ends with last 4, else drop it" logic.

**OTP path:** the aadhaar send-otp/verify-otp and resume paths take the full number already, so they're unchanged.

**KYC step:** the Aadhaar Number input from the previous change only shows when the form has no number, which covers older forms and correction mode. Otherwise it's hidden, and the typed number is the expected number for the OCR match on the Aadhaar front.

**Existing data:** the 16 submitted forms without a number keep using the PM/PL red panel (`AadhaarNumberPanel`). No backfill is needed.

## Part 4: PL access

**4a. Allocated clients only.** This replaces the earlier "view-only unallocated clients" behaviour.
- `GET /clients` returns only allocated clients for a PL. The same applies to:
  - dashboard stats and the PL dashboard
  - every client-scoped endpoint a PL can call (client detail, employees, forms, attendance, policy, assign-PM, salary changes, identity numbers, approved lists, exports)
- Each of those returns 403 or 404 for an unallocated client. Use one shared check, built on `canReviewClientAsLead` or its successor, applied at the router level where possible.
- Remove the view-only UI: the banner, the "View only for you" labels and `isViewOnly` modes. Allocation now means access.
- A PL with no allocations sees an empty-state message: "No clients are allocated to you yet. Ask a Super Admin to allocate clients."
- PL client creation is unchanged. They already use the same form, and creating a client auto-allocates it to them.
- SA, Payroll Head and PM visibility is unchanged.

**4b. PL downloads for their own clients:**
- Master report, scoped to allocated clients.
- Client KYC zip (`/clients/:id/kyc-zip`): show the existing buttons on the PL clients page.
- The backend endpoints currently under `/api/super-admin/...` get PL-accessible equivalents, or the SA-only guard is widened. Either way, the allocation check is enforced on the server.

**4c. Per-employee KYC zip:**
- On the Approved Employees page (`PayrollClientFinalApprovedEmployeesPage`, used by both SA and PL), add a download icon per row. It downloads a zip of that employee's documents.
- Reuse `kycZip.js`, with the folder and file naming from Part 7.
- Available to SA and to allocated PLs.

## Part 5: Employee dump filters (SA)

- In `SuperAdminEmployeeDumpPage`:
  - First, a multi-select of clients.
  - Then the matching employees, with checkboxes, "select all" and a name/mobile/Employee ID search box.
  - The status filter stays.
  - The count and download cover only the ticked employees. If none are ticked, the selection is empty and Download is disabled.
- Backend `GET /api/super-admin/employee-dump`:
  - Accepts multiple `client_id` values and an `employee_ids` list.
  - A long id list should go in a POST body, or another way that avoids URL length limits. That's the builder's call.
- Keep `format=count|csv`.

## Part 6: Bulk Employee ID and LWD upload

**Who and where**
- PM (for clients they manage), allocated PL and SA.
- PM: the client's employee area in PmClientDetail. PL and SA: the client's pages (Approved Employees page or the client dashboard; the builder picks the most visible spot).

**Template download (CSV)**
- One header row only, with no data or sample row:
  `Employee Name, Mobile, Email, Employee ID, LWD, Exit Reason`

**Upload flow**
- CSV, plus XLSX if the existing bulk-upload parser already supports it.
- Upload → server-side preview → confirm → apply.
- The preview lists every row with its outcome:
  - will update Employee ID
  - will mark Exited with LWD
  - no change
  - error, with the reason
- Applying is all-or-nothing for the valid rows the uploader confirmed. If the data changed between preview and apply, re-validate and refuse.

**Decisions from the builder check** (the user said "choose what to do")

- **The Employee ID survives an exit, as a saved copy:**
  - The exit keeps clearing `employees.emp_code`. The attendance roster (`client_id = X and emp_code is not null`) depends on that.
  - Before clearing, the code is copied to a new `employee_project_assignments.emp_code` on the assignment being closed.
  - Downloads show `employees.emp_code`. For EXITED employees they fall back to the copy on the latest closed assignment.
  - The PM's single-employee exit uses the same shared function, so it saves the copy too.
- **Not-yet-Joined employees:** an Employee ID on a non-Joined row is rejected with "Mark them Joined first". Joining already requires the ID, and a code would put them on the attendance roster.
- **Changing an existing Employee ID:** allowed for PM, PL and SA (the user said uploads update the employee's ID).
  - Rows in that client's **unlocked** attendance sheets with the old code, or the employee's id, are updated to the new code.
  - Locked sheets keep the old code.
- **Exit reason:** the template gets an optional sixth column, `Exit Reason`: Resigned, Abscond or Termination, with blank meaning Resigned. These map to the existing attendance exit codes R, AB and T.
- **Which attendance sheet gets the LWD:** the sheet whose payroll period (`getPayrollPeriod`) contains the LWD.
  - If that sheet exists and is unlocked, apply the LWD through the existing attendance LWD logic: drop marks after the LWD, stamp the exit code and recalculate paid days.
  - Then remove the employee from later unlocked sheets (`removeEmployeesFromLaterSheets`).
  - Locked sheets are never changed. The preview warns "Attendance for <month> is locked — ask to unlock to apply the LWD there". The exit itself still happens.
  - If no sheet exists yet, there's nothing to write. Later sheets won't include the exited employee.
- **Matching attendance rows:** by `employee_id` first, then by the code as it was before any change.

**Row rules**
- Match on Mobile, normalised to 10 digits, against employees currently assigned to this client. No match → error. Name and Email are for reference only and not validated.
- **Employee ID** (non-empty):
  - Saved to `employees.emp_code`, replacing any existing value.
  - Rejected if another employee already has it (same uniqueness rule as marking Joined), or if two rows in the same file use it.
  - Empty means leave unchanged.
- **LWD** (non-empty):
  - Format DD-MM-YYYY, a real date.
  - Not in the future, and not before `date_of_joining`.
  - The employee must be Joined.
  - Effect: the same as the PM "exit project" flow, with reason `Last working day DD-MM-YYYY (bulk upload)`:
    - the active assignment is closed and `left_at` set
    - the employee becomes EXITED
    - pending salary changes are cancelled
  - Plus, the new column `employee_project_assignments.last_working_day` is set to the LWD.
  - Any existing `attendance_rows` for that client and month matching the employee get `lwd` set. Existing LWD handling in attendance then applies.
  - Empty means still working, no change.
- Both Employee ID and LWD can be set in the same row. The Employee ID is applied first.

**Logging and data**
- Activity log: one entry per upload (counts) and one per changed employee (old→new Employee ID, LWD).
- The shared exit logic in `employees.js /:id/exit-project` should be extracted so the bulk path and the PM path stay identical.
- Migration: `alter table public.employee_project_assignments add column if not exists last_working_day date, add column if not exists emp_code text;`

## Part 7: Employee ID in downloads

Every download with employee rows must include the Employee ID (`emp_code`):

- **Already includes it:**
  - Master report
  - onboarding responses CSV
  - UAN/ESIC template
  - PM client export (`pmClients.js`)
  - attendance exports
- **To add:**
  - Employee dump: a new `Employee ID` column, placed near the name columns.
  - KYC zip, per client and per employee: the folder name becomes `<name>_<Employee ID>` when there is one; otherwise keep the current unique suffix.
- The builder should grep for any other CSV, XLSX or zip export with employee rows (backend `text/csv` responses and frontend Blob exports) and add the column where it's missing.

## What's left to the builder

- Exact UI placement and styling within existing patterns.
- File and module names.
- How the PL-accessible export endpoints are routed.
- POST versus GET for the dump id list.
- The wheel-zoom modifier key.
- Whether the Login and Set-password pages keep a text heading next to the full logo.

## Testing

- **Smoke scripts:**
  - bulk-row validation (pure module): mobile match, duplicate IDs, date parsing and range, Joined-only LWD
  - Aadhaar last-4 mismatch decision
  - PL client-scope guard
  - employee dump filters and the Employee ID column
  - KYC zip folder naming
- **vitest:** zoom-state helpers (clamp, reset), any new frontend lib helpers, and the Aadhaar start-gate.
- Update existing smokes (employee-dump, kyc-zip, master-report, payroll-lead-allocation, aadhaar-number) for changed behaviour.
- Run a Vite build. Lint must not add new findings beyond the existing baseline.
