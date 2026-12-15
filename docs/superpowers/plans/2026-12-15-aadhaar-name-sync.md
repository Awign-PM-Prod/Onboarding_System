# Aadhaar Name Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** the employee's name becomes their verified Aadhaar name, with PM confirmation for drastic changes.

**Architecture:** a pure decision helper (`planNameUpdate`) is shared by verification, PM review, rehire and the one-time script. Pending confirmation is derived from the two names, not stored.

**Tech Stack:** Express 5, Supabase JS, React 19, node:assert smoke scripts.

**Spec:** `docs/superpowers/specs/2026-12-15-aadhaar-name-sync-design.md`

## Global Constraints
- No migration, no new env variables, no commits unless the user asks.
- The Aadhaar name is stored exactly as returned.

## Review Focus
1. Relatives sharing an uncommon surname (Rahul Deshmukh → Amit Deshmukh) must need confirmation. Task 1.
2. Mohd/Mohammed prefix must not make different people match. Task 1.
3. Names in another script must need confirmation, not silently pass. Task 1.
4. Unverified or cleared Aadhaar details never change a name. Task 1.
5. A failed name update must not waste a successful Aadhaar verification. Task 2.

### Task 1: Decision helper
Files: `backend/src/utils/aadhaarNameSync.js`, `backend/scripts/smoke-aadhaar-name-sync.mjs`, `backend/package.json` (`smoke:aadhaar-name`).
- `isDrasticNameChange(oldName, newName) → boolean`
- `planNameUpdate(currentName, form) → { action: 'none' | 'update' | 'confirm', name }`
- `planRehireName({ currentName, typedName, form }) → string`
- [x] Failing test, implement, pass.

### Task 2: Verification, PM review, rehire, PM email
Files: `backend/src/routes/publicOnboarding.js`, `backend/src/routes/employees.js`.
- [x] Both verify handlers apply `update` plans and log `EMPLOYEE_NAME_UPDATED`.
- [x] `GET /:id/job-app-form` adds `form.name_change_pending: { current_name, aadhaar_name } | null`.
- [x] `POST /:id/form-review` with APPROVED requires `name_change_confirmed: true` when pending, then updates the name.
- [x] Rehire uses `planRehireName`.
- [x] PM submission email shows the pending name change.

### Task 3: Review screen
Files: `frontend/src/components/EmployeeFormResponseModal.jsx`, `frontend/src/pages/SuperAdminActivityPage.jsx` (activity filter).
- [x] Panel with both names, View Aadhaar card, and a confirmation tick that gates Approve.

### Task 4: One-time update
File: `backend/scripts/sync-names-from-aadhaar.mjs`.
- [x] Dry run by default; `--apply`; `--confirm=<id,id>`; `--out=<csv>`. Run the dry run only.
