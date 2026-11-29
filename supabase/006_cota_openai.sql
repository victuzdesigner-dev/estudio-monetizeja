begin;

alter table public.studio_creation_usage drop constraint studio_creation_usage_kind_check;
alter table public.studio_creation_usage add constraint studio_creation_usage_kind_check
  check (kind in ('image', 'script', 'openai-image'));

create function public.studio_reserve_openai_image(p_account uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  global uuid := '00000000-0000-0000-0000-000000000000';
  total integer;
begin
  if p_account is null or p_account = global then raise exception 'invalid account'; end if;
  insert into public.studio_creation_usage(day,kind,account) values (hoje,'openai-image',global)
    on conflict do nothing;
  select used into total from public.studio_creation_usage
    where day=hoje and kind='openai-image' and account=global for update;
  if total >= 10 then return 'global'; end if;
  insert into public.studio_creation_usage(day,kind,account) values (hoje,'openai-image',p_account)
    on conflict do nothing;
  select used into total from public.studio_creation_usage
    where day=hoje and kind='openai-image' and account=p_account;
  if total >= 5 then return 'account'; end if;
  update public.studio_creation_usage set used=used+1
    where day=hoje and kind='openai-image' and account in (global,p_account);
  return 'ok';
end;
$$;

revoke all on function public.studio_reserve_openai_image(uuid) from public,anon,authenticated;
grant execute on function public.studio_reserve_openai_image(uuid) to service_role;

commit;
