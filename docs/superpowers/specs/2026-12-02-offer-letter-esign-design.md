# Offer Letter: Template Upload, Generation, Delivery & In-App E-Sign — Design

Date: 2026-12-02 (revised 2026-12-03)
Status: Draft for approval

## 1. Intent

Today HR prepares the offer letter (Awign contractual-employment template) outside the system, and nothing formal goes back to the employee after onboarding.

We want:

- HR/Super Admin keeps the letter's wording in a **Word template they upload**, with placeholders.
- Once an employee is fully approved, the system fills in the letter from their data.
- The PM or PL previews it and sends it.
- The employee reads and **e-signs it in the app**.

The signed letter, its audit trail and the CTC it promised then live with the rest of the onboarding record.

## 2. Goals

1. **Super Admin uploads the template** as a `.docx` with `{{placeholders}}`, with version history, upload checks, preview, and "make active".
2. Once the onboarding form is **approved by both PM and PL**, the PM and the PL can **open a preview** of the filled-in letter and click **Send**. Nothing reaches the employee before Send.
3. Send generates the PDF, **emails it as an attachment** to the employee, and shows it on the employee's login page (`/onboarding-status`).
4. The employee **e-signs in the app**: draw or type a signature, tick consent, confirm with a mobile OTP. The signed PDF carries their signature and an audit page.
5. When pay was entered as **Net Pay**, the letter's annual CTC is calculated with the rules from `Salary Calculator.xlsx`.
6. New per-client **Gratuity applicable** toggle feeds that calculation.

## 3. Non-goals

- **No Appendix I** (salary-component breakdown page) in the letter. HR's template simply doesn't include it. The breakdown is calculated and stored for audit, not printed.
- No Aadhaar eSign or third-party e-sign provider.
- **One company-wide template**, no per-client templates in this iteration. The client-specific parts (client name, tenure, CTC) are placeholders.
- No offer letters for staff users.
- No bulk send. One employee per click.
- No WhatsApp/SMS delivery of the letter. Email plus the status page only.
- No automatic cancellation of a sent letter when details change. A flag tells the PM/PL instead (§6.4).

## 4. Anti-goals

These count as failure even if the feature otherwise "works":

- Salary details reachable through a public or guessable URL. Letters live in a **private** bucket and are served only through short-lived signed URLs.
- A signed letter whose content can change afterwards without detection.
- A letter printed with a CTC that disagrees with the calculator for the same inputs.
- An employee able to sign a letter that has expired or been replaced by a newer send.
- A letter reaching the employee before both approvals and an explicit Send.
- A template going live with misspelled or unknown placeholders, which would leave blanks in a legal document.

## 5. Approaches considered

