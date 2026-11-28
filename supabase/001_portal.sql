begin;
create table public.studio_invites (
  email text primary key check (email = lower(btrim(email)) and position('@' in email) > 1),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.studio_orders (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0),
  access_days integer not null check (access_days between 1 and 365),
  mode text not null check (mode = 'sandbox'),
  checkout_url text,
  created_at timestamptz not null default now()
);
create table public.studio_payments (
  provider_id text primary key,
  order_id uuid not null references public.studio_orders(id) on delete cascade,
  status text not null,
  approved_at timestamptz,
  updated_at timestamptz not null
);
create index studio_orders_user on public.studio_orders(user_id);
create index studio_payments_order on public.studio_payments(order_id);

alter table public.studio_invites enable row level security;
alter table public.studio_orders enable row level security;
alter table public.studio_payments enable row level security;
revoke all on public.studio_invites, public.studio_orders, public.studio_payments from anon, authenticated;
grant select on public.studio_invites to service_role;
grant select, insert, update on public.studio_orders, public.studio_payments to service_role;

create function public.studio_record_payment(
  p_provider_id text, p_order_id uuid, p_status text, p_approved_at timestamptz, p_updated_at timestamptz
) returns void language sql security invoker set search_path = '' as $$
  insert into public.studio_payments (provider_id, order_id, status, approved_at, updated_at)
  values (p_provider_id, p_order_id, p_status, p_approved_at, p_updated_at)
  on conflict (provider_id) do update set status = excluded.status, approved_at = excluded.approved_at, updated_at = excluded.updated_at
  where studio_payments.order_id = excluded.order_id and (
    studio_payments.updated_at < excluded.updated_at
    or (studio_payments.updated_at = excluded.updated_at and excluded.status <> 'approved')
  );
$$;
revoke all on function public.studio_record_payment(text, uuid, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.studio_record_payment(text, uuid, text, timestamptz, timestamptz) to service_role;
commit;
