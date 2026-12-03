-- PAN / bank name-mismatch fallback.
-- When the PAN or bank provider confirms the document exists but the holder name
-- does not match the Aadhaar name, the candidate may still submit. The record is
-- flagged NAME_MISMATCH, OCR from the uploaded image is stored for comparison, and
-- the Program Manager verifies it manually during review (PM_VERIFIED).

alter table public.job_app_form
  add column if not exists kyc_pan_verification_status text,
  add column if not exists kyc_pan_api_name text,
  add column if not exists kyc_pan_ocr_number text,
  add column if not exists kyc_pan_ocr_name text,
  add column if not exists kyc_pan_ocr_source_url text,
  add column if not exists kyc_pan_pm_verified_by uuid references public.users (id),
  add column if not exists kyc_pan_pm_verified_at timestamptz,
  add column if not exists kyc_bank_verification_status text,
  add column if not exists kyc_bank_api_name text,
  add column if not exists kyc_bank_ocr_account_number text,
  add column if not exists kyc_bank_ocr_ifsc text,
  add column if not exists kyc_bank_ocr_name text,
  add column if not exists kyc_bank_ocr_source_url text,
  add column if not exists kyc_bank_pm_verified_by uuid references public.users (id),
  add column if not exists kyc_bank_pm_verified_at timestamptz;

alter table public.job_app_form
  drop constraint if exists job_app_form_kyc_pan_verification_status_check;
alter table public.job_app_form
  add constraint job_app_form_kyc_pan_verification_status_check
  check (kyc_pan_verification_status is null
    or kyc_pan_verification_status in ('VERIFIED', 'NAME_MISMATCH', 'PM_VERIFIED'));

alter table public.job_app_form
  drop constraint if exists job_app_form_kyc_bank_verification_status_check;
alter table public.job_app_form
  add constraint job_app_form_kyc_bank_verification_status_check
  check (kyc_bank_verification_status is null
    or kyc_bank_verification_status in ('VERIFIED', 'NAME_MISMATCH', 'PM_VERIFIED'));
