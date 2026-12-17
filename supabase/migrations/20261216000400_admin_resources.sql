-- Audit-capable catalog administration and correlated Auth invitation events.
-- Apply after migrations 001-003 to a disposable/local Supabase project first.
begin;

insert into public.permission_catalog (permission_key, description, administrative)
values ('catalog.manage', 'Administrar productos y ubicaciones en sectores asignados', true)
on conflict (permission_key) do update
set description = excluded.description, administrative = excluded.administrative;

drop policy products_read_authorized_sector on public.products;
create policy products_read_authorized_sector on public.products
  for select to authenticated using (
    (active and (public.has_permission('inventory.read') or public.has_permission('inventory.adjust')
      or public.has_permission('inventory.compensate')
      or public.has_permission('orders.create')
      or public.has_permission('malleo_ai.read'))
      and public.can_operate_in_sector(sector_id))
    or (public.has_permission('catalog.manage') and public.has_admin_mfa()
      and public.can_operate_in_sector(sector_id))
  );

drop policy locations_read_authorized_sector on public.locations;
create policy locations_read_authorized_sector on public.locations
  for select to authenticated using (
    (active and (public.has_permission('inventory.read') or public.has_permission('inventory.adjust')
      or public.has_permission('inventory.compensate')
      or public.has_permission('orders.deliver')
      or public.has_permission('malleo_ai.read'))
      and public.can_operate_in_sector(sector_id))
    or (public.has_permission('catalog.manage') and public.has_admin_mfa()
      and public.can_operate_in_sector(sector_id))
  );

drop policy inventory_balances_read_authorized_sector on public.inventory_balances;
create policy inventory_balances_read_authorized_sector on public.inventory_balances
  for select to authenticated using (
    (public.has_permission('inventory.read') or public.has_permission('inventory.adjust')
      or public.has_permission('inventory.compensate')
      or public.has_permission('malleo_ai.read'))
    and public.can_operate_in_sector(sector_id)
  );

create or replace function public.admin_upsert_product(
  p_product_id uuid,
  p_sector_id text,
  p_sku text,
  p_name text,
  p_unit text,
  p_unit_price numeric,
  p_inventory_tracked boolean,
  p_active boolean
)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_id uuid;
  v_old_sector text;
begin
  perform public.assert_admin_permission('catalog.manage');
  if not public.can_operate_in_sector(p_sector_id) then
    raise exception 'sector access denied' using errcode = '42501';
  end if;
  perform public.assert_active_sector(p_sector_id);
  if p_name is null or length(btrim(p_name)) = 0 or char_length(p_name) > 160
    or p_unit is null or length(btrim(p_unit)) = 0 or char_length(p_unit) > 32
    or p_unit_price is null or p_unit_price < 0
    or p_unit_price::text in ('NaN', 'Infinity', '-Infinity')
    or p_inventory_tracked is null or p_active is null
    or (p_sku is not null and (length(btrim(p_sku)) = 0 or char_length(p_sku) > 64)) then
    raise exception 'invalid product fields' using errcode = '22023';
  end if;
  if p_product_id is null then
    insert into public.products (sector_id, sku, name, unit, unit_price, inventory_tracked, active, created_by)
    values (p_sector_id, nullif(btrim(p_sku), ''), btrim(p_name), btrim(p_unit), p_unit_price,
      p_inventory_tracked, p_active, v_actor)
    returning id into v_id;
    perform public.append_audit('catalog.product_created', 'product', v_id::text, p_sector_id,
      null, jsonb_build_object('name', btrim(p_name), 'active', p_active));
  else
    select sector_id into v_old_sector from public.products where id = p_product_id for update;
    if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
    if v_old_sector <> p_sector_id then
      raise exception 'product sector is immutable; create a new product instead' using errcode = '22023';
    end if;
    update public.products set sku = nullif(btrim(p_sku), ''), name = btrim(p_name), unit = btrim(p_unit),
      unit_price = p_unit_price, inventory_tracked = p_inventory_tracked, active = p_active, updated_at = now()
    where id = p_product_id returning id into v_id;
    perform public.append_audit('catalog.product_updated', 'product', v_id::text, p_sector_id,
      null, jsonb_build_object('name', btrim(p_name), 'active', p_active));
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_upsert_location(
  p_location_id uuid,
  p_sector_id text,
  p_code text,
  p_name text,
  p_active boolean
)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_id uuid;
  v_old_sector text;
