-- DigiLocker returns a masked Aadhaar number. Keep its last 4 digits so the 12-digit number
-- typed by the employee (or entered by PM / PL) can be checked against the verified Aadhaar.
alter table public.job_app_form add column if not exists aad_last4 text;

comment on column public.job_app_form.aad_last4 is
  'Last 4 digits of the Aadhaar number verified by the provider. Null for forms verified before 2026-12-16.';