| Decision | Options | Chosen |
|---|---|---|
| E-sign method | **A. Built-in: draw/type signature, consent and mobile OTP, stamped into the PDF with an audit page**; B. Aadhaar eSign through a provider (per-sign cost, vendor contract); plain "Accept" button (doesn't feel like signing) | **A** (user) |
| Template format | **A. Word `.docx` with `{{placeholders}}`**, converted to PDF by a LibreOffice service; B. Fillable PDF (needs Acrobat Pro, values in sentences don't reflow); C. In-app rich-text editor (biggest build, hard to match the letterhead) | **A** (user accepted Claude's recommendation) |
| Net Pay employees | Block sending; print Net Pay under a CTC label; **calculate CTC from Net Pay with the salary calculator** | **Calculate** (user) |
| Gratuity source | **Per-client toggle**; always Yes; always No | **Per-client** (user) |
| Send gate | After submission; **after PM and PL approval**; regardless of review | **PM + PL approved** (user) |
| Name on letter | **Aadhaar name**; PM-entered name | **Aadhaar name** (user accepted recommendation) |
| Details changed after send | **Flag "changed since sent" and let PM/PL resend**; auto-cancel | **Flag** (user accepted recommendation) |
| PDF conversion | Gotenberg container; LibreOffice in the backend image; external conversion API; **pure JavaScript (mammoth → pdfmake) in the backend** | **Pure JavaScript** (user, 2026-12-03: no extra container, no LibreOffice). Keeps content/structure, not exact Word layout; letterhead drawn in code |

## 6. User-facing behaviour

### 6.1 Super Admin: Offer Letter Template page

A new page in the Super Admin sidebar, next to Salary Config, Holiday Calendar and the others:

```
Super Admin → Offer Letter Template
┌─────────────────────────────────────────────────────┐
│ Active: v3 · uploaded 02-Dec-2026 by Sahil          │
│ [ Upload new template (.docx) ]  [ Download v3 ]    │
│                                                     │
│ Available placeholders  [copy]                      │
│   {{letter_date}} {{salutation}} {{employee_name}}… │
│                                                     │
│ Upload result:  ✓ 11 placeholders recognised        │
│                 ✗ {{emp_nme}} unknown, fix & retry  │
│ [ Preview with sample data ]  [ Make active ]       │
│                                                     │
│ History: v3 (active) · v2 · v1   [Download] [Preview]│
└─────────────────────────────────────────────────────┘
```

- **Upload:** `.docx` only, size-capped (5 MB). It's parsed on upload.
  - Any `{{…}}` not in the placeholder list (§7.1) → upload rejected, with the unknown names listed.
  - Missing required placeholders (`employee_name`, `annual_ctc`, `employee_signature`) → rejected.
  - Optional placeholders may be omitted.
- An upload creates a new **inactive** version. **Preview** renders it to PDF with built-in sample data. **Make active** switches the template used for new letters.
- Old versions are never deleted. Each sent letter records the version it used (§9.2).
- Before any upload there is no active template, and Send is refused with "No offer letter template uploaded yet".
- The initial template is built by Claude from the supplied PDF (pages 1–8, with clause 1(iv)'s "as detailed in Appendix I" removed). It's committed as a seed file and loaded as v1, so HR starts from a faithful copy.

### 6.2 PM and PL: preview and send

- **Where:**
  - PM: employee rows on the client onboarding page (`PmClientDetail`).
  - PL: the **PL-approved employees** page (`PayrollClientFinalApprovedEmployeesPage`).
  - Super Admin: wherever it already reaches those pages.
- **When:** only for employees with `job_app_form.review_status = 'APPROVED'` **and** `payroll_review_status = 'PAYROLL_APPROVED'`, and not exited.
- **Preview:** **View offer letter** opens a modal showing:
  - the filled-in PDF (rendered on demand, not stored, not sent);
  - a summary line with name, designation, joining date, tenure, client entity, and the annual CTC with its source: "entered", or "calculated from Net Pay ₹X / month".
  - Buttons: **Send to employee** and **Close**.
- **Send:** generates and stores the PDF, emails the employee, and updates the status. Either role's send counts. A send by the PM shows to the PL and vice versa.
- If anything needed is missing (no active template, no city, no client entity, no minimum wage for a Net Pay employee, no email, unresolved KYC name mismatch), the preview shows the problem and Send is disabled.

Status shown in the row:

| State | Shown | Actions |
|---|---|---|
| Not both approved | — | none |
| Approved, not sent | "Offer: not sent" | View offer letter (→ Send) |
| Sent, within 24 h | "Sent · 02-Dec-2026 · expires in 18 h" | View sent, Resend |
| Sent, past 24 h, unsigned | "Offer expired" | View sent, Resend |
| Signed | "Signed · 02-Dec-2026 4:12 PM" | View signed, Resend (confirm: "This replaces the signed letter; the employee must sign again") |
| Any sent state with changed details | adds "⚠ Details changed since sent" | as above |

### 6.3 Employee (`/onboarding-status`, after mobile OTP login)

```
┌ Offer Letter ────────────────────────────────────┐
│ Sent on 02-Dec-2026 · Sign by 03-Dec-2026 3:10 PM │
│ [ View letter ]  [ Sign offer letter ]           │
└──────────────────────────────────────────────────┘
```

```
┌ Sign your offer letter ───────────────────┐
│  [ letter pages, scrollable ]             │
│  ( Draw | Type )                          │
│  ┌──────────────────────────────┐         │
│  │   ~~ signature pad ~~        │ [Clear] │
│  └──────────────────────────────┘         │
│  ☐ I have read and accept the terms       │
│  [ Send OTP & Sign ]                      │
└───────────────────────────────────────────┘
```

- **Draw** is a canvas that works with mouse or touch, exported as PNG. **Type** renders the letter name in one of 2–3 self-hosted handwriting fonts, exported as PNG.
- The consent checkbox is required. **Send OTP & Sign** sends an OTP to the registered mobile over the same SMS path as the status login (demo OTP `123123` in demo mode). Entering it signs the letter.
- After signing, the card reads "Signed on …" with **Download signed letter**.
- If the letter has expired: "This offer has expired. Please contact your Program Manager." There's no sign button.
- No card at all until a letter has been sent.

### 6.4 "Details changed since sent"

When listing employees, the backend compares the current values (§7.1, minus dates and signature) with the `values` stored on the latest sent letter. A difference raises the ⚠ flag.

- Nothing changes automatically. The PM/PL decides whether to resend.
- Recomputing CTC for every row is too heavy, so the comparison covers the stored *inputs*: `pay_type`, `ctc_value`, `ctc_type`, designation, DOJ, Aadhaar name, city, gender, client entity, contract end date and gratuity/insurance flags. It's not the derived CTC.

### 6.5 Emails

1. **On send** → employee.
   - Subject: "Your offer letter from Awign".
   - Body: congratulations, "please review and sign within 24 hours", and a link to `/onboarding-status`.
   - Unsigned PDF attached.
2. **On sign** → employee and the user who sent it.
   - Subject: "Offer letter signed — {{employee_name}}".
   - Signed PDF attached.

## 7. Template and placeholders

- `.docx` templates are filled with **`docx-templates`** or **`easy-template-x`**. Both are free and handle the image placeholder for the signature; the builder picks. Delimiters are `{{ }}`.
- Placeholder values are plain text. The library escapes them.
- The filled `.docx` is converted to PDF **in pure JavaScript inside the backend**: `mammoth` reads it (paragraph alignment and page breaks carried through), `pdfmake` draws it with the PDF standard Times font. Kept: text, bold/italic/underline, alignment, tables (bordered, except tables holding images, e.g. signature blocks), images, page breaks, hanging "(i)" clause labels. Not kept: exact Word fonts/spacing and Word headers/footers — the Awign letterhead (logo + office addresses) is drawn on every page by code.

### 7.1 Placeholder list (fixed in code)

| Placeholder | Required | Source | Format / rule |
|---|---|---|---|
| `{{letter_date}}` | | send time (IST) | `23-November-2026` |
| `{{salutation}}` | | `job_app_form.aad_gender` | M → `Mr.`, F → `Ms.`, else empty |
| `{{employee_name}}` | ✓ | `job_app_form.aad_name` (Aadhaar name) | as stored |
| `{{designation}}` | | `employees.designation` | |
| `{{city}}` | | `job_app_form.pd_city` | |
| `{{date_of_joining}}` | | `employees.date_of_joining` | `23-November-2026` |
| `{{contract_end_date}}` | | `clients.contract_end_date` | `31-July-2027`; open-ended → `Open-ended` |
| `{{contract_tenure}}` | | DOJ + end date | `{{DOJ}} to {{end}}`; open-ended → `{{DOJ}} onwards` |
| `{{client_name}}` | | `clients.entity` (legal name) | |
| `{{annual_ctc}}` | ✓ | §8 | `254568.00` (2 decimals, no grouping, as in the source) |
| `{{monthly_ctc}}` | | §8 | `21214` |
| `{{employee_signature}}` | ✓ | at signing | image; empty before signing |
| `{{signed_date}}` | | at signing | `23-November-2026`; before signing → empty |

**Render-time rule:** a placeholder the template uses, whose value is empty, blocks Send with a message naming it. Exceptions are `salutation`, `employee_signature` and `signed_date`, which are legitimately empty before signing. The template may use `{{employee_signature}}` in more than one place (page 1 and page 8 in the seed).

## 8. CTC on the letter

- `pay_type = 'CTC'`: annual = `ctc_value × 12` if `ctc_type = 'MONTHLY'`, else `ctc_value`.
- `pay_type = 'NET_PAY'`: `ctc_value` is treated as **monthly** net pay. The salary calculator below gives monthly CTC; annual = × 12. The preview shows "Net Pay ₹X / month → CTC ₹Y / year", so a mis-entered annual figure is visible before Send.

### 8.1 Salary calculator (port of `Salary Calculator.xlsx`, sheet "Calculator")

New pure module `backend/src/utils/salaryCalculator.js`. All figures are monthly. `ROUND` means round half up to whole rupees.

Inputs: remuneration `R`, `minWage`, `gratuityApplicable`, `insuranceMonthly`. PT and LWF are fixed at 0.

```
Basic        = ROUND(MAX(minWage, ROUND(R × 50%)))
EmployerPF   = MIN(ROUND(Basic × 12%), 3000)
Gross        = R − EmployerPF
Bonus        = Basic > 21000 ? 0 : ROUND(Basic × 8.33%)
HRA          = MIN(ROUND(Basic × 50%), Gross − (Basic + Bonus))
Conveyance   = Gross − (Basic + HRA + Bonus)
EDLI         = MIN(ROUND(Basic × 0.5%), 125)
EPFAdmin     = MIN(ROUND(Basic × 0.5%), 125)
EmployerESI  = Basic > 21000 ? 0 : ROUND(Basic × 3.25%)
EmployerLWF  = 0
Gratuity     = gratuityApplicable ? ROUND(Basic × 4.81%) : 0
CTC          = Gross + EmployerPF + EDLI + EPFAdmin + EmployerESI + EmployerLWF + Gratuity
EmployeePF   = MIN(ROUND(Basic × 12%), 3000)
EmployeeESI  = Basic > 21000 ? 0 : ROUND(Basic × 0.75%)
PT = 0, LWF = 0, Insurance = insuranceMonthly
NetPay       = Gross − (EmployeePF + EmployeeESI + PT + LWF + Insurance)
```

The rules are copied from the sheet **as-is**, including ESI/Bonus switching off on *Basic* > 21000. Statutory ESI uses Gross; this was flagged to the user, and we mirror the sheet.

**Solving from Net Pay:** NetPay rises about ₹0.88 per ₹1 of R. Per-component rounding can make it dip by ₹1–2 between neighbouring R values, so it is only *approximately* monotonic. The solver:

1. Binary-searches to the neighbourhood.
2. Scans ±10 for the largest integer R with `NetPay(R) ≤ target`.
3. Adds the shortfall to Conveyance (and so to Gross and CTC), so the stored breakdown's Net Pay equals the entered figure exactly.

**Acceptance check:** `forward(R=40000, minWage=7200, gratuity=Yes, insurance=0)` reproduces the sheet:

| Component | Value |
|---|---|
| Basic | 20000 |
| HRA | 10000 |
| Conveyance | 5934 |
| Bonus | 1666 |
| Gross | 37600 |
| Employer PF | 2400 |
| EDLI | 100 |
| EPF Admin | 100 |
| Employer ESI | 650 |
| Gratuity | 962 |
| **CTC** | **41812** |
| Employee PF | 2400 |
| Employee ESIC | 150 |
| **Net** | **35050** |

`solveFromNet(35050, same inputs)` returns CTC 41812.

### 8.2 Calculator inputs from the app

| Input | Source |
|---|---|
| `minWage` | `state_wage_minimums.min_monthly_ctc` for the employee's `state` × `zone` (default `zone1`) × designation `skill_level` (default `UNSKILLED`). This is the same lookup `assertCtcMeetsWageMinimum` in `employees.js` uses, **without** the client cushion. Not found → Send blocked ("Minimum wage not configured for …"). |
| `gratuityApplicable` | new `clients.gratuity_applicable` |
| `insuranceMonthly` | `clients.insurance_amount` when `insurance_applicable`, else 0 (treated as monthly) |

The full breakdown and its inputs are stored with each sent letter.

## 9. Data model

### 9.1 `clients`

- `gratuity_applicable boolean not null default false`.
- Toggle on `ClientForm` next to Insurance.
- Carried through the client create/update APIs, the client CSV import/export where client flags are carried, and the client config activity log.

### 9.2 `offer_letter_templates` (new)

| Column | Notes |
|---|---|
| `id uuid pk`, `version int unique` | |
| `docx_path text` | in the private bucket |
| `placeholders text[]` | found on upload |
| `is_active boolean` | partial unique index: at most one active |
| `uploaded_by`, `uploaded_at`, `activated_by`, `activated_at` | |
| `original_filename text` | |

### 9.3 `offer_letters` (new)

One row per send; history is kept.

| Column | Notes |
|---|---|
| `id uuid pk`, `employee_id`, `client_id`, `version int` (per employee) | |
| `template_id uuid fk` | template version used. Signing re-renders with **this** template, so later template changes don't affect pending letters |
| `status text` | `SENT`, `SIGNED`, `SUPERSEDED` (expiry derived from `expires_at`) |
| `sent_at`, `sent_by`, `sent_by_role`, `expires_at` (= `sent_at + 24h`) | |
| `values jsonb` | every placeholder value used, plus the change-detection inputs from §6.4 |
| `ctc_annual numeric`, `ctc_source text` (`ENTERED`/`CALCULATED`), `salary_breakdown jsonb` | |
| `pdf_path text`, `content_hash text` | SHA-256 of canonical JSON (`template_id`, `values`) |
| `email_status`, `email_error` | |
| `signed_at`, `signature_method` (`DRAWN`/`TYPED`), `signature_image_path`, `signed_pdf_path`, `signer_mobile`, `signer_ip`, `signer_user_agent`, `signed_pdf_hash` | set on signing |

At most one non-`SUPERSEDED` row per employee (partial unique index). A new send marks the previous row `SUPERSEDED`.

The employee-list APIs behind the PM and PL pages add an `offer_letter` summary per employee: status, sent_at, expires_at, signed_at, details_changed.

### 9.4 Storage

New **private** bucket `offer-letters`:

- `templates/v<version>.docx`
- `<employee_id>/v<n>/offer-letter.pdf`
- `<employee_id>/v<n>/signature.png`
- `<employee_id>/v<n>/offer-letter-signed.pdf`

Access is only through backend-issued signed URLs (10 min) or streamed by the backend.

### 9.5 Mail tracking

The `mail_send_events.mail_type` check gains `offer_letter` and `offer_letter_signed`. These are logged like onboarding mails and appear in the Mail Tracker.

## 10. APIs

**Super Admin:**

- `GET /super-admin/offer-letter-templates`: list versions and the active one.
- `POST /super-admin/offer-letter-templates`: multipart `.docx` upload. Validates placeholders, stores the file, creates an inactive version, and returns the found and unknown placeholders.
- `GET /super-admin/offer-letter-templates/:id/preview`: renders the PDF with sample data.
- `POST /super-admin/offer-letter-templates/:id/activate`
- `GET /super-admin/offer-letter-templates/:id/download`

**PM / PL / Super Admin**, with the same client-access checks those roles already have on employees:

- `GET /employees/:id/offer-letter/preview`: values, CTC breakdown and any blocking problems, plus a rendered PDF (streamed, not stored).
- `POST /employees/:id/offer-letter/send`: re-validates the gates, renders, uploads, inserts the row (superseding the previous one), emails and logs.
- `GET /employees/:id/offer-letter`: latest row summary and a signed URL (the signed PDF if signed, else unsigned).

**Public**, using the existing status session (`mobile` + `session_token`):

- `GET /public/onboarding/offer-letter`: latest non-superseded letter and a signed URL.
- `POST /public/onboarding/offer-letter/sign/send-otp`: refused if there's no letter, or it's expired or already signed.
- `POST /public/onboarding/offer-letter/sign`
  - Body: `otp`, `consent: true`, `signature_method`, `signature_png` (data URL, about 300 KB cap).
  - Re-checks expiry and that the row is still current, then verifies the OTP and stores the signature.
  - Re-renders from the row's `template_id` + stored `values` + signature + signed date, and converts to PDF.
  - Appends the audit page (§11), uploads, updates the row, and emails the employee and the sender.

### 10.1 Send gates (checked on preview and again on send)

1. `job_app_form.review_status = 'APPROVED'` and `payroll_review_status = 'PAYROLL_APPROVED'`.
2. Employee not exited.
3. Active template exists.
4. Every placeholder the template uses is resolvable (§7.1) and the CTC is computable (§8).
5. Employee email present.
6. No unresolved KYC name mismatch. Hook into the in-progress `kycNameMismatch` work; if it isn't merged when this is built, this gate is skipped.

## 11. Signing and integrity

- The signed PDF is **rendered from the stored `values` and `template_id`**, never from current employee data. Later edits can't change what the employee signs.
- After conversion, a final **audit page** is appended with `pdf-lib`. It shows:
  - letter id/version and template version;
  - employee name and masked signer mobile;
  - signed timestamp (IST), IP and user agent;
  - signature method and "OTP verified";
  - `content_hash`.
- `signed_pdf_hash` (SHA-256 of the final file) is stored, so any later change to the file is detectable.

## 12. Email attachments

- Extend `supabase/functions/send-attendance-email` to accept an optional `attachments: [{ filename, content (base64) }]` per recipient, passed through to Resend.
- Extend `invokeResendEmail` / `invokeResendEmailBatch` in `backend/src/utils/sendEmail.js` to forward them.
- Existing callers are unchanged.

## 13. Constraints and risks

- **Status sessions are in-memory** (`statusAuthByToken`). A backend restart logs the employee out mid-sign; they log in again.
- **Gotenberg** is a new container to run in every environment (local docker-compose, AWS). Conversion takes about 1–3 s.
- **Font fidelity:** if HR uses fonts that aren't installed in Gotenberg, the PDF will substitute them. The template page lists the supported fonts.
- **Minimum wage source:** `state_wage_minimums` values may differ from the xlsx "Min Wage" sheet, which uses the *adjusted semi-skilled* wage. The app table is the source of truth, and Super Admin keeps it current.
- **24 h validity** counts from the send, not from first view.

## 14. Template assets (in `backend/src/templates/offer-letter/`)

- `source.pdf`: the user-supplied offer letter (9 pages). It is the reference for the seed `.docx`; pages 1–8 are transcribed.
- `awign-logo.png`: the Awign letterhead logo, extracted from `source.pdf` (icon + wordmark recombined at their PDF positions, transparent background). It goes top-left on every page.
  - **Not** `frontend/public/logo.png`, which is the app's "SG" icon.
- `hr-signature.png`: the HR Head (Muhammed Rafi A P) signature, extracted from `source.pdf`, background made transparent. It appears in the seed template above the HR name on page 1 and page 8, as in the source.
  - The source image is low resolution (144×108 px), matching what the original PDF carries. HR can replace it with a sharper scan by uploading a new template version.

## 15. Calls made by Claude (open to correction)

- Gotenberg rather than LibreOffice in the backend image or an external API.
- `ctc_value` for Net Pay is treated as monthly, made visible in the preview.
- "Details changed" compares stored inputs, not recomputed CTC.
- Seed template v1 is built from the supplied PDF and loaded by a script or migration.
- Either PM or PL can send. Each send records `sent_by_role`.

## 16. Left to the builder

- Exact naming beyond what's listed, index choices, route file placement.
- Choice between `docx-templates` and `easy-template-x`.
- Signature pad implementation and typed-signature fonts (self-hosted).
- Modal, card and Super Admin page styling, following existing Tailwind patterns.
- Tests:
  - a backend smoke script for `salaryCalculator.js`, covering the sheet example, solver exactness, the Basic > 21000 branch, the min-wage floor branch, gratuity on/off and insurance;
  - template placeholder validation, covering unknown, missing-required and duplicate-signature cases;
  - the send-gate checks.
