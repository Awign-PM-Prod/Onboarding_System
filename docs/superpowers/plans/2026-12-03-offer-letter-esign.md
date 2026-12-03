# Offer Letter Upload, Send & In-App E-Sign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** This feature lets Super Admin upload a Word offer-letter template. Once PM and PL have both approved an employee, either of them can preview the filled letter and send it. The employee receives it by email and on `/onboarding-status`, and e-signs it there with signature + consent + mobile OTP.

**Architecture:**
- Pure backend modules hold all decisions: the salary calculator, placeholder values, send gates, change detection and signability.
- They are unit-tested with the repo's `node:assert` smoke scripts.
- A thin service module orchestrates Supabase (tables, private bucket), template filling (`easy-template-x`), PDF conversion (Gotenberg container), the audit page (`pdf-lib`) and email (Resend edge function with attachments).
- Express routes and React components are thin layers over those.

**Tech Stack:** Node 20 ESM + Express 5, Supabase (Postgres + Storage + Edge Functions/Deno), `easy-template-x`, `pdf-lib`, `docx` (dev, seed only), Gotenberg 8 (docker), React 19 + Vite + Tailwind, Vitest (frontend).

**Spec:** `docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md`. Read it before any task; section numbers below (§) refer to it.

## Global Constraints

**Branch and commits**
- Work on branch `feat/offer-letter-esign`, never on `main`.
- The working tree contains the user's **uncommitted KYC name-mismatch work**: `backend/src/utils/kycNameMismatch.js`, migration `20261202120000_job_app_form_kyc_name_mismatch.sql`, and edits to `employees.js`, `publicOnboarding.js`, `EmployeeTable.jsx`, `EmployeeFormResponseModal.jsx`, `OnboardingForm.jsx`, `kyc-document-validate`.
  - Never stage or revert those changes. Stage only the hunks/files each task names (`git add -p` for shared files).

**Letter rules**
- Send gate: `job_app_form.review_status === 'APPROVED'` **and** `job_app_form.payroll_review_status === 'PAYROLL_APPROVED'`, employee `onboarding_status !== 'EXITED'`.
- Roles that may preview/send: `PROGRAM_MANAGER` for clients they manage, `PAYROLL_LEAD`, `SUPER_ADMIN`. Use the existing `fetchOwnedClient(req, clientId)` in `employees.js`.
- Letter validity: `expires_at = sent_at + 24 h`.
- Name on letter: `job_app_form.aad_name`.
- Date format: `23-November-2026` (day 2-digit, full English month, 4-digit year).
  - Timestamps are converted to `Asia/Kolkata` first.
  - Date-only `YYYY-MM-DD` values are formatted without timezone conversion.
- `{{annual_ctc}}` format: 2 decimals, no thousands grouping (`254568.00`). `{{monthly_ctc}}` is an integer, no grouping.
- Net Pay `ctc_value` is **monthly**.
- Placeholder delimiters: `{{` and `}}`.
- Placeholder set (exact names): `letter_date, salutation, employee_name, designation, city, date_of_joining, contract_end_date, contract_tenure, client_name, annual_ctc, monthly_ctc, employee_signature, signed_date`.
  - Required in every template: `employee_name, annual_ctc, employee_signature`.
  - May be empty at render: `salutation, employee_signature, signed_date`.

**Storage, email and limits**
- Private bucket `offer-letters`.
- Object paths:
  - `templates/v<version>.docx`
  - `<employee_id>/<letter_id>/offer-letter.pdf`
  - `<employee_id>/<letter_id>/signature.png`
  - `<employee_id>/<letter_id>/offer-letter-signed.pdf`
  - Spec §9.4 said `v<n>`; the letter id replaces it so the path exists before the row's version is assigned.
- Signed URLs live 600 s.
- Template upload: `.docx` only, ≤ 5 MB. Signature PNG ≤ 300 KB decoded.
- Mail types `offer_letter` and `offer_letter_signed`, written via `logMailSendEvents` in `backend/src/utils/mailSendEvents.js`.
- Emails, exact subjects:
  - on send → employee: `Your offer letter from Awign`
  - on sign → employee + sender: `Offer letter signed — <employee_name>`
- Gotenberg base URL comes from env `GOTENBERG_URL`: docker `http://gotenberg:3000`, local `http://localhost:3000`.
- Status page link in emails: `${FRONTEND_URL}/onboarding-status`. `FRONTEND_URL` is the env already read in `employees.js:60`.

**Backend tests**
- Each pure module has `backend/scripts/smoke-<name>.mjs` using `node:assert/strict`, wired as an `npm run smoke:<name>` script in `backend/package.json`.
- Frontend helpers get Vitest files next to them (`*.test.js`).

## Review Focus

