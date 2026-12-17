-- MALLEO FOOD core schema. Apply only to a disposable/local Supabase project first.
begin;

create table public.sectors (
  id text primary key,
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint sectors_id_format check (id ~ '^[a-z][a-z0-9_]*$')
);

insert into public.sectors (id, name) values
  ('cocina', 'Cocina'),
  ('limpieza', 'Limpieza'),
  ('mantenimiento', 'Mantenimiento'),
  ('lavanderia', 'Lavandería'),
  ('administracion', 'Administración'),
  ('enfermeria', 'Enfermería')
on conflict (id) do update set name = excluded.name;

create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  primary_sector_id text references public.sectors(id) on delete restrict,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_display_name_length check (char_length(display_name) <= 120)
);

create table public.user_sector_assignments (
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  sector_id text not null references public.sectors(id) on delete restrict,
  assigned_by uuid references public.profiles(user_id) on delete set null,
  assigned_at timestamptz not null default now(),
  primary key (user_id, sector_id)
);
create index user_sector_assignments_sector_idx on public.user_sector_assignments (sector_id, user_id);

create table public.permission_catalog (
  permission_key text primary key,
  description text not null,
  administrative boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.permission_catalog (permission_key, description, administrative) values
  ('orders.create', 'Crear pedidos en sectores autorizados', false),
  ('orders.deliver', 'Registrar entregas reales en sectores autorizados', false),
  ('orders.prepare', 'Marcar el inicio de preparación en sectores autorizados', false),
  ('orders.cancel_before_preparation', 'Cancelar pedidos propios antes de preparar', false),
  ('orders.cancel_after_preparation', 'Cancelar remanentes después de preparar en sectores autorizados', false),
  ('orders.read_all', 'Leer pedidos de todos los sectores', true),
  ('inventory.read', 'Leer saldos de inventario en sectores autorizados', false),
  ('inventory.adjust', 'Registrar ajustes de inventario en sectores autorizados', false),
  ('inventory.compensate', 'Registrar compensaciones de movimientos en sectores autorizados', false),
  ('inventory.read_movements', 'Leer movimientos de inventario en sectores autorizados', false),
  ('users.manage', 'Administrar perfiles y asignaciones sectoriales', true),
  ('permissions.manage', 'Otorgar y revocar permisos individuales', true),
  ('audit.read', 'Leer el registro de auditoría', true),
  ('reports.read', 'Leer reportes en sectores autorizados', false),
  ('malleo_ai.read', 'Consultar MALLEO IA en modo de solo lectura', false)
on conflict (permission_key) do update set description = excluded.description, administrative = excluded.administrative;

create table public.user_permissions (
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  permission_key text not null references public.permission_catalog(permission_key) on delete restrict,
  granted_by uuid references public.profiles(user_id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, permission_key)
);
create index user_permissions_key_idx on public.user_permissions (permission_key, user_id);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  sector_id text not null references public.sectors(id) on delete restrict,
  sku text,
  name text not null,
  unit text not null,
  unit_price numeric(12,2) not null default 0,
  inventory_tracked boolean not null default true,
  active boolean not null default true,
  created_by uuid references public.profiles(user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, sector_id),
  constraint products_name_length check (length(btrim(name)) > 0 and char_length(name) <= 160),
  constraint products_unit_length check (char_length(unit) between 1 and 32),
  constraint products_sku_length check (sku is null or char_length(sku) <= 64),
  constraint products_unit_nonempty check (length(btrim(unit)) > 0),
  constraint products_price_nonnegative check (unit_price >= 0 and unit_price::text not in ('NaN', 'Infinity', '-Infinity')),
  constraint products_sku_nonempty check (sku is null or length(btrim(sku)) > 0)
);
create unique index products_sku_unique on public.products (lower(sku)) where sku is not null;
create index products_sector_active_idx on public.products (sector_id, active);

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  sector_id text not null references public.sectors(id) on delete restrict,
  code text not null,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, sector_id),
  unique (sector_id, code),
  constraint locations_code_nonempty check (length(btrim(code)) > 0),
  constraint locations_code_length check (char_length(code) <= 64),
  constraint locations_name_length check (length(btrim(name)) > 0 and char_length(name) <= 120)
);
create index locations_sector_active_idx on public.locations (sector_id, active);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number bigint generated by default as identity unique,
  sector_id text not null references public.sectors(id) on delete restrict,
  service_location text not null,
  guest_name text,
  notes text,
  status text not null default 'open',
  prepared_at timestamptz,
  created_by uuid not null references public.profiles(user_id) on delete restrict,
  request_key uuid not null,
  request_payload jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (created_by, request_key),
  unique (id, sector_id),
  constraint orders_status_check check (status in ('open', 'partially_delivered', 'delivered', 'cancelled')),
  constraint orders_service_location_nonempty check (length(btrim(service_location)) > 0),
  constraint orders_service_location_length check (char_length(service_location) <= 120),
  constraint orders_guest_name_nonempty check (guest_name is null or length(btrim(guest_name)) > 0),
  constraint orders_guest_name_length check (guest_name is null or char_length(guest_name) <= 120),
  constraint orders_notes_length check (notes is null or char_length(notes) <= 2000)
);
create index orders_sector_created_idx on public.orders (sector_id, created_at desc);
create index orders_status_created_idx on public.orders (status, created_at desc);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  sector_id text not null,
  product_id uuid not null,
  product_name text not null,
  unit text not null,
  quantity numeric(12,3) not null,
  unit_price numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (id, order_id),
  unique (id, order_id, sector_id, product_id),
  foreign key (order_id, sector_id) references public.orders(id, sector_id) on delete restrict,
  foreign key (product_id, sector_id) references public.products(id, sector_id) on delete restrict,
  constraint order_items_quantity_positive check (quantity > 0 and quantity::text not in ('NaN', 'Infinity', '-Infinity')),
  constraint order_items_price_nonnegative check (unit_price >= 0 and unit_price::text not in ('NaN', 'Infinity', '-Infinity')),
  constraint order_items_name_nonempty check (length(btrim(product_name)) > 0),
  constraint order_items_name_length check (char_length(product_name) <= 160),
  constraint order_items_unit_length check (char_length(unit) between 1 and 32)
);
create index order_items_order_idx on public.order_items (order_id);
create index order_items_product_idx on public.order_items (product_id);

