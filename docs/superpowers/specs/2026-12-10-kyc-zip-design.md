# KYC zip download — design (approved 2026-12-10)

## Intent
Super Admins need to download, per client, the documents every PL-approved employee uploaded during onboarding, plus their signed offer letter, in one zip.

## Goals
- **Button:** a KYC download icon in each row of the Super Admin "All Clients" page (`/super-admin/clients`). The page is shared with Payroll Leads (`PayrollLeadClientsPage.jsx`), so the icon shows only when `isSuperAdminWorkspace`.
- **Zip name:** `KYC_<Client Name>.zip`.
- **Folders:** one folder per employee, named `<Employee Name>_<Mobile>`. Each folder holds that employee's uploaded documents and `offer-letter-signed.pdf`.

## Non-goals
- The Aadhaar photo returned by DigiLocker or Neokred (`aad_profile_photo`). The candidate doesn't upload it.
- Unsigned offer letters.
- A CSV inside the zip.
- Payroll Lead access.

## Rows
Only PL-approved employees of the client: `job_app_form.review_status = 'APPROVED'` and `payroll_review_status = 'PAYROLL_APPROVED'`. This is the same rule as the Employee Dump (`isPlApproved`). Exited employees who were approved are included. Employees with `onboarding_status = 'AVAILABLE'` are excluded.

## Files per employee
| Form column | File name |
|---|---|
| `kyc_aadhar_front_url` | `aadhaar-front` |
| `kyc_aadhar_back_url` | `aadhaar-back` |
| `kyc_pan_card_url` | `pan-card` |
| `kyc_bank_passbook_url` | `bank-passbook` |
| `bp_passport_photo_url` | `passport-photo` |
| `pd_driving_license_url` | `driving-license` |
| `bp_police_verification_url` | `police-verification` |
| `bp_pf_uan_face_auth_screenshot_url` | `pf-uan-face-auth` |
| `qual_highest_qualification_doc_url` | `highest-qualification` |
| `qual_education_certificate_url` | `education-certificate` |
| `qual_additional_certificates_url` (jsonb array) | `additional-certificate-1`, `-2`, … |
| `offer_letters.signed_pdf_path` (`status = 'SIGNED'`, same client), private bucket `offer-letters` | `offer-letter-signed.pdf` |

- **Extension:** taken from the stored file path; `bin` if the path has none.
- **Empty columns:** produce no file.

## Fetching files
- **Uploaded documents** are stored as Supabase public URLs. The server parses `<SUPABASE_URL>/storage/v1/object/(public|sign|authenticated)/<bucket>/<path>` and downloads with the service role (`supabaseAdmin.storage.from(bucket).download(path)`).
- **URLs that don't point to this project's storage are never fetched.** They are listed as missing; this stops the server being made to fetch arbitrary URLs.
- **Bucket and path rules:** each document field may only come from its own bucket, the one set for it in `ONBOARDING_DOCUMENT_FIELD_CONFIG` (`kyc-documents`, `bank-photo-documents`, `driving-licenses` or `qualification-certificates`; never `offer-letters`). Path segments that still contain `/ \ ? # %` or control characters after decoding are refused. Candidates can submit any URL string, and storage-js does not re-encode the path, so this rule is what stops traversal to other Supabase endpoints. Added after the final review, 2026-12-10.
- **Failed files:** any file that can't be fetched is listed in `missing-files.txt` at the zip root, one line per file: `<folder>/<file name>: <reason>`. The file is written only when something is missing.
- **Employees with no documents:** listed as `<folder>/: no documents uploaded`, so no approved employee disappears from the zip without a trace. This is the implementer's call.

## Delivery
- **Endpoint:** `GET /api/super-admin/clients/:id/kyc-zip`.
  - Super Admin only, through the router-level `requireRole('SUPER_ADMIN')`.
  - `404 { error: 'Client not found.' }` if the client doesn't exist.
  - `404 { error: 'No PL-approved employees for this client.' }` if no employee qualifies.
  - Both checks run before streaming starts.
- **Streaming:** the server streams the zip with `fflate` (`Zip` + `ZipPassThrough`: images and PDFs are stored without recompression). Up to 5 files are fetched at once (about 3–5× faster than one at a time) and written in a fixed order, so memory use is about 5 files. Each file has a 30-second limit, kept under the load balancer's 60-second idle timeout; a file that times out is listed in `missing-files.txt`. Revised 2026-12-10.
- **Errors after streaming starts:** a fatal error destroys the response.
- **Activity log:** action `KYC_ZIP_DOWNLOADED`, with `metadata: { employee_count, file_count, missing_count }`.
- **Frontend:** `fileRequest` with a 10-minute timeout. The browser names the file `KYC_<Client Name>.zip`, with characters that filenames can't contain replaced.

## UI
- **The icon:** a download icon button in the Actions cell, between Export and Edit. Title: "Download KYC documents (PL-approved employees)".
- **While preparing:** it shows a spinner and is disabled.
- **Errors:** an error such as "No PL-approved employees" appears in the page's existing action-error banner.

## Left to the builder
- Folder and file name sanitising: replace `\ / : * ? " < > |` and control characters with `-`; collapse whitespace.
- Backpressure: wait for `drain` between files.