1. **Net Pay too low for the minimum wage** (the Basic floor makes every valid remuneration's net exceed the target): the solver must return `{ ok: false, error }`, never a negative HRA/Conveyance or an endless loop. Test in Task 3.
2. **PM and PL click Send at the same moment:** exactly one letter becomes current. The other caller gets HTTP 409 "Offer letter was just sent by someone else — refresh", not a 500. Test (`mapOfferLetterDbError`) in Task 9.
3. **Employee double-taps Sign, or signs right at expiry:** the second request gets "already signed", and a request at or after `expires_at` gets "expired". Neither produces a second signed PDF. Tests (`assertSignable`) in Task 4, and a conditional update in Task 11.
4. **Signature payload that isn't a PNG, is a huge data URL, or is empty:** returns 400 with a clear message, and nothing is stored. Test (`parseSignaturePng`) in Task 4.
5. **Values with `& < > "` or very long text** (client entity, Aadhaar name) must fill the docx without corrupting the XML. Test in Task 5.

---

### Task 1: Database migration

**Files:**
- Create: `supabase/migrations/20261203120000_offer_letters.sql`

**Interfaces:**
- Produces:
  - `clients.gratuity_applicable boolean not null default false`
  - tables `offer_letter_templates` (§9.2) and `offer_letters` (§9.3)
  - private bucket `offer-letters`
  - `mail_send_events.mail_type` allowing `offer_letter`, `offer_letter_signed`
  - SQL function `public.create_offer_letter(p jsonb) returns public.offer_letters`

- [ ] **Step 1: Write the migration.** Columns exactly as spec §9.2 / §9.3, plus:
  - `offer_letter_templates`: `version int not null unique`, `is_active boolean not null default false`. Partial unique index `offer_letter_templates_one_active` on `(is_active) where is_active`.
  - `offer_letters`:
    - `id uuid primary key` (no default; the app supplies it)
    - `template_id uuid not null references offer_letter_templates(id)`
    - `version int not null`
    - `status text not null check (status in ('SENT','SIGNED','SUPERSEDED'))`
    - `sent_by_role text not null`
    - `values jsonb not null`
    - `change_inputs jsonb not null`
    - `salary_breakdown jsonb`
    - partial unique index `offer_letters_one_current` on `(employee_id) where status <> 'SUPERSEDED'`
    - index on `(employee_id, sent_at desc)`
  - Bucket: `insert into storage.buckets (id, name, public) values ('offer-letters','offer-letters', false) on conflict (id) do update set public = false;`
  - `mail_send_events`: drop and re-add its `mail_type` check with the existing values + `offer_letter`, `offer_letter_signed`. Read the current constraint name and values from `20261012180000_mail_send_events.sql` and any later migration that altered it.
  - `create_offer_letter(p jsonb)`, `language plpgsql`, `security definer`:
    1. `update offer_letters set status='SUPERSEDED' where employee_id = (p->>'employee_id')::uuid and status <> 'SUPERSEDED';`
    2. Compute `version = coalesce(max(version),0)+1` for that employee.
    3. Insert from `p` (all columns of §9.3 that exist at send time) and return the row.
    - A concurrent second call fails with unique violation `23505` on `offer_letters_one_current`. That's intended.

- [ ] **Step 2: Apply and verify.**
  - Run: `npx supabase db push` (or apply through the SQL editor if the user prefers; ask).
  - Then run, in SQL:

    ```sql
    select column_name from information_schema.columns where table_name='clients' and column_name='gratuity_applicable';
    select public from storage.buckets where id='offer-letters';
    ```

  - Expected: one row `gratuity_applicable`; `public = false`.

- [ ] **Step 3: Commit.**

  ```bash
  git add supabase/migrations/20261203120000_offer_letters.sql
  git commit -m "feat(db): offer letter tables, private bucket, gratuity flag"
  ```

### Task 2: Per-client Gratuity toggle

**Files:**
- Modify: `backend/src/routes/clients.js` (create/update body parsing and select lists: wherever `insurance_applicable` is read and written)
- Modify: `backend/src/utils/clientCsv.js` and `frontend/src/lib/clientCsv.js`, only if they carry `insurance_applicable`
- Modify: `frontend/src/pages/ClientForm.jsx` (state default near line 52, load near 152, field next to the Insurance toggle near 747)
- Modify: the client config activity-log diff, if `insurance_applicable` appears in `backend/src/utils/clientPolicyDiff.js` or `orgActivityLog.js` calls

**Interfaces:**
- Produces: `clients.gratuity_applicable` round-trips through `GET/POST/PUT /api/clients` as a boolean.

- [ ] **Step 1:** Add `gratuity_applicable` everywhere `insurance_applicable` is parsed, persisted, selected or exported, coerced with the same boolean helper.
- [ ] **Step 2:** Add a "Gratuity applicable" Yes/No toggle to `ClientForm.jsx`, styled like the Insurance toggle, defaulting to No.
- [ ] **Step 3: Verify.**
  - Run `npm run dev` in `backend` and `frontend`.
  - Edit a client, set Gratuity = Yes, save, reload. Expected: still Yes.
  - Run `npm run lint` in `frontend`. Expected: no new errors.
- [ ] **Step 4: Commit** with `git add -p` on the touched files: `feat(clients): gratuity applicable toggle`.

### Task 3: Salary calculator

**Files:**
- Create: `backend/src/utils/salaryCalculator.js`
- Create: `backend/scripts/smoke-salary-calculator.mjs`
- Modify: `backend/package.json`: add `"smoke:salary": "node scripts/smoke-salary-calculator.mjs"`

**Interfaces:**
- Produces:
  - `pct(amount: number, basisPoints: number): number`: round-half-up of `amount × bp / 10000` using integer math.
  - `computeSalaryFromRemuneration({ remuneration, minWage, gratuityApplicable, insuranceMonthly }): Breakdown`
  - `solveSalaryFromNetPay({ netPay, minWage, gratuityApplicable, insuranceMonthly }): { ok: true, breakdown: Breakdown } | { ok: false, error: string }`
  - `Breakdown` = `{ remuneration, basic, hra, conveyance, bonus, gross, employerPf, edli, epfAdmin, employerEsi, employerLwf, gratuity, ctc, employeePf, employeeEsi, professionalTax, employeeLwf, insurance, totalDeductions, netPay, valid }`. All monthly integers; `valid = gross - basic - bonus >= 0`.

- [ ] **Step 1: Write the failing test** `smoke-salary-calculator.mjs`:

  ```js
  // Sheet example (Salary Calculator.xlsx, Calculator sheet)
  const a = computeSalaryFromRemuneration({ remuneration: 40000, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
  assert.deepEqual(
    [a.basic, a.hra, a.conveyance, a.bonus, a.gross, a.employerPf, a.edli, a.epfAdmin, a.employerEsi, a.gratuity, a.ctc, a.employeePf, a.employeeEsi, a.netPay],
    [20000, 10000, 5934, 1666, 37600, 2400, 100, 100, 650, 962, 41812, 2400, 150, 35050]);
  // Basic > 21000: bonus/ESI off, PF/EDLI/admin capped
  const b = computeSalaryFromRemuneration({ remuneration: 50000, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
  assert.deepEqual([b.basic, b.employerPf, b.bonus, b.hra, b.conveyance, b.edli, b.epfAdmin, b.employerEsi, b.gratuity, b.ctc, b.employeeEsi, b.netPay],
    [25000, 3000, 0, 12500, 9500, 125, 125, 0, 1203, 51453, 0, 44000]);
  // Min-wage floor + insurance, gratuity off
  const c = computeSalaryFromRemuneration({ remuneration: 20000, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 257 });
  assert.deepEqual([c.basic, c.employerPf, c.gross, c.bonus, c.hra, c.conveyance, c.edli, c.employerEsi, c.gratuity, c.ctc, c.employeeEsi, c.netPay],
    [11720, 1406, 18594, 976, 5860, 38, 59, 381, 0, 20499, 88, 16843]);
  // Solver round-trips exactly
  const s = solveSalaryFromNetPay({ netPay: 35050, minWage: 7200, gratuityApplicable: true, insuranceMonthly: 0 });
  assert.equal(s.ok, true); assert.equal(s.breakdown.ctc, 41812); assert.equal(s.breakdown.netPay, 35050);
  // Solver exactness across a range: netPay always equals target, all components non-negative
  for (let n = 12000; n <= 60000; n += 137) {
    const r = solveSalaryFromNetPay({ netPay: n, minWage: 11720, gratuityApplicable: true, insuranceMonthly: 257 });
    assert.equal(r.ok, true, `net ${n}`); assert.equal(r.breakdown.netPay, n);
    assert.ok(r.breakdown.hra >= 0 && r.breakdown.conveyance >= 0);
    assert.equal(r.breakdown.ctc, r.breakdown.gross + r.breakdown.employerPf + r.breakdown.edli + r.breakdown.epfAdmin + r.breakdown.employerEsi + r.breakdown.employerLwf + r.breakdown.gratuity);
  }
  // Review Focus 1: net below what the minimum wage allows
  const low = solveSalaryFromNetPay({ netPay: 5000, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 0 });
  assert.equal(low.ok, false); assert.match(low.error, /below the minimum/i);
  assert.equal(solveSalaryFromNetPay({ netPay: 0, minWage: 11720, gratuityApplicable: false, insuranceMonthly: 0 }).ok, false);
  console.log('smoke-salary-calculator: ok');
  ```

- [ ] **Step 2: Run to verify failure.** `cd backend && npm run smoke:salary`. Expected: fails with module not found.
- [ ] **Step 3: Implement** using the formulas in spec §8.1 verbatim.
  - Rates in basis points: 50% = 5000, 12% = 1200, 8.33% = 833, 0.5% = 50, 3.25% = 325, 0.75% = 75, 4.81% = 481.
  - Caps: PF 3000, EDLI 125, EPF admin 125. Threshold: `basic > 21000` turns bonus and both ESIs off.
  - `pct(a, bp) = Math.floor((a * bp * 2 + 10000) / 20000)` (exact half-up for non-negative integers).
  - Solver:
    1. Search integer R in `[0, 2 * netPay + 20000]`.
    2. Restrict to `valid` breakdowns.
    3. Binary-search, then scan ±10 around the hit for the largest valid R with `netPay(R) <= target`.
    4. If none exists, or the smallest valid R already has `netPay > target`, return `{ ok: false, error: 'Net Pay ₹<n> is below the minimum possible for this minimum wage' }`.
    5. Otherwise add `target - netPay(R)` to `conveyance`, `gross`, `ctc` and `netPay`.
- [ ] **Step 4: Run to verify pass.** `npm run smoke:salary`. Expected: `smoke-salary-calculator: ok`.
- [ ] **Step 5: Commit.** `git add backend/src/utils/salaryCalculator.js backend/scripts/smoke-salary-calculator.mjs backend/package.json && git commit -m "feat: salary calculator ported from Salary Calculator.xlsx"`

### Task 4: Offer-letter rules (values, gates, change detection, signability)

**Files:**
- Create: `backend/src/utils/offerLetterRules.js`
- Create: `backend/scripts/smoke-offer-letter-rules.mjs`
- Modify: `backend/package.json`: add `"smoke:offer-rules": "node scripts/smoke-offer-letter-rules.mjs"`

**Interfaces:**
- Consumes: `solveSalaryFromNetPay` (Task 3); `kycUnverifiedDocs(form): string[]` from `backend/src/utils/kycNameMismatch.js`. If that file isn't on the branch when you start, inline a stub returning `[]`, with a `// TODO kycNameMismatch` comment, and tell the user.
- Produces:
  - `OFFER_LETTER_PLACEHOLDERS: Array<{ name: string, required: boolean, mayBeEmpty: boolean }>`, the 13 names from Global Constraints.
  - `formatLetterDate(input: Date | string): string`
  - `salutationFromGender(gender: string | null): 'Mr.' | 'Ms.' | ''`. Accepts `M`/`MALE`/`F`/`FEMALE`, case-insensitive.
  - `computeLetterCtc({ employee, client, minWage }): { ok: true, ctcAnnual: number, ctcMonthly: number, source: 'ENTERED' | 'CALCULATED', breakdown: Breakdown | null, inputs: object } | { ok: false, error: string }`
  - `buildOfferLetterValues({ employee, form, client, ctc, now: Date }): Record<string, string>`. `employee_signature` and `signed_date` are `''`.
  - `findMissingValues(values, templatePlaceholders: string[]): string[]`. Names used by the template whose value is empty and not `mayBeEmpty`.
  - `checkSendGates({ employee, form, activeTemplate }): string[]`. Human-readable problems, empty means OK.
  - `changeDetectionInputs({ employee, form, client }): object`. Keys per spec §6.4.
  - `detailsChanged(stored: object, current: object): boolean`
  - `contentHash({ templateId: string, values: object }): string`. SHA-256 hex of canonical JSON with recursively sorted keys.
  - `letterState(letter | null, now: Date): 'NONE' | 'SENT' | 'EXPIRED' | 'SIGNED'`
  - `assertSignable(letter | null, now: Date): string | null`. Returns an error message or null.
  - `parseSignaturePng(dataUrl: string): { ok: true, buffer: Buffer } | { ok: false, error: string }`
  - `maskMobile(mobile): string` → `******1234`

- [ ] **Step 1: Write the failing test.** Fixtures are plain objects shaped like the DB rows: `employees` (name, designation, date_of_joining, pay_type, ctc_type, ctc_value, state, zone, onboarding_status, email), `job_app_form` (aad_name, aad_gender, pd_city, review_status, payroll_review_status), `clients` (entity, contract_end_date, open_ended_contract, gratuity_applicable, insurance_applicable, insurance_amount). Assertions:

  ```js
  assert.equal(formatLetterDate('2026-11-23'), '23-November-2026');
  assert.equal(formatLetterDate(new Date('2026-11-22T19:00:00Z')), '23-November-2026'); // IST rollover
  assert.equal(salutationFromGender('F'), 'Ms.'); assert.equal(salutationFromGender('Male'), 'Mr.'); assert.equal(salutationFromGender(''), '');
  // CTC entered
  assert.deepEqual(pick(computeLetterCtc({ employee: { pay_type: 'CTC', ctc_type: 'MONTHLY', ctc_value: 21214 }, client, minWage: 11720 }), ['ok','ctcAnnual','source']), { ok: true, ctcAnnual: 254568, source: 'ENTERED' });
  assert.equal(computeLetterCtc({ employee: { pay_type: 'CTC', ctc_type: 'ANNUAL', ctc_value: 254568 }, client, minWage: null }).ctcAnnual, 254568);
  // Net pay → calculated (gratuity on, insurance 0) matches the sheet
  const n = computeLetterCtc({ employee: { pay_type: 'NET_PAY', ctc_value: 35050 }, client: { ...client, gratuity_applicable: true, insurance_applicable: false }, minWage: 7200 });
  assert.equal(n.source, 'CALCULATED'); assert.equal(n.ctcMonthly, 41812); assert.equal(n.ctcAnnual, 501744);
  assert.match(computeLetterCtc({ employee: { pay_type: 'NET_PAY', ctc_value: 20000 }, client, minWage: null }).error, /minimum wage not configured/i);
  // Values
  const v = buildOfferLetterValues({ employee, form, client, ctc: { ctcAnnual: 254568, ctcMonthly: 21214 }, now: new Date('2026-11-23T05:00:00Z') });
  assert.equal(v.annual_ctc, '254568.00'); assert.equal(v.monthly_ctc, '21214'); assert.equal(v.employee_name, form.aad_name);
  assert.equal(v.client_name, client.entity); assert.equal(v.contract_tenure, '23-November-2026 to 31-July-2027');
  assert.equal(buildOfferLetterValues({ employee, form, client: { ...client, open_ended_contract: true, contract_end_date: null }, ctc, now }).contract_tenure, '23-November-2026 onwards');
  assert.deepEqual(findMissingValues({ ...v, city: '' }, ['city', 'salutation', 'employee_signature']), ['city']);
  // Gates
  assert.deepEqual(checkSendGates({ employee, form, activeTemplate: { id: 't' } }), []);
  assert.ok(checkSendGates({ employee, form: { ...form, payroll_review_status: 'PENDING_PAYROLL_LEAD' }, activeTemplate: { id: 't' } }).length === 1);
  assert.ok(checkSendGates({ employee: { ...employee, onboarding_status: 'EXITED' }, form, activeTemplate: { id: 't' } }).length >= 1);
  assert.match(checkSendGates({ employee, form, activeTemplate: null }).join(), /no offer letter template/i);
  assert.match(checkSendGates({ employee: { ...employee, email: '' }, form, activeTemplate: { id: 't' } }).join(), /email/i);
  // Change detection
  const ci = changeDetectionInputs({ employee, form, client });
  assert.equal(detailsChanged(ci, changeDetectionInputs({ employee, form, client })), false);
  assert.equal(detailsChanged(ci, changeDetectionInputs({ employee: { ...employee, ctc_value: 99999 }, form, client })), true);
  // Hash is key-order independent
  assert.equal(contentHash({ templateId: 't', values: { a: '1', b: '2' } }), contentHash({ templateId: 't', values: { b: '2', a: '1' } }));
  // Signability (Review Focus 3)
  const sent = { status: 'SENT', expires_at: '2026-11-24T05:00:00Z' };
  assert.equal(letterState(null, now), 'NONE'); assert.equal(letterState(sent, new Date('2026-11-24T04:59:59Z')), 'SENT');
  assert.equal(letterState(sent, new Date('2026-11-24T05:00:00Z')), 'EXPIRED');
  assert.match(assertSignable(sent, new Date('2026-11-24T05:00:00Z')), /expired/i);
  assert.match(assertSignable({ ...sent, status: 'SIGNED' }, now), /already signed/i);
  assert.equal(assertSignable(sent, new Date('2026-11-23T06:00:00Z')), null);
  // Signature payload (Review Focus 4)
  assert.equal(parseSignaturePng('data:image/png;base64,' + TINY_PNG_B64).ok, true);
  assert.equal(parseSignaturePng('data:image/jpeg;base64,/9j/4AAQ').ok, false);
  assert.equal(parseSignaturePng('').ok, false);
  assert.equal(parseSignaturePng('data:image/png;base64,' + Buffer.alloc(301 * 1024, 1).toString('base64')).ok, false);
  assert.equal(maskMobile('9876543210'), '******3210');
  ```

  Gate messages, exact strings:
  - `Form must be approved by PM and PL first`
  - `Employee has exited`
  - `No offer letter template uploaded yet`
  - `Employee email is missing`
  - `KYC name mismatch is not resolved`

- [ ] **Step 2:** `npm run smoke:offer-rules`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `offerLetterRules.js` per the interfaces.
  - `parseSignaturePng` checks the `data:image/png;base64,` prefix, decoded size ≤ 307200 bytes, and the PNG magic bytes `89 50 4E 47 0D 0A 1A 0A`.
  - `letterState` treats `now >= expires_at` as expired.
- [ ] **Step 4:** `npm run smoke:offer-rules`. Expected: `smoke-offer-letter-rules: ok`.
- [ ] **Step 5: Commit.** `feat: offer letter values, gates, change detection, signability rules`

### Task 5: Template scan, validate and fill (docx)

**Files:**
- Create: `backend/src/utils/offerLetterTemplate.js`
- Create: `backend/scripts/smoke-offer-letter-template.mjs`
- Modify: `backend/package.json`:
  - deps `easy-template-x`
  - devDeps `docx` (fixture generation)
  - script `"smoke:offer-template"`

**Interfaces:**
- Consumes: `OFFER_LETTER_PLACEHOLDERS` (Task 4).
- Produces:
  - `scanTemplatePlaceholders(docx: Buffer): Promise<string[]>`. Unique tag names.
  - `validateTemplatePlaceholders(names: string[]): { ok: boolean, unknown: string[], missingRequired: string[] }`
  - `fillTemplate(docx: Buffer, values: Record<string,string>, opts?: { signaturePng?: Buffer }): Promise<Buffer>`
    - `employee_signature` is an image tag when `signaturePng` is given, sized 140×50 px, otherwise empty text.
    - Every occurrence is filled.

- [ ] **Step 1: Write the failing test.** Build fixtures in-test with `docx`. Use one paragraph per run, and also a paragraph where `{{employee_name}}` is split across two `TextRun`s, to prove split-run handling.

  ```js
  const good = await makeDocx(['Dear {{salutation}} {{employee_name}}', 'CTC {{annual_ctc}}', 'Sign: {{employee_signature}}', 'Again {{employee_signature}}']);
  assert.deepEqual((await scanTemplatePlaceholders(good)).sort(), ['annual_ctc', 'employee_name', 'employee_signature', 'salutation']);
  assert.deepEqual(validateTemplatePlaceholders(['employee_name', 'annual_ctc', 'employee_signature', 'emp_nme']), { ok: false, unknown: ['emp_nme'], missingRequired: [] });
  assert.deepEqual(validateTemplatePlaceholders(['employee_name']).missingRequired.sort(), ['annual_ctc', 'employee_signature']);
  // Review Focus 5: special characters and long values survive
  const filled = await fillTemplate(good, { salutation: 'Ms.', employee_name: 'A & B <"Co">', annual_ctc: '254568.00', employee_signature: '' });
  const text = await docxPlainText(filled); // unzip word/document.xml, strip tags, decode entities
  assert.match(text, /Dear Ms\. A & B <"Co">/); assert.doesNotMatch(text, /\{\{/);
  const long = 'X'.repeat(500);
  assert.match(await docxPlainText(await fillTemplate(good, { salutation: '', employee_name: long, annual_ctc: '1.00', employee_signature: '' })), new RegExp(long));
  // Image signature: both occurrences become images
  const signed = await fillTemplate(good, { salutation: '', employee_name: 'A', annual_ctc: '1.00' }, { signaturePng: TINY_PNG });
  assert.equal(await countDocxImages(signed), 2);
  const split = await makeDocxSplitRun('{{employee_', 'name}}');
  assert.deepEqual(await scanTemplatePlaceholders(split), ['employee_name']);
  ```

- [ ] **Step 2:** `npm run smoke:offer-template`. Expected: FAIL.
- [ ] **Step 3: Implement** with `easy-template-x` `TemplateHandler`.
  - Delimiters `{{`/`}}`.
  - `parseTags` for scanning.
  - Image values use the library's image content type (`{ _type: 'image', source, format: 'image/png', width: 140, height: 50 }`).
  - Text values are passed as plain strings; the library escapes them.
- [ ] **Step 4:** `npm run smoke:offer-template`. Expected: `smoke-offer-letter-template: ok`.
- [ ] **Step 5: Commit.** `feat: offer letter docx template scan, validate, fill`

### Task 6: Seed template v1 (from `source.pdf`)

**Files:**
- Create: `backend/scripts/build-offer-letter-seed-docx.mjs`, which writes the file below using the `docx` package
- Create: `backend/src/templates/offer-letter/offer-letter-v1.docx` (generated, committed)
- Create: `backend/scripts/seed-offer-letter-template.mjs`, which uploads v1 and inserts the active row if no template exists
- Existing assets: `backend/src/templates/offer-letter/source.pdf`, `awign-logo.png`, `hr-signature.png`

**Interfaces:**
- Consumes: `scanTemplatePlaceholders`, `validateTemplatePlaceholders` (Task 5); `docxToPdf` (Task 7) for the visual check only.
- Produces: an `offer_letter_templates` row `version = 1, is_active = true` and object `templates/v1.docx`.

- [ ] **Step 1: Extract the source text** to transcribe from:

  ```bash
  python -c "import fitz,sys; d=fitz.open(sys.argv[1]); [print(f'=== page {i+1}\n'+p.get_text()) for i,p in enumerate(d)]" backend/src/templates/offer-letter/source.pdf > %TEMP%/offer-source.txt
  ```

  Use pages 1–8 only.
- [ ] **Step 2: Write the build script.** Reproduce pages 1–8 word for word in A4 with Cambria 10.5pt body:
  - **Header** on every page: `awign-logo.png` top-left, ~157×39 pt.
  - **Footer** on every page: the 3 office-address lines, centred, 8pt.
  - **Page 1:**
    - date line right-aligned
    - "OFFER LETTER" bold underlined
    - details table, 2 columns, bordered, rows in source order
    - body paragraphs
    - the HR signature block on the left: `hr-signature.png` ~85×49 pt above "Muhammed Rafi A P / HR – Head"
    - the employee block on the right: `{{employee_signature}}` above "{{salutation}} {{employee_name}} / Date: {{signed_date}}"
  - **Annexure 1** clauses 1–18 with their (i), (ii)… sub-items.
    - Clause 1(iv) reads `Fixed Annual Compensation: {{annual_ctc}}/-` (no Appendix reference).
    - Client name occurrences use `{{client_name}}`.
  - **Page 8:** company block with HR signature, "Place: Bangalore", acceptance line, "Name of Employee: {{salutation}} {{employee_name}}", "Signature: {{employee_signature}}", "Date: {{signed_date}}".
  - Placeholder mapping per spec §7.1:
    - every concrete value in the source → its placeholder
    - date of letter → `{{letter_date}}`
    - city → `{{city}}`
    - tenure row → `{{contract_tenure}}`
    - CTC row → `{{annual_ctc}}`
  - Signature dates: page 1 date under the employee name → `{{signed_date}}`; page 1 top date → `{{letter_date}}`.
- [ ] **Step 3: Generate and validate.**
  - `node scripts/build-offer-letter-seed-docx.mjs`, then a one-off: `node -e` calling `scanTemplatePlaceholders` + `validateTemplatePlaceholders` on the output.
  - Expected: `ok: true`, `unknown: []`.
- [ ] **Step 4: Visual check** (after Task 7 is done, or with `docker run --rm -p 3000:3000 gotenberg/gotenberg:8`).
  - Convert v1 filled with sample values to PDF. Compare page by page with `source.pdf` pages 1–8 by rendering both with PyMuPDF to PNG and viewing them.
  - Expected: same text and order, logo on every page, footer on every page, 8 pages (±1 from font metrics).
- [ ] **Step 5: Write the seed script.**
  - If `offer_letter_templates` is empty: upload to `offer-letters/templates/v1.docx` and insert `{ version: 1, is_active: true, placeholders, original_filename: 'offer-letter-v1.docx', uploaded_by: <super admin id from --by flag or first SUPER_ADMIN user> }`.
  - Run: `node scripts/seed-offer-letter-template.mjs`. Expected: `Seeded offer letter template v1`, and a second run prints `Template already present, skipping`.
- [ ] **Step 6: Commit** the script, the docx and the seed script: `feat: seed offer letter template v1 from source PDF`

### Task 7: PDF conversion and audit page (Gotenberg + pdf-lib)

**Files:**
- Create: `backend/src/utils/offerLetterPdf.js`
- Create: `backend/scripts/smoke-offer-letter-pdf.mjs` (+ `"smoke:offer-pdf"` script)
- Modify: `docker-compose.yml`:
  - add service `gotenberg: image: gotenberg/gotenberg:8, restart: unless-stopped` (no published port)
  - backend `depends_on: gotenberg`
- Modify: `backend/.env.example`: `GOTENBERG_URL=http://gotenberg:3000` with a comment for local `http://localhost:3000`
- Modify: `backend/package.json`: dep `pdf-lib`
- Modify: `docs/aws-docker-deploy.md`: one paragraph on the new container

**Interfaces:**
- Produces:
  - `docxToPdf(docx: Buffer): Promise<Buffer>`
    - POST multipart to `${GOTENBERG_URL}/forms/libreoffice/convert`, field `files`, filename `letter.docx`, 60 s timeout.
    - Throws `Error('PDF conversion failed (<status>)')` with `statusCode = 502`.
  - `appendAuditPage(pdf: Buffer, audit: { letterId, letterVersion, templateVersion, employeeName, signerMobileMasked, signedAtIst, ip, userAgent, signatureMethod, contentHash }): Promise<Buffer>`
  - `sha256Hex(buf: Buffer): string`

- [ ] **Step 1: Write the failing test.**

  ```js
  const base = await PDFDocument.create(); base.addPage(); const one = Buffer.from(await base.save());
  const out = await appendAuditPage(one, { letterId: 'L1', letterVersion: 2, templateVersion: 1, employeeName: 'Amit Das', signerMobileMasked: '******3210', signedAtIst: '23-November-2026 16:12 IST', ip: '1.2.3.4', userAgent: 'UA', signatureMethod: 'DRAWN', contentHash: 'abc' });
  assert.equal((await PDFDocument.load(out)).getPageCount(), 2);
  assert.equal(sha256Hex(Buffer.from('a')), 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
  if (process.env.GOTENBERG_URL) {
    const pdf = await docxToPdf(await readFile('src/templates/offer-letter/offer-letter-v1.docx'));
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  } else console.log('GOTENBERG_URL unset: skipping conversion check');
  ```

- [ ] **Step 2:** `npm run smoke:offer-pdf`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The audit page is A4 with the heading "Electronic Signature Audit Trail", one labelled line per audit field and "Verified by mobile OTP", using Helvetica.
  - `fetch` + `FormData` + `Blob` (Node 20 globals).
- [ ] **Step 4: Verify.**
  - Run `docker run --rm -d -p 3000:3000 gotenberg/gotenberg:8`, then `GOTENBERG_URL=http://localhost:3000 npm run smoke:offer-pdf`.
  - Expected: `smoke-offer-letter-pdf: ok` with no skip message.
- [ ] **Step 5: Commit.** `feat: gotenberg pdf conversion and signature audit page`

### Task 8: Email attachments

**Files:**
- Modify: `supabase/functions/send-attendance-email/index.ts`: per-recipient optional `attachments: Array<{ filename: string, content: string /* base64 */ }>`, forwarded to the Resend body as `attachments`
- Modify: `backend/src/utils/sendEmail.js`: `invokeResendEmail` and `invokeResendEmailBatch` accept and forward `attachments` per recipient
- Create: `backend/src/utils/offerLetterEmails.js`
- Create: `backend/scripts/smoke-offer-letter-emails.mjs` (+ `"smoke:offer-emails"`)

**Interfaces:**
- Produces:
  - `invokeResendEmail({ ..., attachments?: Array<{ filename, content }> })`
  - `buildOfferLetterSentEmail({ employeeName, statusLink }): { subject, html, text }`
  - `buildOfferLetterSignedEmail({ employeeName }): { subject, html, text }`

- [ ] **Step 1: Write the failing test.**
  - Stub `globalThis.fetch` to capture the body, and set `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` to dummy values.
  - Call `invokeResendEmail({ toEmail: 'a@b.c', subject: 's', html: '<p>x</p>', attachments: [{ filename: 'offer-letter.pdf', content: 'JVBERg==' }] })`.
  - Assert the captured `recipients[0].attachments` deep-equals the input.
  - Assert `buildOfferLetterSentEmail({ employeeName: 'Amit', statusLink: 'https://x/onboarding-status' })`:
    - `subject === 'Your offer letter from Awign'`
    - `html` includes the link and "24 hours"
    - `text` includes the link
  - Assert `buildOfferLetterSignedEmail({ employeeName: 'Amit Das' }).subject === 'Offer letter signed — Amit Das'`.
  - Assert HTML-escaping of a name containing `<`.
- [ ] **Step 2:** `npm run smoke:offer-emails`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The email copy follows spec §6.5. HTML styling matches `send-onboarding-email`.
  - In the edge function, attachments are validated (filename non-empty, content non-empty string) and dropped otherwise.
- [ ] **Step 4:** `npm run smoke:offer-emails` passes. Then deploy the edge function: `npx supabase functions deploy send-attendance-email`. Ask the user before deploying.
- [ ] **Step 5: Commit.** `feat: email attachments for offer letters`

### Task 9: Offer-letter service and staff routes

**Files:**
- Create: `backend/src/services/offerLetterService.js`
- Create: `backend/scripts/smoke-offer-letter-service.mjs` (+ `"smoke:offer-service"`), covering the pure error mapper only
- Modify: `backend/src/routes/employees.js`:
  - three routes, placed before `router.get('/:id/job-app-form'…)` (line ~4274)
  - `offer_letter` summary in `router.get('/')` (line ~1449)
- Modify: `frontend/src/pages/SuperAdminMailTrackerPage.jsx` and the `mail-tracker` routes in `superAdmin.js`: label/filter the new types as "Offer letter" and "Offer letter signed", wherever `onboarding`/`staff_invite` are enumerated

**Interfaces:**
- Consumes: Tasks 3–8, `supabaseAdmin`, `logMailSendEvents`, `fetchOwnedClient`.
- Produces:
  - `mapOfferLetterDbError(err): Error`. Postgres `23505` → `statusCode 409`, message `Offer letter was just sent by someone else — refresh`. Anything else is rethrown unchanged.
  - `loadOfferLetterContext(employeeId: string, clientId: string): Promise<{ employee, form, client, activeTemplate, minWage }>`
    - `minWage` uses the same lookup as `assertCtcMeetsWageMinimum` (`employees.js:664`): `state_wage_minimums` by employee `state`, `zone || 'zone1'`, designation `skill_level || 'UNSKILLED'` via `fetchClientDesignationMap`, no cushion. Move that lookup into a shared exported helper `fetchMinMonthlyWage({ state, zone, skillLevel })` in `backend/src/utils/wageConfig.js`, and use it from both places.
  - `previewOfferLetter({ employeeId, clientId, withPdf: boolean }): Promise<{ values, ctc, problems: string[], pdf: Buffer | null }>`. Problems = gates + CTC error + `findMissingValues`. The PDF is rendered only when `problems` is empty.
  - `sendOfferLetter({ employeeId, clientId, actor: { id, role } }): Promise<OfferLetterSummary>`
  - `getLatestOfferLetter(employeeId): Promise<row | null>` (latest non-superseded)
  - `createSignedUrl(path): Promise<string>` (600 s)
  - `summarizeOfferLetters({ employees, formsByEmployeeId, client, now }): Promise<Map<employeeId, OfferLetterSummary>>`. One query for all current letters.
  - `OfferLetterSummary` = `{ id, status: 'SENT' | 'EXPIRED' | 'SIGNED', sent_at, expires_at, signed_at, sent_by_role, details_changed: boolean }`
- Routes, all `client_id` query/body param + `fetchOwnedClient` → 403:
  - `GET /api/employees/:id/offer-letter/preview?client_id=` → JSON `{ values, ctc: { annual, monthly, source, net_pay_monthly }, problems }`
  - `GET /api/employees/:id/offer-letter/preview.pdf?client_id=` → `application/pdf`; 422 `{ error: problems.join('; ') }` when blocked
  - `POST /api/employees/:id/offer-letter/send` body `{ client_id }` → `OfferLetterSummary`
  - `GET /api/employees/:id/offer-letter?client_id=` → `{ summary, url }` (signed PDF URL if signed, else unsigned)

- [ ] **Step 1: Write the failing test** for `mapOfferLetterDbError`:

  ```js
  const e = mapOfferLetterDbError({ code: '23505', message: 'duplicate key value violates unique constraint "offer_letters_one_current"' });
  assert.equal(e.statusCode, 409); assert.match(e.message, /just sent by someone else/);
  const other = new Error('boom'); assert.equal(mapOfferLetterDbError(other), other);
  ```

- [ ] **Step 2:** `npm run smoke:offer-service`. Expected: FAIL.
- [ ] **Step 3: Implement `sendOfferLetter`** in this order:
  1. `previewOfferLetter({ withPdf: false })`. Any problem → throw `statusCode 422`.
  2. Download the active template docx from the bucket, then `fillTemplate` → `docxToPdf`.
  3. Generate `letterId = crypto.randomUUID()` and upload the PDF to `<employee_id>/<letterId>/offer-letter.pdf` (`contentType: 'application/pdf'`, `upsert: false`).
  4. Call `supabaseAdmin.rpc('create_offer_letter', { p: {…} })` with:
     - `id`, `employee_id`, `client_id`, `template_id`
     - `status: 'SENT'`, `sent_at: now`, `sent_by: actor.id`, `sent_by_role: actor.role`, `expires_at: now + 24h`
     - `values`, `change_inputs: changeDetectionInputs(...)`
     - `ctc_annual`, `ctc_source`, `salary_breakdown`
     - `pdf_path`, `content_hash: contentHash({ templateId, values })`
     
     On error: remove the uploaded PDF, then throw `mapOfferLetterDbError(err)`.
  5. Send `buildOfferLetterSentEmail` with the PDF attached (base64), `statusLink = FRONTEND_URL + '/onboarding-status'`.
  6. Update `email_status` (`sent`/`failed`/`skipped`) and `email_error`.
  7. Call `logMailSendEvents([{ mail_type: 'offer_letter', send_kind: version > 1 ? 'resend' : 'send', status, recipient_email, recipient_name, actor_user_id, client_id, employee_id, error, meta: { letter_id } }])`.
  8. Email failure does **not** fail the send; the letter is still visible on the status page.

  `summarizeOfferLetters` computes `details_changed` with `detailsChanged(letter.change_inputs, changeDetectionInputs(current))`.
- [ ] **Step 4: Wire the routes.**
  - In `GET /` (line ~1449), add `aad_name, aad_gender, pd_city` to the `job_app_form` select. Fetch the client row once.
  - Attach `offer_letter: summaries.get(r.id) ?? null` to each output row.
- [ ] **Step 5: Verify.**
  - `npm run smoke:offer-service` passes.
  - Then, with backend + Gotenberg running and a test employee who is PM+PL approved, use Postman CLI or curl with a PM bearer token:
    1. `GET …/offer-letter/preview` → `problems: []` and the CTC.
    2. `GET …/preview.pdf` → opens as an 8-page PDF.
    3. `POST …/send` → summary `status: 'SENT'`.
    4. A second immediate `POST …/send` → new summary. The DB shows the old row `SUPERSEDED`.
    5. The test inbox receives the email with the attachment.
    6. An employee who isn't PL-approved gets `422` "Form must be approved by PM and PL first".
- [ ] **Step 6: Commit.** Use `git add -p backend/src/routes/employees.js` for only these hunks, plus the new files and `wageConfig.js`: `feat: offer letter preview/send service and staff routes`

### Task 10: Super Admin template management

**Files:**
- Modify: `backend/src/routes/superAdmin.js`: five routes (already behind `requireRole('SUPER_ADMIN')`), multer memory storage, 5 MB limit
- Modify: `frontend/src/lib/api.js`: `listOfferLetterTemplates`, `uploadOfferLetterTemplate(file)` (via `uploadRequest`), `activateOfferLetterTemplate(id)`, `downloadOfferLetterTemplate(id)` and `previewOfferLetterTemplate(id)` (both via `fileRequest`, returning a Blob)
- Create: `frontend/src/pages/SuperAdminOfferLetterTemplatePage.jsx`
- Modify: `frontend/src/App.jsx`: route `offer-letter-template` under `/super-admin`
- Modify: `frontend/src/components/SuperAdminLayout.jsx`: nav item "Offer Letter Template" after "Salary Config"

**Interfaces:**
- Consumes: `scanTemplatePlaceholders`, `validateTemplatePlaceholders`, `fillTemplate` (Task 5); `docxToPdf` (Task 7); `OFFER_LETTER_PLACEHOLDERS` (Task 4).
- Routes:
  - `GET /api/super-admin/offer-letter-templates` → `{ templates: [{ id, version, is_active, placeholders, original_filename, uploaded_at, uploaded_by_name, activated_at }], placeholders: OFFER_LETTER_PLACEHOLDERS }`
  - `POST /api/super-admin/offer-letter-templates` (multipart `file`)
    - Non-`.docx` or wrong mimetype → 400 `Upload a .docx file`. Over 5 MB → 400.
    - Validation fails → 422 `{ error, unknown, missingRequired }`.
    - Otherwise: version = max + 1, upload to `templates/v<version>.docx`, insert inactive → 201 template.
  - `GET /api/super-admin/offer-letter-templates/:id/preview` → PDF filled with fixed sample values (constant `SAMPLE_OFFER_LETTER_VALUES` exported from `offerLetterRules.js`, with `employee_signature` and `signed_date` empty).
  - `POST /api/super-admin/offer-letter-templates/:id/activate`
    - In order: set all `is_active=false`, then the target `true`.
    - Log with `logOrgActivityFromReq` (same pattern as salary-minimums).
  - `GET /api/super-admin/offer-letter-templates/:id/download` → the docx with `Content-Disposition: attachment; filename="offer-letter-v<version>.docx"`

- [ ] **Step 1: Implement routes.**
- [ ] **Step 2: Implement the page** per the spec §6.1 sketch:
  - active version line
  - upload button showing the recognised count, or the unknown/missing lists from a 422
  - copyable placeholder list
  - history table with Preview (opens the PDF blob in a new tab), Download, and Make active (with confirm)
  - empty state: "No template yet — upload a .docx"
- [ ] **Step 3: Verify.**
  - As Super Admin: upload `offer-letter-v1.docx` with one placeholder renamed to `{{emp_nme}}` → error lists `emp_nme`.
  - Upload the correct file → v2 appears inactive. Preview → PDF opens. Make active → v2 marked active, and the Task 9 preview now uses v2.
  - `npm run lint` in `frontend` shows no new errors.
- [ ] **Step 4: Commit.** `feat: super admin offer letter template upload, preview, activate`

### Task 11: Public routes: employee view and sign

**Files:**
- Modify: `backend/src/routes/publicOnboarding.js`:
  - extract `requireStatusSession`
  - add three routes after `router.get('/status'…)` (line ~3176)
  - new `offerSignOtpBySession` map next to `statusOtpBySession` (line ~332)
- Modify: `backend/src/services/offerLetterService.js`: add `signOfferLetter`

**Interfaces:**
- Consumes: `assertSignable`, `parseSignaturePng`, `maskMobile`, `formatLetterDate` (Task 4); `fillTemplate` (Task 5); `docxToPdf`, `appendAuditPage`, `sha256Hex` (Task 7); `buildOfferLetterSignedEmail` (Task 8); `getLatestOfferLetter`, `createSignedUrl` (Task 9).
- Produces:
  - `requireStatusSession({ mobile, employeeIdFilter, sessionToken }): Promise<employeeRow>`
    - Throws `statusCode` 400/401/403 with the exact messages already used in `GET /status`.
    - `GET /status` is refactored to call it, with no behaviour change.
  - `signOfferLetter({ employeeId, signatureMethod: 'DRAWN' | 'TYPED', signaturePng: Buffer, ip, userAgent, mobile }): Promise<OfferLetterSummary>`
  - Routes (all take `mobile`, `employee_id?`, `session_token`; query for GET, body for POST):
    - `GET /api/public/onboarding/offer-letter` → `{ letter: null }` or `{ letter: { id, status, state: letterState(...), sent_at, expires_at, signed_at, url } }`
    - `POST /api/public/onboarding/offer-letter/sign/send-otp`
      - `assertSignable` error → 400.
      - Otherwise `sendMobileOtpDelivery` and store `{ otp, expires: now + OTP_TTL_MS, letterId }` under `sessionKey(emp.id, mobile)` → `{ ok, delivery }` (+ demo message like `/status/send-otp`).
    - `POST /api/public/onboarding/offer-letter/sign` body `+ { otp, consent, signature_method, signature_png }`
      - `consent !== true` → 400 `Please accept the terms to sign`.
      - `signature_method` not DRAWN/TYPED → 400.
      - `parseSignaturePng` error → 400.
      - OTP missing/expired/wrong, or `letterId` ≠ current letter → 400 with the `/status/verify-otp` messages.
      - Delete the OTP entry on success, then `signOfferLetter`.
      - IP from `req.ip`. Set `app.set('trust proxy', true)` in `index.js` **only if** it isn't already set; check first and mention it in the commit.

- [ ] **Step 1: Implement `signOfferLetter`.**
  1. Re-read the current letter and run `assertSignable`. Error → 400.
  2. Load the template row by `letter.template_id` and download its docx.
  3. Build `values = { ...letter.values, signed_date: formatLetterDate(now) }`, then `fillTemplate(docx, values, { signaturePng })` → `docxToPdf` → `appendAuditPage({ letterId, letterVersion: letter.version, templateVersion, employeeName: values.employee_name, signerMobileMasked: maskMobile(mobile), signedAtIst, ip, userAgent, signatureMethod, contentHash: letter.content_hash })`.
  4. Upload `signature.png` and `offer-letter-signed.pdf` under `<employee_id>/<letter.id>/`.
  5. Conditional update:
     - `.update({ status: 'SIGNED', signed_at, signature_method, signature_image_path, signed_pdf_path, signed_pdf_hash: sha256Hex(pdf), signer_mobile: mobile, signer_ip: ip, signer_user_agent: userAgent }).eq('id', letter.id).eq('status', 'SENT').gt('expires_at', nowIso).select()`
     - Zero rows → remove the uploads and throw 409 `This offer letter was already signed or has expired`.
  6. Email the signed PDF to the employee and to the `sent_by` user's email (one call each, or one with cc). Log `offer_letter_signed`.
- [ ] **Step 2: Implement the routes and the `requireStatusSession` refactor.**
- [ ] **Step 3: Verify** with curl/Postman against a sent letter (demo OTP mode, `MOBILE_OTP_DEMO=true`):
  1. status `send-otp` → `verify-otp` → token.
  2. `GET offer-letter` → `state: 'SENT'` with a URL.
  3. sign `send-otp`, then `sign` with OTP `123123`, consent true and a small PNG → `status: 'SIGNED'`.
  4. Download the signed URL: the signature is visible on page 1 and page 8, plus the audit page.
  5. Repeat `sign` → 400 `already signed`.
  6. In SQL, set a second test letter's `expires_at` to the past → sign `send-otp` returns 400 `expired`.
  7. Existing `GET /status` still works.
- [ ] **Step 4: Commit.** Use `git add -p` for the `publicOnboarding.js` hunks: `feat: employee offer letter view and e-sign endpoints`

### Task 12: PM and PL UI: status cell, preview and send

**Files:**
- Create: `frontend/src/lib/offerLetterStatus.js`, `frontend/src/lib/offerLetterStatus.test.js`
- Create: `frontend/src/components/offerLetter/OfferLetterCell.jsx`, `frontend/src/components/offerLetter/OfferLetterPreviewModal.jsx`
- Modify: `frontend/src/lib/api.js`: `getOfferLetterPreview({ employeeId, clientId })`, `getOfferLetterPreviewPdf(...)` (Blob), `sendOfferLetter(...)`, `getOfferLetter(...)`
- Modify: `frontend/src/components/EmployeeTable.jsx` (PM onboarding table) and `frontend/src/pages/PayrollClientFinalApprovedEmployeesPage.jsx` (PL table): add an "Offer letter" column rendering `<OfferLetterCell>`

**Interfaces:**
- Consumes: the `offer_letter` field on `api.listEmployees` rows (Task 9); `form_review_status`, `form_payroll_review_status`, `onboarding_status` already on rows.
- Produces:
  - `canShowOfferLetter(row): boolean`
  - `offerLetterBadge(summary, now: Date): { label: string, tone: 'slate' | 'blue' | 'amber' | 'green', actions: Array<'preview' | 'view' | 'resend'>, changedWarning: boolean }`

- [ ] **Step 1: Write the failing Vitest:**

  ```js
  expect(canShowOfferLetter({ form_review_status: 'APPROVED', form_payroll_review_status: 'PAYROLL_APPROVED', onboarding_status: 'Form Submitted' })).toBe(true);
  expect(canShowOfferLetter({ form_review_status: 'APPROVED', form_payroll_review_status: 'PENDING_PAYROLL_LEAD' })).toBe(false);
  expect(canShowOfferLetter({ form_review_status: 'APPROVED', form_payroll_review_status: 'PAYROLL_APPROVED', onboarding_status: 'EXITED' })).toBe(false);
  const now = new Date('2026-12-03T10:00:00Z');
  expect(offerLetterBadge(null, now)).toMatchObject({ label: 'Offer: not sent', actions: ['preview'] });
  expect(offerLetterBadge({ status: 'SENT', sent_at: '2026-12-03T04:00:00Z', expires_at: '2026-12-04T04:00:00Z' }, now))
    .toMatchObject({ label: 'Sent · 03-Dec-2026 · expires in 18 h', actions: ['view', 'resend'] });
  expect(offerLetterBadge({ status: 'SENT', sent_at: '2026-12-01T04:00:00Z', expires_at: '2026-12-02T04:00:00Z' }, now).label).toBe('Offer expired');
  expect(offerLetterBadge({ status: 'SIGNED', signed_at: '2026-12-03T10:42:00Z' }, now).label).toBe('Signed · 03-Dec-2026 4:12 PM');
  expect(offerLetterBadge({ status: 'SIGNED', signed_at: '2026-12-03T10:42:00Z', details_changed: true }, now).changedWarning).toBe(true);
  ```

  Dates are shown in IST.
- [ ] **Step 2:** `cd frontend && npx vitest run src/lib/offerLetterStatus.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement the helper, then the components.**
  - `OfferLetterCell` shows the badge, the "⚠ Details changed since sent" line when `changedWarning`, and action buttons.
  - `OfferLetterPreviewModal`:
    - Loads preview JSON + PDF blob and shows the PDF in an `<iframe>` from `URL.createObjectURL`, revoked on close.
    - Shows the summary line: name · designation · DOJ · tenure · client · `₹<annual> / year`, plus `(calculated from Net Pay ₹<n> / month)` when `source === 'CALCULATED'`.
    - Lists `problems` and disables **Send to employee** when non-empty.
    - Resend of a SIGNED letter asks `This replaces the signed letter; the employee must sign again` first.
    - A 409 shows its message and refreshes the list.
  - Use `ModalOverlay` and the button styles from `frontend/src/lib/actionButtonStyles.js`.
- [ ] **Step 4: Verify.**
  - `npx vitest run src/lib/offerLetterStatus.test.js` passes; `npm run lint` is clean for the new files.
  - In the browser:
    - As PM: a PM+PL-approved employee shows "Offer: not sent". Preview shows the PDF, Send changes it to "Sent …".
    - As PL on the PL-approved page: the same employee shows "Sent …", and Resend works.
    - Change that employee's salary → "⚠ Details changed since sent" appears.
- [ ] **Step 5: Commit.** Use `git add -p` for `EmployeeTable.jsx`: `feat: PM/PL offer letter preview and send UI`

### Task 13: Employee UI: offer letter card and e-sign

**Files:**
- Create: `frontend/src/lib/offerLetterCard.js`, `frontend/src/lib/offerLetterCard.test.js`
- Create: `frontend/src/components/offerLetter/OfferLetterCard.jsx`, `SignOfferLetterModal.jsx`, `SignaturePad.jsx`
- Create: `frontend/public/fonts/` with two OFL handwriting fonts (Dancing Script, Great Vibes `.woff2`) + `@font-face` rules in `frontend/src/index.css`
- Modify: `frontend/src/lib/api.js`: `getPublicOfferLetter({ mobile, employeeId, sessionToken })`, `sendOfferLetterSignOtp(...)`, `signOfferLetter({ ..., otp, consent, signatureMethod, signaturePng })`
- Modify: `frontend/src/pages/OnboardingStatusPage.jsx`: render `<OfferLetterCard>` once `sessionToken` is set (near line 310), passing `mobile`, `employeeId`, `sessionToken`

**Interfaces:**
- Consumes: the public routes (Task 11).
- Produces: `offerLetterCardState(letter, now: Date): { kind: 'hidden' | 'sign' | 'expired' | 'signed', subtitle: string }`
  - `sign` → `Sent on 02-Dec-2026 · Sign by 03-Dec-2026 3:10 PM`
  - `signed` → `Signed on 03-Dec-2026 4:12 PM`
  - `expired` → `This offer has expired. Please contact your Program Manager.`
- `SignaturePad` props: `{ onChange(pngDataUrl | null) }`. A canvas using pointer events (mouse + touch, `touch-action: none`), with a Clear button. Exports a transparent-background PNG trimmed to the drawn bounds.
- Typed mode renders the Aadhaar name in the chosen font onto an offscreen canvas and exports a PNG.

- [ ] **Step 1: Write the failing Vitest** for `offerLetterCardState`:
  - `null` → `hidden`
  - SENT before expiry → `sign` with the exact subtitle
  - SENT at or after expiry → `expired`
  - SIGNED → `signed` with the exact subtitle

  Use fixed ISO times, displayed in IST.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement the helper and components.**
  - The modal flow:
    1. Letter shown in an iframe from the signed URL.
    2. Draw/Type tabs.
    3. Consent checkbox.
    4. **Send OTP & Sign**: OTP sent, then a 6-digit OTP input with **Confirm & Sign**.
    5. On success, close and refresh the card.
  - Errors from the API are shown inline. The button stays disabled until there's a signature and consent.
- [ ] **Step 4: Verify.**
  - Vitest passes; lint is clean.
  - In a mobile-width browser (DevTools 375 px): log in on `/onboarding-status` with a sent letter → card shows Sign. Draw with touch emulation, sign with demo OTP → card shows "Signed on …" with Download, and the PDF shows the signature on pages 1 and 8 plus the audit page.
  - Typed mode also produces a signed letter.
  - Expired letter → expired message, no Sign button.
- [ ] **Step 5: Commit.** `feat: employee offer letter card and in-app e-sign`

### Task 14: End-to-end check and deployment notes

**Files:**
- Modify: `docs/aws-docker-deploy.md`, covering:
  - the Gotenberg service
  - the `GOTENBERG_URL` env
  - the migration
  - running `seed-offer-letter-template.mjs` once
  - deploying `send-attendance-email`

- [ ] **Step 1:** Run every new smoke script and the frontend tests:

  ```bash
  cd backend && npm run smoke:salary && npm run smoke:offer-rules && npm run smoke:offer-template && GOTENBERG_URL=http://localhost:3000 npm run smoke:offer-pdf && npm run smoke:offer-emails && npm run smoke:offer-service
  cd ../frontend && npm test
  ```

  Expected: every smoke prints `ok`, and Vitest is all green.
- [ ] **Step 2: Full flow on local docker-compose** (`docker compose up --build`):
  1. Super Admin uploads/activates the template.
  2. PM approves, then PL approves.
  3. The PL previews and sends.
  4. The email arrives with the PDF.
  5. The employee logs in and signs.
  6. Both the employee and the PL get the signed email.
  7. The PM row shows Signed.
  8. Mail Tracker lists `offer_letter` and `offer_letter_signed`.
- [ ] **Step 3: Commit.** `docs: offer letter deployment notes`