begin
  perform public.assert_admin_permission('catalog.manage');
  if not public.can_operate_in_sector(p_sector_id) then
    raise exception 'sector access denied' using errcode = '42501';
  end if;
  perform public.assert_active_sector(p_sector_id);
  if p_code is null or length(btrim(p_code)) = 0 or char_length(p_code) > 64
    or p_name is null or length(btrim(p_name)) = 0 or char_length(p_name) > 120
    or p_active is null then
    raise exception 'invalid location fields' using errcode = '22023';
  end if;
  if p_location_id is null then
    insert into public.locations (sector_id, code, name, active)
    values (p_sector_id, btrim(p_code), btrim(p_name), p_active) returning id into v_id;
    perform public.append_audit('catalog.location_created', 'location', v_id::text, p_sector_id,
      null, jsonb_build_object('code', btrim(p_code), 'name', btrim(p_name), 'active', p_active));
  else
    select sector_id into v_old_sector from public.locations where id = p_location_id for update;
    if not found then raise exception 'location not found' using errcode = 'P0002'; end if;
    if v_old_sector <> p_sector_id then
      raise exception 'location sector is immutable; create a new location instead' using errcode = '22023';
    end if;
    update public.locations set code = btrim(p_code), name = btrim(p_name), active = p_active
    where id = p_location_id returning id into v_id;
    perform public.append_audit('catalog.location_updated', 'location', v_id::text, p_sector_id,
      null, jsonb_build_object('code', btrim(p_code), 'name', btrim(p_name), 'active', p_active));
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_log_auth_operation(
  p_request_id uuid,
  p_action text,
  p_user_id uuid default null
)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  perform public.assert_admin_permission('users.manage');
  if p_request_id is null or p_action is null
    or p_action not in ('auth.invite_requested', 'auth.invite_failed', 'auth.invite_compensated') then
    raise exception 'invalid Auth audit event' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || ':' || p_request_id::text, 0));
  if exists (select 1 from public.audit_log where request_id = p_request_id and action = p_action) then return false; end if;
  perform public.append_audit(p_action, 'auth_user', coalesce(p_user_id::text, 'pending'), null,
    p_request_id, '{}'::jsonb);
  return true;
end;
$$;

create or replace function public.admin_set_profile_active(p_user_id uuid, p_active boolean)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_was_active boolean;
  v_is_user_admin boolean;
  v_active_user_admins bigint;
begin
  perform public.assert_admin_permission('users.manage');
  lock table public.user_permissions in share row exclusive mode;
  perform public.assert_admin_permission('users.manage');
  if p_user_id is null or p_active is null then
    raise exception 'user and active flag are required' using errcode = '22023';
  end if;
  if p_user_id = auth.uid() and not p_active then
    raise exception 'an administrator cannot deactivate their own profile' using errcode = '22023';
  end if;
  select active into v_was_active from public.profiles where user_id = p_user_id for update;
  if not found then raise exception 'profile not found' using errcode = 'P0002'; end if;
  if v_was_active = p_active then return; end if;
  select exists(select 1 from public.user_permissions where user_id = p_user_id and permission_key = 'users.manage')
    into v_is_user_admin;
  if v_is_user_admin and not p_active then
    select count(*) into v_active_user_admins from public.profiles p
      join public.user_permissions up on up.user_id = p.user_id
      where p.active and up.permission_key = 'users.manage';
    if v_active_user_admins <= 1 then
      raise exception 'the last active user administrator cannot be deactivated' using errcode = '55000';
    end if;
  end if;
  update public.profiles set active = p_active, updated_at = now() where user_id = p_user_id;
  perform public.append_audit(case when p_active then 'user.profile_activated' else 'user.profile_deactivated' end,
    'profile', p_user_id::text, null, null, '{}'::jsonb);
end;
$$;

revoke all on function public.admin_upsert_product(uuid, text, text, text, text, numeric, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_upsert_location(uuid, text, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_log_auth_operation(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_profile_active(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.admin_upsert_product(uuid, text, text, text, text, numeric, boolean, boolean) to authenticated;
grant execute on function public.admin_upsert_location(uuid, text, text, text, boolean) to authenticated;
grant execute on function public.admin_log_auth_operation(uuid, text, uuid) to authenticated;
grant execute on function public.admin_set_profile_active(uuid, boolean) to authenticated;

commit;
