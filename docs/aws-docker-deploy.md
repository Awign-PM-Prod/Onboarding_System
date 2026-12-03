# AWS Docker Deployment

This project is containerized with:

- `frontend` exposed on `8088` (ALB target: `awign-onboarding-system-frontend`)
- `backend` exposed on `8089` (Docker network / optional direct access)
- Public domain: `https://staffing-portal.awignhub.in`

The frontend image build uses the **repo root** as Docker context (`dockerfile: frontend/Dockerfile`) so Vite can resolve shared backend utils (`@obs/backend` → `backend/src`), e.g. the attendance calculator. Always run `docker compose` from the project root.

## 1) Prepare environment variables

Create or update:

- `backend/.env` (required for backend runtime secrets — this is what Docker Compose loads)
- repo-root `.env` (optional build arg: `VITE_API_BASE_URL`; leave empty for same-origin `/api`)
- `frontend/.env` (local Vite only; **ignored** by Docker image build)

The browser talks only to the Express API. Supabase URL/keys live in `backend/.env` only — do **not** put `VITE_SUPABASE_*` in frontend or root `.env`.

Example repo-root `.env` on the server:

```bash
# Same-origin under https://staffing-portal.awignhub.in (nginx proxies /api → backend)
VITE_API_BASE_URL=
```

Then rebuild the frontend (build-args only apply on build):

```bash
docker compose build --no-cache frontend
docker compose up -d frontend
```

If you keep a copy under `deployed env/`, copy secrets into place on the server:

```bash
# on your Mac:
# scp "deployed env/backend" ubuntu@HOST:~/Onboarding_System/backend/.env
# scp "deployed env/frontend" ubuntu@HOST:~/Onboarding_System/.env
```

At minimum, backend needs:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (full JWT — must not be truncated)
- `PORT=8089`
- `CORS_ORIGIN=https://staffing-portal.awignhub.in,http://<your-aws-host>:8088`
- `FRONTEND_URL=https://staffing-portal.awignhub.in`

`CORS_ORIGIN` may contain a comma-separated list when both the public domain and raw port URL need to work.

If the backend container is **unhealthy**, check logs first:

```bash
docker compose logs backend --tail=100
docker compose ps
```

Common causes:

1. Missing / empty `backend/.env` → process exits (`SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set`)
2. Old healthcheck used `wget` (not in `node:20-alpine`) → fixed to use Node `fetch`
3. `npm start` used `node --use-system-ca`, which **Node 20 does not support** → process exits immediately (`bad option: --use-system-ca`). Production CMD is now `node src/index.js`. Domain / CORS does **not** affect the localhost healthcheck.

## 2) Build and start on the EC2 host

From project root:

```bash
docker compose build
docker compose up -d
```

Check status and logs:

```bash
docker compose ps
docker compose logs -f backend
docker compose logs -f frontend
```

## 3) Open ports in AWS

In your EC2 Security Group, allow inbound TCP:

- `8088` from the ALB security group (required for target health + traffic)
- `8089` only if you want direct backend access (not required when using nginx `/api` proxy)

If ALB target health is **Unhealthy** while `curl http://127.0.0.1:8088/health` works on the instance, the usual cause is missing SG inbound on `8088` from the ALB.

## 4) Update deployment

After pulling latest code on EC2:

```bash
docker compose down
docker compose build --no-cache
docker compose up -d
```

## 5) Frontend API base URL

By default, leave `VITE_API_BASE_URL` empty. Browser requests use same-origin paths like `/api/me`, and the frontend container's Nginx proxy sends them to the backend service on the Docker network.

Auth also goes through the API (`POST /api/auth/login`, `/api/auth/refresh`, `/api/auth/logout`).

Avoid setting `VITE_API_BASE_URL` to `/api` or `https://.../api`; older builds with that value generated requests like `/api/api/me`.

## 6) Offer letters (migration, seed, email function)

Offer letters are generated from a Word template and turned into a PDF **inside the backend, in pure JavaScript** (mammoth reads the .docx, pdfmake draws the PDF). No LibreOffice, no extra container, no change to the Docker setup. The PDF keeps the template's content and structure (bold/italic/underline, alignment, tables, images, page breaks, "(i)" clause labels) and draws the Awign letterhead (logo + office addresses) on every page; exact Word spacing, fonts and Word headers/footers are not reproduced.

One-time setup, in this order:

1. **Database:** apply `supabase/migrations/20261202120000_job_app_form_kyc_name_mismatch.sql`, then `supabase/migrations/20261203120000_offer_letters.sql` (tables `offer_letter_templates`, `offer_letters`, function `create_offer_letter`, private bucket `offer-letters`, `clients.gratuity_applicable`, Mail Tracker types).
2. **Email attachments:** redeploy the mailer edge function: `npx supabase functions deploy send-attendance-email`. **Do this before deploying the backend**: the old function silently drops attachments, so offer emails would go out without the PDF while still being logged as sent.
3. **Seed template v1:** from `backend/` with `.env` pointing at the same project: `node scripts/seed-offer-letter-template.mjs` (skips if a template already exists). Super Admin can upload newer versions under **Offer Letter Template**.
4. **Deploy:** `docker compose up -d --build` as usual.

Smoke checks (from `backend/`): `npm run smoke:salary`, `npm run smoke:offer-rules`, `npm run smoke:offer-template`, `npm run smoke:offer-pdf`, `npm run smoke:offer-emails`, `npm run smoke:offer-service`.
