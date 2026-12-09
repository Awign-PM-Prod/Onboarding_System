# Employee Dump — design (approved 2026-12-09)

## Intent
Super Admins need a downloadable, human-readable report of employee data per client (or across all clients), using the columns highlighted yellow in `Employee Dump.xlsx` at the repo root. It is a report for people to read, not an import file for another system.

## Goals
- New **Employee Dump** item in the Super Admin left menu (`/super-admin/employee-dump`).
- Filters: Client (one client or All clients), Status (see below). Shows the matching count.
- Download a CSV with the 33 highlighted columns, in the template's order.

## Non-goals
- The 75 grey (non-highlighted) template columns.
- An .xlsx output, an on-screen data preview, or Payroll Lead / Payroll Head / PM access. Any of these can be added later.

## Constraints
- PAN, Aadhaar and bank numbers are stored as plain text and go out unmasked. The endpoint is therefore Super Admin only, enforced on the server by `requireRole('SUPER_ADMIN')` on the super-admin router. Each download is written to the org activity log.
- Exit and transfer clear `employees.designation`, `date_of_joining`, `state`, `region` and the payroll UAN. Exited rows show those columns blank. This is accepted.

## Approaches considered
1. **Backend builds the CSV, new Super Admin page triggers the download** (chosen). This is the same pattern as the existing Master Report (`backend/src/routes/superAdmin.js` `/master-report`, `api.downloadSuperAdminMasterReport`). No new dependency.
2. Frontend fetches JSON and builds the CSV with papaparse. Rejected: it would be a second export pattern, and every employee's KYC numbers would be sent to the browser as JSON.
3. An on-page table with export. Rejected for now: a 33-column grid adds UI cost without a stated need.

## Rows
**Only PL-approved employees** (user decision, 2026-12-09). These are the same employees the client's "Approved" page lists: `job_app_form.review_status = 'APPROVED'` **and** `job_app_form.payroll_review_status = 'PAYROLL_APPROVED'`, with `onboarding_status` not `AVAILABLE`. Employees who are still onboarding, waiting for PM or PL review, or rejected are never included.

Each row is joined to:
- `clients` on `employees.client_id`;
- `job_app_form` on `employee_id`;
- the `employee_project_assignments` row for (`employee_id`, `client_id`).

Ordered by client name, then employee name.

### Status filter
Each option applies on top of PL approval.

| Option | Rule |
|---|---|
| All PL approved (default) | every PL-approved employee |
| Joined | `joining_status` in (`JOINED`, `JOINED_OTHER_DATE`) |
| Awaiting joining | not exited, and `joining_status` is null |
| Not joined / Absconded | `joining_status` in (`NOT_JOINED`, `JOINED_ABSCONDED`) |
| Exited | `onboarding_status = 'EXITED'` |

## Column mapping
`e` = employees, `c` = clients, `f` = job_app_form, `a` = employee_project_assignments. Dates are DD-MM-YYYY.

| Column | Value |
|---|---|
| Client Contract Code | `c.contract_code` |
| Working Country | `India` (constant) |
| Working State | `e.state`, else `c.state` |
| Working Location | `e.region`, else blank |
| Client Name | `c.client_name` |
| Salutation | `f.aad_gender` M → `Mr.`, F → `Ms.`, otherwise blank (reuses `salutationFromGender` from the offer letter) |
| First Name / Middle Name / Last Name | split `e.name` on whitespace: first word / words in between / last word. A one-word name goes in First Name only. |
| E-Mail ID | `f.email` if `f.email_verified`, else `e.email`, else `f.email` |
| Mobile No | `e.mobile` |
| Phone No (Alternate Mobile No) | `f.pd_secondary_mobile` (not `pd_alternate_number`, which holds the emergency contact) |
| Gender | `f.aad_gender` M → Male, F → Female, X → Other |
| Date of Birth | `f.aad_dob` |
| Designation | `e.designation` |
| PAN No | `f.kyc_pan_number` |
| Name as per PAN | `f.kyc_pan_api_name`, else `f.kyc_pan_ocr_name` |
| Aadhar No | `f.aadhaar_number` |
| Name as per Aadhar | `f.aad_name` |
| UAN No | `f.bp_pf_uan_number`, else `e.payroll_pf_uan_number` |
| Bank Account No | `f.kyc_account_number` |
| IFSC Code | `f.kyc_ifsc_code` |
| Date of Joining | `e.joining_actual_date` when `joining_status = 'JOINED_OTHER_DATE'`, else `e.date_of_joining` |
| Staffing Start Date | `a.assigned_at`, else Date of Joining |
| Staffing End Date | `a.left_at`, else `c.contract_end_date` |
| Staffing Status | Exited / Joined / Not Joined / Absconded / Awaiting Joining, from the status filter rules |
| Father Name | `f.pd_father_name` |
| Present Address 1 | `f.pd_current_address` |
| Present State | `f.pd_current_state` |
| Present City | `f.pd_current_city` |
| Present Pin Code | `f.pd_current_pincode` |
| Billing Cost Center | `Awign Enterprises Pvt. Ltd.` (constant) |
| Employment type | `Contractual` (constant) |

## UI
```
Employee Dump
Client:   [ All clients ▾ ]     Status: [ All PL approved ▾ ]
          412 employees match                     [ ⤓ Download CSV ]
```
File name: `employee-dump-<client contract code | all-clients>-<YYYY-MM-DD>.csv`.

## Left to the builder
- Whether to add a count endpoint or return the count from a dry-run flag on the same route.
- Paginating the Supabase reads (use the existing `supabasePaginate` helper).
- Excel-safe CSV: a BOM, and long numbers such as Aadhaar and account numbers kept as text so Excel does not convert them to scientific notation.
- Unit tests for the row mapper: name split, salutation, effective DOJ, status label, PL-approval rule.
