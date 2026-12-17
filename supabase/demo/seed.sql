-- FICTIONAL DEMO FIXTURES ONLY. Run once against a disposable LOCAL Supabase DB.
-- This file is deliberately outside supabase/migrations and creates no orders/users.
begin;

do $$
declare
  v_actor uuid;
begin
  if exists (select 1 from public.catalog_items where sku in ('DEMO-CAFE-01', 'DEMO-GUANTES-01')) then
    raise exception 'Demo fixtures already exist; refusing to change existing data';
  end if;
  select user_id into v_actor from public.profiles where active order by created_at limit 1;
  if v_actor is null then
    raise exception 'Bootstrap the local demo administrator before loading demo fixtures';
  end if;

  insert into public.catalog_items
    (id, sku, name, unit, unit_price, inventory_tracked, active, created_by)
  values
    ('d0000000-0000-4000-8000-000000000001', 'DEMO-CAFE-01', 'Cafe molido DEMO', 'kg', 12.50, true, true, v_actor),
    ('d0000000-0000-4000-8000-000000000002', 'DEMO-GUANTES-01', 'Guantes descartables DEMO', 'caja', 8.00, true, true, v_actor);

  insert into public.products
    (id, catalog_item_id, sector_id, sku, name, unit, unit_price, inventory_tracked, active, created_by)
  values
    ('d1000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', 'cocina', 'DEMO-CAFE-01', 'Cafe molido DEMO', 'kg', 12.50, true, true, v_actor),
    ('d1000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000002', 'cocina', 'DEMO-GUANTES-01', 'Guantes descartables DEMO', 'caja', 8.00, true, true, v_actor),
    ('d1000000-0000-4000-8000-000000000003', 'd0000000-0000-4000-8000-000000000002', 'enfermeria', 'DEMO-GUANTES-01', 'Guantes descartables DEMO', 'caja', 8.00, true, true, v_actor);

  insert into public.locations (id, sector_id, code, name, active)
  values
    ('d2000000-0000-4000-8000-000000000001', 'cocina', 'DEMO-COCINA', 'Deposito Cocina DEMO', true),
    ('d2000000-0000-4000-8000-000000000002', 'enfermeria', 'DEMO-ENFERMERIA', 'Deposito Enfermeria DEMO', true);

  insert into public.inventory_balances (product_id, location_id, sector_id, quantity)
  values
    ('d1000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'cocina', 4.500),
    ('d1000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'cocina', 40.000),
    ('d1000000-0000-4000-8000-000000000003', 'd2000000-0000-4000-8000-000000000002', 'enfermeria', 25.000);

  insert into public.inventory_movements
    (sector_id, product_id, location_id, movement_type, quantity_delta, balance_after, request_key, reason, actor_id)
  values
    ('cocina', 'd1000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'adjustment', 4.500, 4.500, 'd3000000-0000-4000-8000-000000000001', 'Saldo inicial ficticio DEMO', v_actor),
    ('cocina', 'd1000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', 'adjustment', 40.000, 40.000, 'd3000000-0000-4000-8000-000000000002', 'Saldo inicial ficticio DEMO', v_actor),
    ('enfermeria', 'd1000000-0000-4000-8000-000000000003', 'd2000000-0000-4000-8000-000000000002', 'adjustment', 25.000, 25.000, 'd3000000-0000-4000-8000-000000000003', 'Saldo inicial ficticio DEMO', v_actor);

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (v_actor, 'demo.fixtures_loaded', 'demo_seed', 'malleo-food-local',
    '{"fictional":true,"source":"supabase/demo/seed.sql"}'::jsonb);
end;
$$;

commit;
