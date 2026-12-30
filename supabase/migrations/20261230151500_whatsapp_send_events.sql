-- WhatsApp send ledger for Communication tracker.
-- Counts start from when this table is created.

create table if not exists public.whatsapp_send_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  message_type text not null check (message_type in ('onboarding', 'mobile_correction')),
  send_kind text not null check (send_kind in ('send', 'resend')),
  status text not null check (status in ('sent', 'failed', 'skipped')),
  recipient_mobile text not null default '',
  recipient_name text,
  actor_user_id uuid references public.users (id) on delete set null,
  client_id uuid references public.clients (id) on delete set null,
  employee_id uuid references public.employees (id) on delete set null,
  error text,
  meta jsonb
);

create index if not exists whatsapp_send_events_created_at_idx
  on public.whatsapp_send_events (created_at desc);

create index if not exists whatsapp_send_events_type_kind_created_at_idx
  on public.whatsapp_send_events (message_type, send_kind, created_at desc);

alter table public.whatsapp_send_events enable row level security;
