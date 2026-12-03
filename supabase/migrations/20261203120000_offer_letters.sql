-- Offer letters: Super Admin-uploaded Word templates, per-employee sent/signed letters,
-- private storage bucket, per-client gratuity flag, and mail tracker types.
-- Spec: docs/superpowers/specs/2026-12-02-offer-letter-esign-design.md

-- 1. Per-client gratuity flag (feeds the Net Pay -> CTC salary calculator).
alter table public.clients
  add column if not exists gratuity_applicable boolean not null default false;

-- 2. Offer letter templates (.docx with {{placeholders}}), versioned; one active.
create table if not exists public.offer_letter_templates (
  id uuid primary key default gen_random_uuid(),
  version integer not null unique check (version >= 1),
  docx_path text not null,
  placeholders text[] not null default '{}',
  original_filename text,
  is_active boolean not null default false,
  uploaded_by uuid references public.users (id) on delete set null,
  uploaded_at timestamptz not null default now(),
  activated_by uuid references public.users (id) on delete set null,
  activated_at timestamptz
);

create unique index if not exists offer_letter_templates_one_active
  on public.offer_letter_templates (is_active)
  where is_active;

-- 3. Offer letters: one row per send; at most one current (non-superseded) per employee.
create table if not exists public.offer_letters (
  id uuid primary key,
  employee_id uuid not null references public.employees (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete cascade,
  version integer not null check (version >= 1),
  template_id uuid not null references public.offer_letter_templates (id),
  status text not null check (status in ('SENT', 'SIGNED', 'SUPERSEDED')),
  sent_at timestamptz not null default now(),
  sent_by uuid references public.users (id) on delete set null,
  sent_by_role text not null,
  expires_at timestamptz not null,
  "values" jsonb not null,
  change_inputs jsonb not null,
  ctc_annual numeric(14, 2) not null,
  ctc_source text not null check (ctc_source in ('ENTERED', 'CALCULATED')),
  salary_breakdown jsonb,
  pdf_path text not null,
  content_hash text not null,
  email_status text check (email_status is null or email_status in ('sent', 'failed', 'skipped')),
  email_error text,
  signed_at timestamptz,
  signature_method text check (signature_method is null or signature_method in ('DRAWN', 'TYPED')),
  signature_image_path text,
  signed_pdf_path text,
  signed_pdf_hash text,
  signer_mobile text,
  signer_ip text,
  signer_user_agent text,
  unique (employee_id, version),
  constraint offer_letters_signed_fields check (
    status <> 'SIGNED'
    or (signed_at is not null and signed_pdf_path is not null and signature_method is not null)
  )
);

create unique index if not exists offer_letters_one_current
  on public.offer_letters (employee_id)
  where status <> 'SUPERSEDED';

create index if not exists offer_letters_employee_sent_idx
  on public.offer_letters (employee_id, sent_at desc);

create index if not exists offer_letters_client_idx
  on public.offer_letters (client_id);

-- Backend uses the service role; keep the tables closed to anon/authenticated clients.
alter table public.offer_letter_templates enable row level security;
alter table public.offer_letters enable row level security;

-- 4. Atomically supersede the current letter and insert the new one.
-- Optimistic concurrency: p->>'expected_current_id' is the current letter id the sender saw (null = none).
-- Sends for one employee are serialised by locking the employee row; if the current letter changed
-- meanwhile (e.g. PM and PL both clicked Send), the call fails with SQLSTATE OL001 (mapped to HTTP 409).
create or replace function public.create_offer_letter(p jsonb)
returns public.offer_letters
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee uuid := (p->>'employee_id')::uuid;
  v_expected uuid := nullif(p->>'expected_current_id', '')::uuid;
  v_current uuid;
  v_version integer;
  v_row public.offer_letters;
begin
  perform 1 from public.employees where id = v_employee for update;

  select id into v_current
    from public.offer_letters
   where employee_id = v_employee
     and status <> 'SUPERSEDED'
   limit 1;

  if v_current is distinct from v_expected then
    raise exception 'offer letter changed since it was loaded'
      using errcode = 'OL001';
  end if;

  update public.offer_letters
     set status = 'SUPERSEDED'
   where employee_id = v_employee
     and status <> 'SUPERSEDED';

  select coalesce(max(version), 0) + 1
    into v_version
    from public.offer_letters
   where employee_id = v_employee;

  insert into public.offer_letters (
    id, employee_id, client_id, version, template_id, status,
    sent_at, sent_by, sent_by_role, expires_at,
    "values", change_inputs, ctc_annual, ctc_source, salary_breakdown,
    pdf_path, content_hash
  ) values (
    (p->>'id')::uuid,
    v_employee,
    (p->>'client_id')::uuid,
    v_version,
    (p->>'template_id')::uuid,
    'SENT',
    (p->>'sent_at')::timestamptz,
    nullif(p->>'sent_by', '')::uuid,
    p->>'sent_by_role',
    (p->>'expires_at')::timestamptz,
    p->'values',
    p->'change_inputs',
    (p->>'ctc_annual')::numeric,
    p->>'ctc_source',
    p->'salary_breakdown',
    p->>'pdf_path',
    p->>'content_hash'
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.create_offer_letter(jsonb) from public, anon, authenticated;
grant execute on function public.create_offer_letter(jsonb) to service_role;

-- 5. Private bucket for templates, letters, signatures and signed letters.
insert into storage.buckets (id, name, public)
values ('offer-letters', 'offer-letters', false)
on conflict (id) do update set public = false;

-- 6. Mail tracker: allow offer letter mail types.
alter table public.mail_send_events
  drop constraint if exists mail_send_events_mail_type_check;

alter table public.mail_send_events
  add constraint mail_send_events_mail_type_check
  check (mail_type in ('onboarding', 'staff_invite', 'offer_letter', 'offer_letter_signed'));
