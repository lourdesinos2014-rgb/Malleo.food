-- Supabase RLS: reads are sector-scoped; business writes go through RPC only.
begin;

create or replace function public.has_permission(p_permission_key text)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.profiles p
    join public.user_permissions up on up.user_id = p.user_id
    where p.user_id = auth.uid()
      and p.active
      and up.permission_key = p_permission_key
  );
$$;

create or replace function public.has_admin_mfa()
returns boolean
language sql stable
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(auth.jwt() ->> 'aal' = 'aal2', false);
$$;

create or replace function public.has_explicit_sector_access(p_sector_id text)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.active
      and (p.primary_sector_id = p_sector_id or exists (
        select 1 from public.user_sector_assignments usa
        where usa.user_id = p.user_id and usa.sector_id = p_sector_id
      ))
  );
$$;

create or replace function public.can_access_sector(p_sector_id text)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select case
    when public.has_permission('users.manage') or public.has_permission('orders.read_all')
      then public.has_admin_mfa()
    else public.has_explicit_sector_access(p_sector_id)
  end;
$$;

-- Operational reads are restricted to active sectors. Historical order/event
-- policies intentionally use can_access_sector() so deactivated sectors remain auditable.
create or replace function public.can_operate_in_sector(p_sector_id text)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1 from public.sectors s
    where s.id = p_sector_id and s.active
  ) and public.can_access_sector(p_sector_id);
$$;

alter table public.sectors enable row level security;
alter table public.profiles enable row level security;
alter table public.user_sector_assignments enable row level security;
alter table public.permission_catalog enable row level security;
alter table public.user_permissions enable row level security;
alter table public.products enable row level security;
alter table public.locations enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.deliveries enable row level security;
alter table public.delivery_items enable row level security;
alter table public.order_cancellations enable row level security;
alter table public.order_events enable row level security;
alter table public.inventory_balances enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.audit_log enable row level security;

create policy sectors_authenticated_read on public.sectors
  for select to authenticated using (
    active
    or public.can_access_sector(id)
    or (public.has_permission('users.manage') and public.has_admin_mfa())
  );

create policy profiles_read_self_or_admin on public.profiles
  for select to authenticated using (
    user_id = auth.uid()
    or (public.has_permission('users.manage') and public.has_admin_mfa())
  );

create policy user_sector_assignments_read_scope on public.user_sector_assignments
  for select to authenticated using (
    user_id = auth.uid()
    or (public.has_permission('users.manage') and public.has_admin_mfa())
  );

create policy permission_catalog_authenticated_read on public.permission_catalog
  for select to authenticated using (true);

create policy user_permissions_read_self_or_admin on public.user_permissions
  for select to authenticated using (
    user_id = auth.uid()
    or (public.has_permission('permissions.manage') and public.has_admin_mfa())
  );

create policy products_read_authorized_sector on public.products
  for select to authenticated using (
    active and (public.has_permission('inventory.read') or public.has_permission('inventory.compensate') or public.has_permission('orders.create'))
    and public.can_operate_in_sector(sector_id)
  );

create policy locations_read_authorized_sector on public.locations
  for select to authenticated using (
    active and (public.has_permission('inventory.read') or public.has_permission('inventory.compensate') or public.has_permission('orders.deliver'))
    and public.can_operate_in_sector(sector_id)
  );

create policy orders_read_authorized_sector on public.orders
  for select to authenticated using (public.can_access_sector(sector_id));

create policy order_items_read_authorized_order on public.order_items
  for select to authenticated using (exists (
    select 1 from public.orders o
    where o.id = order_items.order_id and public.can_access_sector(o.sector_id)
  ));

create policy deliveries_read_authorized_order on public.deliveries
  for select to authenticated using (exists (
    select 1 from public.orders o
    where o.id = deliveries.order_id and public.can_access_sector(o.sector_id)
  ));

create policy delivery_items_read_authorized_order on public.delivery_items
  for select to authenticated using (exists (
    select 1
    from public.deliveries d join public.orders o on o.id = d.order_id
    where d.id = delivery_items.delivery_id and public.can_access_sector(o.sector_id)
  ));

create policy order_cancellations_read_authorized_order on public.order_cancellations
  for select to authenticated using (exists (
    select 1 from public.orders o
    where o.id = order_cancellations.order_id and public.can_access_sector(o.sector_id)
  ));

create policy order_events_read_authorized_sector on public.order_events
  for select to authenticated using (public.can_access_sector(sector_id));

create policy inventory_balances_read_authorized_sector on public.inventory_balances
  for select to authenticated using (
    (public.has_permission('inventory.read') or public.has_permission('inventory.compensate'))
    and public.can_operate_in_sector(sector_id)
  );

create policy inventory_movements_read_authorized_sector on public.inventory_movements
  for select to authenticated using (
    (public.has_permission('inventory.read_movements') or public.has_permission('inventory.compensate'))
    and public.can_access_sector(sector_id)
  );

create policy audit_log_read_admin_mfa on public.audit_log
  for select to authenticated using (
    public.has_permission('audit.read') and public.has_admin_mfa()
  );

-- Authenticated users need read access only. The absence of write grants and write policies
-- means all operational mutations must use the checked, transactional RPCs.
revoke all on public.sectors, public.profiles, public.user_sector_assignments,
  public.permission_catalog, public.user_permissions, public.products, public.locations,
  public.orders, public.order_items, public.deliveries, public.delivery_items,
  public.order_cancellations, public.order_events, public.inventory_balances,
  public.inventory_movements, public.audit_log from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on
  public.sectors, public.profiles, public.user_sector_assignments,
  public.permission_catalog, public.user_permissions, public.products, public.locations,
  public.orders, public.order_items, public.deliveries, public.delivery_items,
  public.order_cancellations, public.order_events, public.inventory_balances,
  public.inventory_movements, public.audit_log from public, service_role;
grant select on public.sectors, public.profiles, public.user_sector_assignments,
  public.permission_catalog, public.user_permissions, public.products, public.locations,
  public.orders, public.order_items, public.deliveries, public.delivery_items,
  public.order_cancellations, public.order_events, public.inventory_balances,
  public.inventory_movements, public.audit_log to authenticated;
revoke all on sequence public.orders_order_number_seq, public.order_events_id_seq,
  public.audit_log_id_seq from public, anon, authenticated, service_role;

revoke all on function public.has_permission(text) from public, anon, service_role;
revoke all on function public.has_admin_mfa() from public, anon, service_role;
revoke all on function public.has_explicit_sector_access(text) from public, anon, service_role;
revoke all on function public.can_access_sector(text) from public, anon, service_role;
revoke all on function public.can_operate_in_sector(text) from public, anon, service_role;
grant execute on function public.has_permission(text), public.has_admin_mfa(),
  public.has_explicit_sector_access(text),
  public.can_access_sector(text), public.can_operate_in_sector(text) to authenticated;

commit;
