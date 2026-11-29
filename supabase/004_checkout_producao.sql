begin;
alter table public.studio_orders drop constraint studio_orders_mode_check;
alter table public.studio_orders add constraint studio_orders_mode_check
  check (mode in ('sandbox', 'production'));
commit;