create table public.deliveries (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  delivered_by uuid not null references public.profiles(user_id) on delete restrict,
  request_key uuid not null,
  request_payload jsonb not null,
  delivered_at timestamptz not null default now(),
  unique (delivered_by, request_key),
  unique (id, order_id)
);
create index deliveries_order_time_idx on public.deliveries (order_id, delivered_at desc);

create table public.delivery_items (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null,
  order_id uuid not null,
  sector_id text not null,
  order_item_id uuid not null,
  product_id uuid not null,
  location_id uuid not null,
  quantity numeric(12,3) not null,
  created_at timestamptz not null default now(),
  unique (delivery_id, order_item_id),
  unique (id, sector_id, product_id, location_id),
  foreign key (delivery_id, order_id) references public.deliveries(id, order_id) on delete restrict,
  foreign key (order_item_id, order_id, sector_id, product_id)
    references public.order_items(id, order_id, sector_id, product_id) on delete restrict,
  foreign key (order_id, sector_id) references public.orders(id, sector_id) on delete restrict,
  foreign key (location_id, sector_id) references public.locations(id, sector_id) on delete restrict,
  constraint delivery_items_quantity_positive check (quantity > 0 and quantity::text not in ('NaN', 'Infinity', '-Infinity'))
);
create index delivery_items_order_item_idx on public.delivery_items (order_item_id);
create index delivery_items_delivery_idx on public.delivery_items (delivery_id);

create table public.order_cancellations (
  order_id uuid primary key references public.orders(id) on delete restrict,
  cancelled_by uuid not null references public.profiles(user_id) on delete restrict,
  reason text not null,
  cancelled_at timestamptz not null default now(),
  constraint order_cancellations_reason_nonempty check (length(btrim(reason)) > 0),
  constraint order_cancellations_reason_length check (char_length(reason) <= 500)
);

create table public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null,
  sector_id text not null,
  actor_id uuid references public.profiles(user_id) on delete set null,
  event_type text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (order_id, sector_id) references public.orders(id, sector_id) on delete restrict,
  constraint order_events_type_nonempty check (length(btrim(event_type)) > 0)
);
create index order_events_order_time_idx on public.order_events (order_id, created_at desc);
create index order_events_sector_time_idx on public.order_events (sector_id, created_at desc);

