-- Canonical products shared across sector-specific product instances.
-- Existing order/inventory foreign keys continue to use products(id, sector_id).
begin;

create table public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  sku text,
  name text not null,
  unit text not null,
  unit_price numeric(12,2) not null default 0,
  inventory_tracked boolean not null default true,
  active boolean not null default true,
  created_by uuid references public.profiles(user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint catalog_items_name_length check (length(btrim(name)) > 0 and char_length(name) <= 160),
  constraint catalog_items_unit_length check (length(btrim(unit)) between 1 and 32),
  constraint catalog_items_sku_length check (sku is null or (length(btrim(sku)) > 0 and char_length(sku) <= 64)),
  constraint catalog_items_price_nonnegative check (unit_price >= 0 and unit_price::text not in ('NaN', 'Infinity', '-Infinity'))
);
create unique index catalog_items_sku_unique on public.catalog_items (lower(sku)) where sku is not null;

insert into public.catalog_items (id, sku, name, unit, unit_price, inventory_tracked, active, created_by, created_at, updated_at)
select id, sku, name, unit, unit_price, inventory_tracked, active, created_by, created_at, updated_at
from public.products
on conflict (id) do nothing;

alter table public.products add column catalog_item_id uuid;
update public.products set catalog_item_id = id;
alter table public.products alter column catalog_item_id set not null;
alter table public.products add constraint products_catalog_item_fk
  foreign key (catalog_item_id) references public.catalog_items(id) on delete restrict;
create unique index products_catalog_item_sector_unique on public.products (catalog_item_id, sector_id);
drop index if exists public.products_sku_unique;

create or replace function public.sync_catalog_item_snapshots()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  update public.products set sku = new.sku, name = new.name, unit = new.unit,
    unit_price = new.unit_price, inventory_tracked = new.inventory_tracked,
    updated_at = new.updated_at
  where catalog_item_id = new.id;
  return new;
end;
$$;
create trigger catalog_items_sync_products
after update of sku, name, unit, unit_price, inventory_tracked, updated_at on public.catalog_items
for each row execute function public.sync_catalog_item_snapshots();

alter table public.catalog_items enable row level security;
create policy catalog_items_read_authorized_sector on public.catalog_items
  for select to authenticated using (
    exists (
      select 1 from public.products p
      where p.catalog_item_id = catalog_items.id
        and (p.active or (public.has_permission('catalog.manage') and public.has_admin_mfa()))
        and public.can_operate_in_sector(p.sector_id)
    )
  );
revoke all on public.catalog_items from public, anon, authenticated, service_role;
grant select on public.catalog_items to authenticated;
revoke all on function public.sync_catalog_item_snapshots() from public, anon, authenticated, service_role;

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
  v_catalog_item_id uuid;
  v_locked_catalog_item_id uuid;
  v_old_sector text;
  v_shared boolean;
begin
  if p_name is null or length(btrim(p_name)) = 0 or char_length(p_name) > 160
    or p_unit is null or length(btrim(p_unit)) = 0 or char_length(p_unit) > 32
    or p_unit_price is null or p_unit_price < 0
    or p_unit_price::text in ('NaN', 'Infinity', '-Infinity')
    or p_inventory_tracked is null or p_active is null
    or (p_sku is not null and (length(btrim(p_sku)) = 0 or char_length(p_sku) > 64)) then
    raise exception 'invalid product fields' using errcode = '22023';
  end if;
  if p_product_id is null then
    perform public.assert_admin_permission('catalog.manage');
    if not public.can_operate_in_sector(p_sector_id) then
      raise exception 'sector access denied' using errcode = '42501';
    end if;
    perform public.assert_active_sector(p_sector_id);
    insert into public.catalog_items (sku, name, unit, unit_price, inventory_tracked, created_by)
    values (nullif(btrim(p_sku), ''), btrim(p_name), btrim(p_unit), p_unit_price, p_inventory_tracked, v_actor)
    returning id into v_catalog_item_id;
    insert into public.products (catalog_item_id, sector_id, sku, name, unit, unit_price, inventory_tracked, active, created_by)
    values (v_catalog_item_id, p_sector_id, nullif(btrim(p_sku), ''), btrim(p_name), btrim(p_unit),
      p_unit_price, p_inventory_tracked, p_active, v_actor)
    returning id into v_id;
    perform public.append_audit('catalog.product_created', 'product', v_id::text, p_sector_id,
      null, jsonb_build_object('catalog_item_id', v_catalog_item_id, 'name', btrim(p_name), 'active', p_active));
  else
    -- Lock the shared master before any sector clone. All catalog edits use this
    -- order, avoiding cross-sector deadlocks when a master trigger syncs clones.
    select p.sector_id, p.catalog_item_id into v_old_sector, v_catalog_item_id
    from public.products p where p.id = p_product_id;
    if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
    if v_old_sector <> p_sector_id then
      raise exception 'product sector is immutable; share the catalog item into another sector' using errcode = '22023';
    end if;
    perform 1 from public.catalog_items ci where ci.id = v_catalog_item_id for update;
    if not found then raise exception 'shared catalog item not found' using errcode = '23503'; end if;
    select p.sector_id, p.catalog_item_id into v_old_sector, v_locked_catalog_item_id
      from public.products p where p.id = p_product_id for update;
    if not found or v_locked_catalog_item_id <> v_catalog_item_id then
      raise exception 'product catalog reference changed; retry the operation' using errcode = '40001';
    end if;
    if not public.can_operate_in_sector(v_old_sector) then
      raise exception 'sector access denied' using errcode = '42501';
    end if;
    perform public.assert_active_sector(v_old_sector);
    select exists(select 1 from public.products p where p.catalog_item_id = v_catalog_item_id and p.sector_id <> v_old_sector)
      into v_shared;
    if v_shared then
      if exists (select 1 from public.products p where p.catalog_item_id = v_catalog_item_id
        and not public.can_operate_in_sector(p.sector_id)) then
        raise exception 'shared catalog item includes an inactive or unauthorized sector' using errcode = '55000';
      end if;
      if public.has_permission('users.manage') then
        perform public.assert_admin_permission('users.manage');
      else
        if exists (select 1 from public.products p where p.catalog_item_id = v_catalog_item_id
          and not public.can_operate_in_sector(p.sector_id)) then
          raise exception 'updating a shared catalog item requires access to every enabled sector or users.manage' using errcode = '42501';
        end if;
        perform public.assert_admin_permission('catalog.manage');
      end if;
    else
      perform public.assert_admin_permission('catalog.manage');
    end if;
    update public.catalog_items set sku = nullif(btrim(p_sku), ''), name = btrim(p_name), unit = btrim(p_unit),
      unit_price = p_unit_price, inventory_tracked = p_inventory_tracked, updated_at = now()
    where id = v_catalog_item_id;
    update public.products set active = p_active where id = p_product_id returning id into v_id;
    perform public.append_audit('catalog.product_updated', 'product', v_id::text, v_old_sector,
      null, jsonb_build_object('catalog_item_id', v_catalog_item_id, 'name', btrim(p_name), 'active', p_active));
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_share_catalog_product(p_product_id uuid, p_target_sector_id text)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_source public.products%rowtype;
  v_item public.catalog_items%rowtype;
  v_id uuid;
