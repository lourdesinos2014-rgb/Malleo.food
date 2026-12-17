-- Transactional business operations. All RPCs are SECURITY DEFINER with fixed search_path.
begin;

create or replace function public.assert_sector_permission(p_permission_key text, p_sector_id text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'authenticated user required' using errcode = '28000';
  end if;
  if not public.has_permission(p_permission_key) then
    raise exception 'missing permission: %', p_permission_key using errcode = '42501';
  end if;
  if not public.can_access_sector(p_sector_id) then
    raise exception 'sector access denied' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.assert_active_sector(p_sector_id text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_active boolean;
begin
  select s.active into v_active from public.sectors s where s.id = p_sector_id for share;
  if not found or not v_active then
    raise exception 'sector is inactive or unavailable for new operations' using errcode = '55000';
  end if;
end;
$$;

create or replace function public.assert_admin_permission(p_permission_key text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'authenticated user required' using errcode = '28000';
  end if;
  if not public.has_admin_mfa() then
    raise exception 'administrative operations require MFA (aal2)' using errcode = '42501';
  end if;
  if not public.has_permission(p_permission_key) then
    raise exception 'missing administrative permission: %', p_permission_key using errcode = '42501';
  end if;
end;
$$;

create or replace function public.append_audit(
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_sector_id text,
  p_request_id uuid,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.audit_log (actor_id, action, entity_type, entity_id, sector_id, request_id, details)
  values (auth.uid(), p_action, p_entity_type, p_entity_id, p_sector_id, p_request_id, coalesce(p_details, '{}'::jsonb));
end;
$$;

create or replace function public.create_order(
  p_sector_id text,
  p_service_location text,
  p_guest_name text,
  p_notes text,
  p_items jsonb,
  p_request_key uuid
)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_order_id uuid;
  v_payload jsonb;
  v_existing_payload jsonb;
  v_normalized_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_product_id uuid;
  v_raw_quantity numeric;
  v_quantity numeric(12,3);
  v_line_count integer;
  v_product public.products%rowtype;
begin
  perform public.assert_sector_permission('orders.create', p_sector_id);
  if p_request_key is null then raise exception 'request key is required' using errcode = '22023'; end if;
  if p_service_location is null or length(btrim(p_service_location)) = 0
     or char_length(p_service_location) > 120 then
    raise exception 'service location is required' using errcode = '22023';
  end if;
  if p_guest_name is not null and char_length(btrim(p_guest_name)) > 120 then
    raise exception 'guest name exceeds 120 characters' using errcode = '22023';
  end if;
  if p_notes is not null and char_length(p_notes) > 2000 then
    raise exception 'notes exceed 2000 characters' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'items must be an array of 1 to 100 lines' using errcode = '22023';
  end if;
  if octet_length(p_items::text) > 32768 then raise exception 'items payload exceeds 32 KiB' using errcode = '22023'; end if;
  v_line_count := jsonb_array_length(p_items);
  if v_line_count < 1 or v_line_count > 100 then
    raise exception 'items must be an array of 1 to 100 lines' using errcode = '22023';
  end if;

  -- Normalize and validate the request before using it as an idempotency payload.
  for v_item in select value from jsonb_array_elements(p_items) as j(value) loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or jsonb_object_length(v_item) <> 2
       or not (v_item ? 'product_id') or not (v_item ? 'quantity')
       or jsonb_typeof(v_item -> 'product_id') is distinct from 'string'
       or jsonb_typeof(v_item -> 'quantity') is distinct from 'number' then
      raise exception 'each order line must contain only product_id and numeric quantity' using errcode = '22023';
    end if;
    v_product_id := (v_item ->> 'product_id')::uuid;
    v_raw_quantity := (v_item ->> 'quantity')::numeric;
    if v_raw_quantity <= 0 or v_raw_quantity::text in ('NaN', 'Infinity', '-Infinity')
       or v_raw_quantity <> round(v_raw_quantity, 3)
       or v_raw_quantity > 999999999.999 then
      raise exception 'order quantity must be positive with at most three decimal places' using errcode = '22023';
    end if;
    v_quantity := v_raw_quantity;
    v_normalized_items := v_normalized_items || jsonb_build_array(
      jsonb_build_object('product_id', v_product_id, 'quantity', v_quantity));
  end loop;

  v_payload := jsonb_build_object(
    'sector_id', p_sector_id,
    'service_location', btrim(p_service_location),
    'guest_name', nullif(btrim(p_guest_name), ''),
    'notes', nullif(btrim(p_notes), ''),
    'items', v_normalized_items
  );
  perform pg_advisory_xact_lock(hashtextextended(v_actor::text || ':' || p_request_key::text, 0));
  select o.id, o.request_payload into v_order_id, v_existing_payload
  from public.orders o where o.created_by = v_actor and o.request_key = p_request_key;
  if found then
    if v_existing_payload <> v_payload then
      raise exception 'request key already used with a different payload' using errcode = '22023';
    end if;
    return v_order_id;
  end if;

  perform public.assert_active_sector(p_sector_id);

  insert into public.orders (sector_id, service_location, guest_name, notes, created_by, request_key, request_payload)
  values (p_sector_id, btrim(p_service_location), nullif(btrim(p_guest_name), ''), nullif(btrim(p_notes), ''),
          v_actor, p_request_key, v_payload)
  returning id into v_order_id;

  for v_item in select value from jsonb_array_elements(v_normalized_items) as j(value) loop
    v_product_id := (v_item ->> 'product_id')::uuid;
    select * into v_product from public.products p
    where p.id = v_product_id and p.sector_id = p_sector_id and p.active for share;
    if not found then
      raise exception 'product is inactive, missing, or outside the order sector' using errcode = '22023';
    end if;
    v_quantity := (v_item ->> 'quantity')::numeric(12,3);
    insert into public.order_items (order_id, sector_id, product_id, product_name, unit, quantity, unit_price)
    values (v_order_id, p_sector_id, v_product.id, v_product.name, v_product.unit, v_quantity, v_product.unit_price);
  end loop;

  insert into public.order_events (order_id, sector_id, actor_id, event_type, details)
  values (v_order_id, p_sector_id, v_actor, 'created', jsonb_build_object('line_count', v_line_count));
  perform public.append_audit('order.created', 'order', v_order_id::text, p_sector_id, p_request_key,
    jsonb_build_object('line_count', v_line_count));
  return v_order_id;
end;
$$;

create or replace function public.record_delivery(
  p_order_id uuid,
  p_items jsonb,
  p_request_key uuid
)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_order public.orders%rowtype;
  v_delivery_id uuid;
  v_payload jsonb;
  v_existing_payload jsonb;
  v_normalized_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_order_item public.order_items%rowtype;
  v_location public.locations%rowtype;
  v_item_id uuid;
  v_location_id uuid;
  v_product_id uuid;
  v_raw_quantity numeric;
  v_quantity numeric(12,3);
  v_available numeric(14,3);
  v_line_count integer;
  v_already_delivered numeric(12,3);
  v_new_balance numeric(14,3);
  v_delivery_item_id uuid;
  v_inventory_tracked boolean;
  v_all_delivered boolean;
  v_any_delivered boolean;
  v_delivered_lines integer := 0;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  perform public.assert_sector_permission('orders.deliver', v_order.sector_id);
  if p_request_key is null then raise exception 'request key is required' using errcode = '22023'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'items must be an array of 1 to 100 lines' using errcode = '22023';
  end if;
  if octet_length(p_items::text) > 32768 then raise exception 'items payload exceeds 32 KiB' using errcode = '22023'; end if;
  v_line_count := jsonb_array_length(p_items);
  if v_line_count < 1 or v_line_count > 100 then
    raise exception 'items must be an array of 1 to 100 lines' using errcode = '22023';
  end if;

  -- Reject unknown fields and canonicalize numbers before idempotency comparison.
  for v_item in select value from jsonb_array_elements(p_items) as j(value) loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or jsonb_object_length(v_item) <> 3
       or not (v_item ? 'order_item_id') or not (v_item ? 'location_id') or not (v_item ? 'quantity')
       or jsonb_typeof(v_item -> 'order_item_id') is distinct from 'string'
       or jsonb_typeof(v_item -> 'location_id') is distinct from 'string'
       or jsonb_typeof(v_item -> 'quantity') is distinct from 'number' then
      raise exception 'each delivery line must contain only order_item_id, location_id and numeric quantity' using errcode = '22023';
    end if;
    v_item_id := (v_item ->> 'order_item_id')::uuid;
    v_location_id := (v_item ->> 'location_id')::uuid;
    v_raw_quantity := (v_item ->> 'quantity')::numeric;
    if v_raw_quantity <= 0 or v_raw_quantity::text in ('NaN', 'Infinity', '-Infinity')
       or v_raw_quantity <> round(v_raw_quantity, 3)
       or v_raw_quantity > 999999999.999 then
      raise exception 'delivery quantity must be positive with at most three decimal places' using errcode = '22023';
    end if;
    v_quantity := v_raw_quantity;
    v_normalized_items := v_normalized_items || jsonb_build_array(
      jsonb_build_object('order_item_id', v_item_id, 'location_id', v_location_id, 'quantity', v_quantity));
  end loop;
  if exists (
    select 1 from jsonb_array_elements(v_normalized_items) as x(value)
    group by (x.value ->> 'order_item_id') having count(*) > 1
  ) then raise exception 'duplicate order_item_id in delivery payload' using errcode = '22023'; end if;

  v_payload := jsonb_build_object('order_id', p_order_id, 'items', v_normalized_items);
  perform pg_advisory_xact_lock(hashtextextended(v_actor::text || ':' || p_request_key::text, 0));
  select d.id, d.request_payload into v_delivery_id, v_existing_payload
  from public.deliveries d where d.delivered_by = v_actor and d.request_key = p_request_key;
  if found then
    if v_existing_payload <> v_payload then
      raise exception 'request key already used with a different payload' using errcode = '22023';
    end if;
    return v_delivery_id;
  end if;

  perform public.assert_active_sector(v_order.sector_id);
  if v_order.status = 'cancelled' or v_order.status = 'delivered' then
    raise exception 'order is closed for delivery' using errcode = '55000';
  end if;

  insert into public.deliveries (order_id, delivered_by, request_key, request_payload)
  values (p_order_id, v_actor, p_request_key, v_payload)
  returning id into v_delivery_id;

  -- Validate the complete delivery before applying stock changes; failures roll back the RPC.
  for v_item in select value from jsonb_array_elements(v_normalized_items) as j(value) loop
    v_item_id := (v_item ->> 'order_item_id')::uuid;
    v_location_id := (v_item ->> 'location_id')::uuid;
    v_quantity := (v_item ->> 'quantity')::numeric;
    select * into v_order_item from public.order_items oi
    where oi.id = v_item_id and oi.order_id = p_order_id for update;
    if not found then raise exception 'order line not found on this order' using errcode = '22023'; end if;
    select * into v_location from public.locations l
    where l.id = v_location_id and l.sector_id = v_order.sector_id and l.active;
    if not found then raise exception 'location is inactive or outside the order sector' using errcode = '22023'; end if;
    select p.inventory_tracked into v_inventory_tracked from public.products p
    where p.id = v_order_item.product_id and p.sector_id = v_order.sector_id;
    if not found then raise exception 'product sector mismatch' using errcode = '23503'; end if;
    select coalesce(sum(di.quantity), 0) into v_already_delivered
    from public.delivery_items di join public.deliveries d on d.id = di.delivery_id
    where di.order_item_id = v_item_id;
    if v_already_delivered + v_quantity > v_order_item.quantity then
      raise exception 'delivery exceeds remaining quantity for order line %', v_item_id using errcode = '22023';
    end if;
  end loop;

  -- Process stock rows in a stable order so concurrent multi-line deliveries lock consistently.
  for v_item, v_item_id, v_location_id, v_quantity in
    select j.value,
           (j.value ->> 'order_item_id')::uuid,
           (j.value ->> 'location_id')::uuid,
           (j.value ->> 'quantity')::numeric(12,3)
    from jsonb_array_elements(v_normalized_items) as j(value)
    join public.order_items oi on oi.id = (j.value ->> 'order_item_id')::uuid and oi.order_id = p_order_id
    order by (j.value ->> 'location_id')::uuid, oi.product_id, oi.id
  loop
    select oi.* into v_order_item from public.order_items oi where oi.id = v_item_id;
    select p.inventory_tracked into v_inventory_tracked from public.products p where p.id = v_order_item.product_id;
    if v_inventory_tracked then
      -- Lock and consume only the available quantity. A concurrent delivery waits
      -- for this row and then observes the reduced balance, never a stale amount.
      select b.quantity into v_available from public.inventory_balances b
      where b.product_id = v_order_item.product_id
        and b.location_id = v_location_id
        and b.sector_id = v_order.sector_id
      for update;
      if not found then v_available := 0; end if;
      v_quantity := least(v_quantity, v_available);
      if v_quantity <= 0 then continue; end if;
      update public.inventory_balances b
      set quantity = b.quantity - v_quantity, updated_at = now()
      where b.product_id = v_order_item.product_id
        and b.location_id = v_location_id
        and b.sector_id = v_order.sector_id
      returning b.quantity into v_new_balance;
      if not found then raise exception 'inventory balance disappeared during delivery' using errcode = '40001'; end if;
    end if;

    if v_quantity > 0 then
      insert into public.delivery_items (
        delivery_id, order_id, sector_id, order_item_id, product_id, location_id, quantity
      ) values (
        v_delivery_id, p_order_id, v_order.sector_id, v_item_id, v_order_item.product_id, v_location_id, v_quantity
      ) returning id into v_delivery_item_id;
      v_delivered_lines := v_delivered_lines + 1;
    end if;

    if v_inventory_tracked and v_quantity > 0 then
      insert into public.inventory_movements (
        sector_id, product_id, location_id, movement_type, quantity_delta,
        balance_after, delivery_item_id, actor_id
      ) values (
        v_order.sector_id, v_order_item.product_id, v_location_id, 'delivery', -v_quantity,
        v_new_balance, v_delivery_item_id, v_actor
      );
    end if;
  end loop;

  if v_delivered_lines = 0 then
    raise exception 'no stock is available for this delivery request' using errcode = '23514';
  end if;

  select not exists (
    select 1 from public.order_items oi
    where oi.order_id = p_order_id and oi.quantity > coalesce((
      select sum(di.quantity) from public.delivery_items di where di.order_item_id = oi.id
    ), 0)
  ) into v_all_delivered;
  select exists (
    select 1 from public.delivery_items di join public.deliveries d on d.id = di.delivery_id
    where d.order_id = p_order_id
  ) into v_any_delivered;
  update public.orders set prepared_at = coalesce(prepared_at, now()), status = case
    when v_all_delivered then 'delivered'
    when v_any_delivered then 'partially_delivered'
    else 'open' end
  where id = p_order_id;

  insert into public.order_events (order_id, sector_id, actor_id, event_type, details)
  values (p_order_id, v_order.sector_id, v_actor, 'delivery_recorded',
          jsonb_build_object('delivery_id', v_delivery_id, 'line_count', v_line_count));
  perform public.append_audit('order.delivery_recorded', 'order', p_order_id::text,
    v_order.sector_id, p_request_key,
    jsonb_build_object('delivery_id', v_delivery_id, 'line_count', v_line_count));
  return v_delivery_id;
end;
$$;

create or replace function public.start_order_preparation(p_order_id uuid)
returns timestamptz
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_prepared_at timestamptz;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  perform public.assert_sector_permission('orders.prepare', v_order.sector_id);
  if v_order.status in ('delivered', 'cancelled') then
    raise exception 'closed order cannot enter preparation' using errcode = '55000';
  end if;
  perform public.assert_active_sector(v_order.sector_id);
  if v_order.prepared_at is not null then return v_order.prepared_at; end if;
  update public.orders set prepared_at = now() where id = p_order_id returning prepared_at into v_prepared_at;
  insert into public.order_events (order_id, sector_id, actor_id, event_type, details)
    values (p_order_id, v_order.sector_id, auth.uid(), 'preparation_started', '{}'::jsonb);
  perform public.append_audit('order.preparation_started', 'order', p_order_id::text,
    v_order.sector_id, null, '{}'::jsonb);
  return v_prepared_at;
end;
$$;

create or replace function public.cancel_order(p_order_id uuid, p_reason text)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_order public.orders%rowtype;
  v_existing_reason text;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if p_reason is null or length(btrim(p_reason)) = 0 or char_length(p_reason) > 500 then
    raise exception 'cancellation reason is required and limited to 500 characters' using errcode = '22023';
  end if;
  if v_order.prepared_at is null then
    if v_actor is distinct from v_order.created_by
      or not public.has_permission('orders.cancel_before_preparation')
      or not public.can_access_sector(v_order.sector_id) then
      raise exception 'before preparation, only the authorized order creator may cancel' using errcode = '42501';
    end if;
  elsif not public.has_permission('orders.cancel_after_preparation')
    or not public.can_access_sector(v_order.sector_id) then
    raise exception 'after preparation, an authorized sector manager or global administrator may cancel' using errcode = '42501';
  end if;
  if v_order.status = 'delivered' then raise exception 'delivered order cannot be cancelled' using errcode = '55000'; end if;
  if v_order.status = 'cancelled' then
    select c.reason into v_existing_reason from public.order_cancellations c where c.order_id = p_order_id;
    if v_existing_reason = btrim(p_reason) then return p_order_id; end if;
    raise exception 'order already cancelled with a different reason' using errcode = '55000';
  end if;
  perform public.assert_active_sector(v_order.sector_id);
  insert into public.order_cancellations (order_id, cancelled_by, reason)
  values (p_order_id, v_actor, btrim(p_reason));
  update public.orders set status = 'cancelled' where id = p_order_id;
  insert into public.order_events (order_id, sector_id, actor_id, event_type, details)
  values (p_order_id, v_order.sector_id, v_actor, 'cancelled', jsonb_build_object('reason', btrim(p_reason)));
  perform public.append_audit('order.cancelled', 'order', p_order_id::text,
    v_order.sector_id, null, jsonb_build_object('reason', btrim(p_reason)));
  return p_order_id;
end;
$$;

create or replace function public.compensate_inventory(
  p_movement_id uuid,
  p_request_key uuid,
  p_reason text
)
returns numeric
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_original public.inventory_movements%rowtype;
  v_existing public.inventory_movements%rowtype;
  v_balance numeric(14,3);
  v_delta numeric(14,3);
begin
  if p_movement_id is null or p_request_key is null
    or p_reason is null or length(btrim(p_reason)) = 0 or char_length(p_reason) > 500 then
    raise exception 'movement, request key and a reason of at most 500 characters are required' using errcode = '22023';
  end if;
  select * into v_original from public.inventory_movements where id = p_movement_id for update;
  if not found or v_original.movement_type = 'compensation' then
    raise exception 'source movement is missing or is already a compensation' using errcode = '22023';
  end if;
  perform public.assert_sector_permission('inventory.compensate', v_original.sector_id);
  perform pg_advisory_xact_lock(hashtextextended(v_actor::text || ':' || p_request_key::text, 0));
  select * into v_existing from public.inventory_movements
    where actor_id = v_actor and request_key = p_request_key
      and movement_type in ('adjustment', 'compensation');
  if found then
    if v_existing.movement_type <> 'compensation'
      or v_existing.compensates_movement_id <> p_movement_id
      or v_existing.reason <> btrim(p_reason) then
      raise exception 'request key already used with another inventory operation' using errcode = '22023';
    end if;
    return v_existing.balance_after;
  end if;
  perform public.assert_active_sector(v_original.sector_id);

  insert into public.inventory_balances (product_id, location_id, sector_id, quantity)
    values (v_original.product_id, v_original.location_id, v_original.sector_id, 0)
    on conflict (product_id, location_id) do nothing;
  select quantity into v_balance from public.inventory_balances
    where product_id = v_original.product_id and location_id = v_original.location_id for update;
  v_delta := -v_original.quantity_delta;
  if v_balance + v_delta < 0 then
    raise exception 'compensation would make inventory negative; record an authorized correction instead' using errcode = '23514';
  end if;
  v_balance := v_balance + v_delta;
  update public.inventory_balances set quantity = v_balance, updated_at = now()
    where product_id = v_original.product_id and location_id = v_original.location_id;
  insert into public.inventory_movements (
    sector_id, product_id, location_id, movement_type, quantity_delta,
    balance_after, request_key, compensates_movement_id, reason, actor_id
  ) values (
    v_original.sector_id, v_original.product_id, v_original.location_id, 'compensation', v_delta,
    v_balance, p_request_key, p_movement_id, btrim(p_reason), v_actor
  );
  perform public.append_audit('inventory.compensated', 'inventory_movement', p_movement_id::text,
    v_original.sector_id, p_request_key,
    jsonb_build_object('compensation_movement_id', (select id from public.inventory_movements where actor_id = v_actor and request_key = p_request_key and movement_type = 'compensation'), 'delta', v_delta, 'balance_after', v_balance, 'reason', btrim(p_reason)));
  return v_balance;
end;
$$;

create or replace function public.adjust_inventory(
  p_location_id uuid,
  p_product_id uuid,
  p_delta numeric,
  p_reason text,
  p_request_key uuid
)
returns numeric
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_sector_id text;
  v_existing public.inventory_movements%rowtype;
  v_balance numeric(14,3);
begin
  if p_delta is null or p_delta = 0 or p_delta::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception 'finite, non-zero inventory delta is required' using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) = 0 or char_length(p_reason) > 500 then
    raise exception 'adjustment reason is required and limited to 500 characters' using errcode = '22023';
  end if;
  if p_request_key is null then raise exception 'request key is required' using errcode = '22023'; end if;
  if p_delta <> round(p_delta, 3) or abs(p_delta) > 99999999999.999 then
    raise exception 'inventory delta must fit three decimal places' using errcode = '22023';
  end if;
  select l.sector_id into v_sector_id from public.locations l where l.id = p_location_id;
  if not found then raise exception 'location not found' using errcode = 'P0002'; end if;
  perform public.assert_sector_permission('inventory.adjust', v_sector_id);

  perform pg_advisory_xact_lock(hashtextextended(v_actor::text || ':' || p_request_key::text, 0));
  select * into v_existing from public.inventory_movements m
  where m.actor_id = v_actor and m.request_key = p_request_key and m.movement_type = 'adjustment';
  if found then
    if v_existing.product_id <> p_product_id or v_existing.location_id <> p_location_id
      or v_existing.quantity_delta <> p_delta or v_existing.reason <> btrim(p_reason) then
      raise exception 'request key already used with a different adjustment' using errcode = '22023';
    end if;
    return v_existing.balance_after;
  end if;

  perform public.assert_active_sector(v_sector_id);
  if not exists (select 1 from public.locations l where l.id = p_location_id and l.sector_id = v_sector_id and l.active) then
    raise exception 'active location not found in authorized sector' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products p where p.id = p_product_id and p.sector_id = v_sector_id and p.active and p.inventory_tracked) then
    raise exception 'active tracked product not found in location sector' using errcode = '22023';
  end if;

  insert into public.inventory_balances (product_id, location_id, sector_id, quantity)
  values (p_product_id, p_location_id, v_sector_id, 0)
  on conflict (product_id, location_id) do nothing;
  select b.quantity into v_balance from public.inventory_balances b
  where b.product_id = p_product_id and b.location_id = p_location_id for update;
  if v_balance + p_delta < 0 then raise exception 'inventory cannot become negative' using errcode = '23514'; end if;
  v_balance := v_balance + p_delta;
  update public.inventory_balances set quantity = v_balance, updated_at = now()
  where product_id = p_product_id and location_id = p_location_id;
  insert into public.inventory_movements (
    sector_id, product_id, location_id, movement_type, quantity_delta,
    balance_after, request_key, reason, actor_id
  ) values (v_sector_id, p_product_id, p_location_id, 'adjustment', p_delta,
            v_balance, p_request_key, btrim(p_reason), v_actor);
  perform public.append_audit('inventory.adjusted', 'inventory_balance',
    p_product_id::text || ':' || p_location_id::text, v_sector_id, p_request_key,
    jsonb_build_object('delta', p_delta, 'balance_after', v_balance, 'reason', btrim(p_reason)));
  return v_balance;
end;
$$;

create or replace function public.admin_set_primary_sector(p_user_id uuid, p_sector_id text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  perform public.assert_admin_permission('users.manage');
  perform public.assert_active_sector(p_sector_id);
  if not exists (select 1 from public.sectors s where s.id = p_sector_id) then
    raise exception 'sector not found' using errcode = '22023';
  end if;
  update public.profiles set primary_sector_id = p_sector_id where user_id = p_user_id;
  if not found then raise exception 'profile not found' using errcode = 'P0002'; end if;
  delete from public.user_sector_assignments where user_id = p_user_id and sector_id = p_sector_id;
  perform public.append_audit('user.primary_sector_changed', 'profile', p_user_id::text, p_sector_id,
    null, '{}'::jsonb);
end;
$$;

-- Auth credentials are created through the backend Auth Admin API; this audited RPC
-- provisions the application profile using the administrator's aal2 user JWT.
create or replace function public.admin_provision_profile(
  p_user_id uuid,
  p_display_name text,
  p_primary_sector_id text,
  p_request_id uuid
)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  perform public.assert_admin_permission('users.manage');
  perform public.assert_active_sector(p_primary_sector_id);
  if p_request_id is null then raise exception 'request id is required for audited provisioning' using errcode = '22023'; end if;
  if p_display_name is null or length(btrim(p_display_name)) = 0 or char_length(p_display_name) > 120 then
    raise exception 'display name is required and limited to 120 characters' using errcode = '22023';
  end if;
  if not exists (select 1 from public.sectors s where s.id = p_primary_sector_id and s.active) then
    raise exception 'primary sector must be active' using errcode = '22023';
  end if;
  insert into public.profiles (user_id, display_name, primary_sector_id)
  values (p_user_id, btrim(p_display_name), p_primary_sector_id);
  perform public.append_audit('user.profile_provisioned', 'profile', p_user_id::text,
    p_primary_sector_id, p_request_id, jsonb_build_object('display_name', btrim(p_display_name)));
end;
$$;

-- Called manually once from the SQL editor by the database owner after creating
-- an Auth user through the Dashboard. This is not exposed through PostgREST.
create or replace function private.bootstrap_first_admin(p_user_id uuid, p_display_name text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
declare
  v_consumed_at timestamptz;
begin
  if p_user_id is null or p_display_name is null
    or length(btrim(p_display_name)) = 0 or char_length(p_display_name) > 120 then
    raise exception 'initial administrator and display name are required' using errcode = '22023';
  end if;
  select consumed_at into v_consumed_at from private.admin_bootstrap_state
    where singleton for update;
  if not found or v_consumed_at is not null then
    raise exception 'initial administrator bootstrap was already consumed' using errcode = '55000';
  end if;
  if exists (select 1 from public.profiles) then
    raise exception 'bootstrap is allowed only before the first application profile exists' using errcode = '55000';
  end if;
  insert into public.profiles(user_id, display_name, primary_sector_id)
    values (p_user_id, btrim(p_display_name), null);
  insert into public.user_permissions(user_id, permission_key)
  values
    (p_user_id, 'users.manage'),
    (p_user_id, 'permissions.manage'),
    (p_user_id, 'audit.read'),
    (p_user_id, 'orders.read_all'),
    (p_user_id, 'catalog.manage');
  update private.admin_bootstrap_state
    set consumed_at = clock_timestamp(), consumed_by = p_user_id where singleton;
  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
    values (null, 'security.initial_admin_bootstrap', 'profile', p_user_id::text,
      jsonb_build_object('display_name', btrim(p_display_name), 'source', 'private_owner_runbook'));
end;
$$;

revoke all on function private.bootstrap_first_admin(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.bootstrap_first_admin(uuid, text) to postgres;

create or replace function public.admin_set_sector_active(p_sector_id text, p_active boolean)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  perform public.assert_admin_permission('users.manage');
  if p_active is null then raise exception 'active flag is required' using errcode = '22023'; end if;
  update public.sectors set active = p_active where id = p_sector_id;
  if not found then raise exception 'sector not found' using errcode = 'P0002'; end if;
  perform public.append_audit(case when p_active then 'sector.activated' else 'sector.deactivated' end,
    'sector', p_sector_id, p_sector_id, null, '{}'::jsonb);
end;
$$;

create or replace function public.admin_assign_sector(p_user_id uuid, p_sector_id text, p_assigned boolean)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_primary text;
  v_changed integer;
begin
  perform public.assert_admin_permission('users.manage');
  if p_assigned is null then raise exception 'assigned flag is required' using errcode = '22023'; end if;
  if p_assigned then perform public.assert_active_sector(p_sector_id); end if;
  select p.primary_sector_id into v_primary from public.profiles p where p.user_id = p_user_id for update;
  if not found then raise exception 'profile not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.sectors s where s.id = p_sector_id) then
    raise exception 'sector not found' using errcode = '22023';
  end if;
  if p_assigned then
    if v_primary is not distinct from p_sector_id then return; end if;
    insert into public.user_sector_assignments (user_id, sector_id, assigned_by)
    values (p_user_id, p_sector_id, auth.uid()) on conflict (user_id, sector_id) do nothing;
    get diagnostics v_changed = row_count;
  else
    if v_primary is not distinct from p_sector_id then
      raise exception 'change the primary sector before unassigning it' using errcode = '22023';
    end if;
    delete from public.user_sector_assignments where user_id = p_user_id and sector_id = p_sector_id;
    get diagnostics v_changed = row_count;
  end if;
  if v_changed = 0 then return; end if;
  perform public.append_audit(case when p_assigned then 'user.sector_assigned' else 'user.sector_unassigned' end,
    'profile', p_user_id::text, p_sector_id, null, '{}'::jsonb);
end;
$$;

create or replace function public.admin_set_user_permission(p_user_id uuid, p_permission_key text, p_granted boolean)
returns void
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_changed integer;
  v_active_admins bigint;
begin
  perform public.assert_admin_permission('permissions.manage');
  if p_permission_key = 'users.manage' and p_granted = false then
    lock table public.user_permissions in share row exclusive mode;
    perform public.assert_admin_permission('permissions.manage');
  end if;
  if p_granted is null then raise exception 'granted flag is required' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p where p.user_id = p_user_id) then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.permission_catalog c where c.permission_key = p_permission_key) then
    raise exception 'unknown permission' using errcode = '22023';
  end if;
  if p_granted then
    insert into public.user_permissions (user_id, permission_key, granted_by)
    values (p_user_id, p_permission_key, auth.uid())
    on conflict (user_id, permission_key) do nothing;
    get diagnostics v_changed = row_count;
  else
    delete from public.user_permissions where user_id = p_user_id and permission_key = p_permission_key;
    get diagnostics v_changed = row_count;
    if p_permission_key = 'users.manage' and v_changed > 0 then
      select count(*) into v_active_admins from public.profiles p
        join public.user_permissions up on up.user_id = p.user_id
        where p.active and up.permission_key = 'users.manage';
      if v_active_admins <= 1 then
        raise exception 'the last active user administrator cannot be demoted' using errcode = '55000';
      end if;
    end if;
  end if;
  if v_changed = 0 then return; end if;
  perform public.append_audit(case when p_granted then 'user.permission_granted' else 'user.permission_revoked' end,
    'profile', p_user_id::text, null, null, jsonb_build_object('permission_key', p_permission_key));
end;
$$;

-- SECURITY DEFINER functions are not callable by default clients unless explicitly granted.
revoke all on function public.assert_sector_permission(text, text) from public, anon, authenticated, service_role;
revoke all on function public.assert_active_sector(text) from public, anon, authenticated, service_role;
revoke all on function public.assert_admin_permission(text) from public, anon, authenticated, service_role;
revoke all on function public.append_audit(text, text, text, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.create_order(text, text, text, text, jsonb, uuid) from public, anon, authenticated, service_role;
revoke all on function public.record_delivery(uuid, jsonb, uuid) from public, anon, authenticated, service_role;
revoke all on function public.cancel_order(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.start_order_preparation(uuid) from public, anon, authenticated, service_role;
revoke all on function public.compensate_inventory(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.adjust_inventory(uuid, uuid, numeric, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_primary_sector(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_provision_profile(uuid, text, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_sector_active(text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_assign_sector(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_user_permission(uuid, text, boolean) from public, anon, authenticated, service_role;

grant execute on function public.create_order(text, text, text, text, jsonb, uuid) to authenticated;
grant execute on function public.record_delivery(uuid, jsonb, uuid) to authenticated;
grant execute on function public.cancel_order(uuid, text) to authenticated;
grant execute on function public.start_order_preparation(uuid) to authenticated;
grant execute on function public.compensate_inventory(uuid, uuid, text) to authenticated;
grant execute on function public.adjust_inventory(uuid, uuid, numeric, text, uuid) to authenticated;
grant execute on function public.admin_set_primary_sector(uuid, text) to authenticated;
grant execute on function public.admin_provision_profile(uuid, text, text, uuid) to authenticated;
grant execute on function public.admin_set_sector_active(text, boolean) to authenticated;
grant execute on function public.admin_assign_sector(uuid, text, boolean) to authenticated;
grant execute on function public.admin_set_user_permission(uuid, text, boolean) to authenticated;

commit;
