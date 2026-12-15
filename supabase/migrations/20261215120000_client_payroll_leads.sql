-- Payroll Lead allocation: which Payroll Leads review (approve / reject / lock) a client's requests.
-- A client can have several leads; a client with none is "unallocated" (Super Admin only).
-- clients.created_by stays as the record of who created the client.

create table if not exists public.client_payroll_leads (
  client_id uuid not null references public.clients(id) on delete cascade,
  payroll_lead_id uuid not null references public.users(id) on delete restrict,
  allocated_by uuid null references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (client_id, payroll_lead_id)
);

create index if not exists client_payroll_leads_pl_id_idx
  on public.client_payroll_leads (payroll_lead_id);

-- Backend uses the service role; no direct client access.
alter table public.client_payroll_leads enable row level security;

comment on table public.client_payroll_leads is
  'Payroll Leads allocated to a client by Super Admin. Only they (and Super Admin) can review its requests.';

-- Backfill: existing clients start with the Payroll Lead who created them.
-- Clients created by a Super Admin start unallocated.
insert into public.client_payroll_leads (client_id, payroll_lead_id)
select c.id, c.created_by
from public.clients c
join public.users u on u.id = c.created_by
where u.role = 'PAYROLL_LEAD'
on conflict do nothing;
