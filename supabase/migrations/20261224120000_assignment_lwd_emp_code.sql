-- Bulk Employee ID / LWD upload (spec: docs/superpowers/specs/2026-12-24-staffio-pl-access-bulk-update-design.md)
-- last_working_day: the LWD given when the employee left this client.
-- emp_code: copy of the Employee ID at exit, because exiting clears employees.emp_code
-- (the attendance roster relies on that) while downloads still need to show it.
alter table public.employee_project_assignments
  add column if not exists last_working_day date,
  add column if not exists emp_code text;

comment on column public.employee_project_assignments.last_working_day is
  'Last working day at this client, when the employee exited with an LWD (bulk upload or attendance).';
comment on column public.employee_project_assignments.emp_code is
  'Employee ID the employee had when this assignment was closed (employees.emp_code is cleared on exit).';