create table public.inventory_balances (
  product_id uuid not null,
  location_id uuid not null,
  sector_id text not null references public.sectors(id) on delete restrict,
  quantity numeric(14,3) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (product_id, location_id),
  foreign key (product_id, sector_id) references public.products(id, sector_id) on delete restrict,
  foreign key (location_id, sector_id) references public.locations(id, sector_id) on delete restrict,
  constraint inventory_balances_nonnegative check (quantity >= 0 and quantity::text not in ('NaN', 'Infinity', '-Infinity'))
);
create index inventory_balances_sector_idx on public.inventory_balances (sector_id, location_id, product_id);

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  sector_id text not null references public.sectors(id) on delete restrict,
  product_id uuid not null,
  location_id uuid not null,
  movement_type text not null,
  quantity_delta numeric(14,3) not null,
  balance_after numeric(14,3) not null,
  delivery_item_id uuid unique references public.delivery_items(id) on delete restrict,
  request_key uuid,
  compensates_movement_id uuid unique references public.inventory_movements(id) on delete restrict,
  reason text,
  actor_id uuid not null references public.profiles(user_id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (product_id, sector_id) references public.products(id, sector_id) on delete restrict,
  foreign key (location_id, sector_id) references public.locations(id, sector_id) on delete restrict,
  foreign key (delivery_item_id, sector_id, product_id, location_id)
    references public.delivery_items(id, sector_id, product_id, location_id) on delete restrict,
  constraint inventory_movements_type_check check (movement_type in ('delivery', 'adjustment', 'compensation')),
  constraint inventory_movements_delta_nonzero check (quantity_delta <> 0 and quantity_delta::text not in ('NaN', 'Infinity', '-Infinity')),
  constraint inventory_movements_balance_nonnegative check (balance_after >= 0 and balance_after::text not in ('NaN', 'Infinity', '-Infinity')),
  constraint inventory_movements_shape_check check (
    (movement_type = 'delivery' and delivery_item_id is not null and request_key is null and reason is null
      and compensates_movement_id is null and quantity_delta < 0)
    or (movement_type = 'adjustment' and delivery_item_id is null and request_key is not null
        and compensates_movement_id is null and reason is not null and length(btrim(reason)) > 0 and char_length(reason) <= 500)
    or (movement_type = 'compensation' and delivery_item_id is null and request_key is not null
        and compensates_movement_id is not null and reason is not null and length(btrim(reason)) > 0 and char_length(reason) <= 500)
  )
);
create unique index inventory_adjustment_idempotency_idx
  on public.inventory_movements (actor_id, request_key) where movement_type in ('adjustment', 'compensation');
create index inventory_movements_sector_time_idx on public.inventory_movements (sector_id, created_at desc);
create index inventory_movements_product_location_idx on public.inventory_movements (product_id, location_id, created_at desc);

create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles(user_id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  sector_id text references public.sectors(id) on delete set null,
  request_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint audit_log_action_nonempty check (length(btrim(action)) > 0),
  constraint audit_log_entity_nonempty check (length(btrim(entity_type)) > 0)
);
create index audit_log_created_idx on public.audit_log (created_at desc);
create index audit_log_actor_created_idx on public.audit_log (actor_id, created_at desc);
create index audit_log_entity_idx on public.audit_log (entity_type, entity_id, created_at desc);

-- Private one-shot state for the initial administrator bootstrap. This schema is
-- deliberately not exposed through Supabase's PostgREST API schemas.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated, service_role;
grant usage on schema private to postgres;
create table private.admin_bootstrap_state (
  singleton boolean primary key default true check (singleton),
  consumed_at timestamptz,
  consumed_by uuid references auth.users(id) on delete restrict
);
insert into private.admin_bootstrap_state(singleton) values (true);
revoke all on private.admin_bootstrap_state from public, anon, authenticated, service_role;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger profiles_touch_updated_at before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger products_touch_updated_at before update on public.products
  for each row execute function public.touch_updated_at();
create trigger orders_touch_updated_at before update on public.orders
  for each row execute function public.touch_updated_at();

create or replace function public.reject_immutable_change()
returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  raise exception 'table % is append-only', tg_table_name using errcode = '55000';
end;
$$;
create trigger order_events_immutable before update or delete on public.order_events
  for each row execute function public.reject_immutable_change();
create trigger deliveries_immutable before update or delete on public.deliveries
  for each row execute function public.reject_immutable_change();
create trigger delivery_items_immutable before update or delete on public.delivery_items
  for each row execute function public.reject_immutable_change();
create trigger order_cancellations_immutable before update or delete on public.order_cancellations
  for each row execute function public.reject_immutable_change();
create trigger inventory_movements_immutable before update or delete on public.inventory_movements
  for each row execute function public.reject_immutable_change();
create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function public.reject_immutable_change();
create trigger order_events_no_truncate before truncate on public.order_events
  for each statement execute function public.reject_immutable_change();
create trigger deliveries_no_truncate before truncate on public.deliveries
  for each statement execute function public.reject_immutable_change();
create trigger delivery_items_no_truncate before truncate on public.delivery_items
  for each statement execute function public.reject_immutable_change();
create trigger cancellations_no_truncate before truncate on public.order_cancellations
  for each statement execute function public.reject_immutable_change();
create trigger movements_no_truncate before truncate on public.inventory_movements
  for each statement execute function public.reject_immutable_change();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.reject_immutable_change();

revoke all on function public.touch_updated_at() from public, anon, authenticated, service_role;
revoke all on function public.reject_immutable_change() from public, anon, authenticated, service_role;

commit;
