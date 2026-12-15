# Master report: add the Employee Dump columns (approved 2026-12-15)

## Intent
The Super Admin "Master report" on the All Clients page must also carry the 33 columns highlighted yellow in `Employee Dump.xlsx`, for every employee, whether or not the PL has approved them.

## Design
- Same button and route (`GET /api/super-admin/master-report`), one row per employee, newest first.
- The 20 existing columns stay first, with the same names, order and values.
- The 33 template columns follow, in template order with template headings. Values come from `buildEmployeeDumpRow`, so both reports agree (mapping: `2026-12-09-employee-dump-design.md`).
- No approval filter. Fields an employee has not filled in yet are blank; unverified values are included.
- `AVAILABLE` employees stay in the report. Their Staffing Status is `Available`, because the dump's `Awaiting Joining` would be wrong for someone with no role.

## Also needed
- Read every row: the old queries silently stopped at 1,000 (Supabase `max_rows`).
- Excel-safe cells for the 33 new columns, and a UTF-8 BOM.
- The file now holds unmasked PAN, Aadhaar and bank numbers: the route stays `SUPER_ADMIN` only and each download is logged as `MASTER_REPORT_DOWNLOADED`.
- The browser timeout goes from 15s to the Employee Dump's 120s.

## Approaches
1. **Extend the master report and reuse the dump's row builder** (chosen): one mapping to maintain.
2. Replace the 20 columns with the 33. Rejected by the user; it also loses the review statuses.
3. Remove the approval filter from Employee Dump. Rejected: the request is for the master report, and the dump is PL-approved only by an earlier decision.

## Non-goals
Changes to the Employee Dump page, the grey template columns, new env vars, database changes.

## Build steps
1. `backend/src/utils/masterReport.js`: `MASTER_REPORT_HEADERS`, `buildMasterReportRow({ employee, client, form, assignment })`, `buildMasterReportCsv(rows)`. Check: `npm run smoke:master-report`.
2. `backend/src/routes/superAdmin.js`: use it in `/master-report`, with paginated reads and the activity log entry.
3. `frontend/src/lib/api.js`: longer timeout for the master report download.
