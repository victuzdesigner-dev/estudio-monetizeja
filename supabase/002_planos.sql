begin;
alter table public.studio_orders
  add column plan_code text not null default 'mensal',
  alter column access_days drop not null;
alter table public.studio_orders
  add constraint studio_orders_plan_access_check check (
    (plan_code = 'mensal' and access_days is not null)
    or (plan_code = 'vitalicio' and access_days is null)
  );
commit;
