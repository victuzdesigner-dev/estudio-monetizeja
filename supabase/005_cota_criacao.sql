begin;

create table if not exists public.studio_creation_usage (
  day date not null,
  kind text not null check (kind in ('image', 'script')),
  account uuid not null,
  used integer not null default 0 check (used >= 0),
  primary key (day, kind, account)
);

alter table public.studio_creation_usage enable row level security;
revoke all on public.studio_creation_usage from public, anon, authenticated;

create or replace function public.studio_reserve_creation(p_account uuid, p_kind text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'America/Sao_Paulo')::date;
  v_global uuid := '00000000-0000-0000-0000-000000000000';
  v_user_limit integer;
  v_global_limit integer;
  v_used integer;
begin
  if p_account is null or p_account = v_global or p_kind is null or p_kind not in ('image','script') then
    raise exception 'invalid quota request';
  end if;
  v_user_limit := case when p_kind = 'image' then 5 else 3 end;
  v_global_limit := case when p_kind = 'image' then 50 else 30 end;

  insert into public.studio_creation_usage(day,kind,account) values (v_day,p_kind,v_global)
  on conflict do nothing;
  select used into v_used from public.studio_creation_usage
    where day=v_day and kind=p_kind and account=v_global for update;
  if v_used >= v_global_limit then return 'global'; end if;

  insert into public.studio_creation_usage(day,kind,account) values (v_day,p_kind,p_account)
  on conflict do nothing;
  select used into v_used from public.studio_creation_usage
    where day=v_day and kind=p_kind and account=p_account;
  if v_used >= v_user_limit then return 'account'; end if;

  update public.studio_creation_usage set used=used+1
    where day=v_day and kind=p_kind and account in (v_global,p_account);
  return 'ok';
end;
$$;

revoke all on function public.studio_reserve_creation(uuid,text) from public, anon, authenticated;
grant execute on function public.studio_reserve_creation(uuid,text) to service_role;

commit;