begin
  perform public.assert_admin_permission('catalog.manage');
  select * into v_source from public.products where id = p_product_id and active;
  if not found then raise exception 'active source product not found' using errcode = 'P0002'; end if;
  if not public.can_operate_in_sector(v_source.sector_id)
    or not public.can_operate_in_sector(p_target_sector_id) then
    raise exception 'source and target sectors must be explicitly assigned' using errcode = '42501';
  end if;
  perform public.assert_active_sector(v_source.sector_id);
  perform public.assert_active_sector(p_target_sector_id);
  select * into v_item from public.catalog_items where id = v_source.catalog_item_id and active for share;
  if not found then raise exception 'catalog item is inactive' using errcode = '55000'; end if;
  select * into v_source from public.products
    where id = p_product_id and catalog_item_id = v_item.id and active for share;
  if not found then raise exception 'source product changed during sharing; retry the operation' using errcode = '40001'; end if;
  insert into public.products (catalog_item_id, sector_id, sku, name, unit, unit_price,
    inventory_tracked, active, created_by)
  values (v_item.id, p_target_sector_id, v_item.sku, v_item.name, v_item.unit, v_item.unit_price,
    v_item.inventory_tracked, true, v_actor)
  on conflict (catalog_item_id, sector_id) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.products where catalog_item_id = v_item.id and sector_id = p_target_sector_id;
    return v_id;
  end if;
  perform public.append_audit('catalog.product_shared', 'product', v_id::text, p_target_sector_id,
    null, jsonb_build_object('catalog_item_id', v_item.id, 'source_sector_id', v_source.sector_id));
  return v_id;
end;
$$;

create or replace function public.admin_set_sector_product_active(p_product_id uuid, p_active boolean)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_sector_id text;
  v_old_active boolean;
begin
  if p_active is null then raise exception 'active flag is required' using errcode = '22023'; end if;
  perform public.assert_admin_permission('catalog.manage');
  select sector_id, active into v_sector_id, v_old_active from public.products where id = p_product_id for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  if not public.can_operate_in_sector(v_sector_id) then
    raise exception 'sector access denied' using errcode = '42501';
  end if;
  perform public.assert_active_sector(v_sector_id);
  if v_old_active = p_active then return; end if;
  update public.products set active = p_active where id = p_product_id;
  perform public.append_audit(case when p_active then 'catalog.product_activated' else 'catalog.product_deactivated' end,
    'product', p_product_id::text, v_sector_id, null, '{}'::jsonb);
end;
$$;

revoke all on function public.admin_upsert_product(uuid, text, text, text, text, numeric, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_share_catalog_product(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_sector_product_active(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.admin_upsert_product(uuid, text, text, text, text, numeric, boolean, boolean) to authenticated;
grant execute on function public.admin_share_catalog_product(uuid, text) to authenticated;
grant execute on function public.admin_set_sector_product_active(uuid, boolean) to authenticated;

commit;
