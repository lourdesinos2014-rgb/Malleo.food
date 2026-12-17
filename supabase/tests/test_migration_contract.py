"""Static contract tests for MALLEO FOOD SQL migrations (not a PostgreSQL parser)."""

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[2]
DOC = (ROOT / "docs/ARQUITECTURA-MALLEO-FOOD.md").read_text(encoding="utf-8")
CORE = (ROOT / "supabase/migrations/20261216000100_core_schema.sql").read_text(encoding="utf-8")
RLS = (ROOT / "supabase/migrations/20261216000200_rls_policies.sql").read_text(encoding="utf-8")
RPC = (ROOT / "supabase/migrations/20261216000300_rpc_functions.sql").read_text(encoding="utf-8")
ADMIN = (ROOT / "supabase/migrations/20261216000400_admin_resources.sql").read_text(encoding="utf-8")
CATALOG = (ROOT / "supabase/migrations/20261216000500_shared_catalog.sql").read_text(encoding="utf-8")


def function_body(source: str, name: str) -> str:
    match = re.search(
        rf"create or replace function public\.{re.escape(name)}\b[\s\S]*?as \$\$([\s\S]*?)\$\$;",
        source,
        re.IGNORECASE,
    )
    if not match:
        raise AssertionError(f"missing function {name}")
    return match.group(1).lower()


class MigrationContractTests(unittest.TestCase):
    def test_migrations_are_transaction_wrapped(self):
        for path in sorted((ROOT / "supabase/migrations").glob("*.sql")):
            source = path.read_text(encoding="utf-8").lower()
            self.assertRegex(source, r"\bbegin;\s*")
            self.assertRegex(source, r"commit;\s*$")
            self.assertEqual(source.count("$$") % 2, 0, path.name)

    def test_sector_permissions_and_inactive_sector_rules(self):
        for sector in ("cocina", "limpieza", "mantenimiento", "lavanderia", "administracion", "enfermeria"):
            self.assertIn(f"('{sector}',", CORE)
        explicit = function_body(RLS, "has_explicit_sector_access")
        can_read = function_body(RLS, "can_access_sector")
        can_operate = function_body(RLS, "can_operate_in_sector")
        self.assertIn("primary_sector_id", explicit)
        self.assertIn("user_sector_assignments", explicit)
        self.assertIn("s.active", can_operate)
        self.assertIn("can_access_sector", can_operate)
        self.assertIn("can_access_sector(sector_id)", RLS)  # historical order reads remain scoped
        self.assertIn("can_operate_in_sector(sector_id)", RLS)  # operational reads require active sector
        self.assertIn("orders.read_all", RLS)
        self.assertIn("has_admin_mfa()", RLS)
        self.assertNotIn("orders.read_all", explicit)
        self.assertIn("orders.read_all", can_read)
        self.assertIn("can_access_sector(p_sector_id)", function_body(RPC, "assert_sector_permission"))
        self.assertIn("for share", function_body(RPC, "assert_active_sector"))
        self.assertIn("can_access_sector(sector_id)", RLS[RLS.index("create policy inventory_movements_read"):])

    def test_delivery_idempotency_precedes_closed_order_rejection(self):
        body = function_body(RPC, "record_delivery")
        self.assertLess(body.index("select d.id, d.request_payload"), body.index("if v_order.status = 'cancelled'"))
        self.assertLess(body.index("return v_delivery_id"), body.index("if v_order.status = 'cancelled'"))
        self.assertIn("request key already used with a different payload", body)
        self.assertIn("pg_advisory_xact_lock", body)
        self.assertIn("inventory_movements", body)
        self.assertRegex(CORE, r"delivery_item_id uuid unique")

    def test_inventory_is_transactional_nonnegative_and_sector_consistent(self):
        delivery = function_body(RPC, "record_delivery")
        adjustment = function_body(RPC, "adjust_inventory")
        self.assertIn("for update", delivery)
        self.assertIn("least(v_quantity, v_available)", delivery)
        self.assertIn("for update", delivery)
        self.assertLess(delivery.index("least(v_quantity, v_available)"), delivery.index("insert into public.delivery_items"))
        self.assertIn("v_quantity <= 0 then continue", delivery)
        self.assertIn("inventory cannot become negative", adjustment)
        self.assertIn("inventory_balances_nonnegative", CORE)
        self.assertIn("foreign key (order_item_id, order_id, sector_id, product_id)", CORE.lower())
        self.assertIn("foreign key (location_id, sector_id)", CORE.lower())
        self.assertIn("unique (delivery_id, order_item_id)", CORE.lower())
        self.assertIn("foreign key (delivery_item_id, sector_id, product_id, location_id)", CORE.lower())

    def test_json_payloads_are_allowlisted_bounded_and_normalized(self):
        create = function_body(RPC, "create_order")
        delivery = function_body(RPC, "record_delivery")
        for body in (create, delivery):
            self.assertIn("jsonb_object_length", body)
            self.assertIn("v_line_count > 100", body)
            self.assertIn("octet_length(p_items::text) > 32768", body)
            self.assertIn("round(v_raw_quantity, 3)", body)
        self.assertIn("char_length(p_notes) > 2000", create)
        self.assertIn("char_length(p_reason) > 500", function_body(RPC, "cancel_order"))

    def test_audit_is_append_only_for_application_roles_and_uses_one_permission_key(self):
        for table in ("audit_log", "inventory_movements", "deliveries", "delivery_items", "order_cancellations"):
            self.assertRegex(CORE, rf"before update or delete on public\.{table}")
            self.assertRegex(CORE, rf"before truncate on public\.{table}")
        self.assertIn("from public, service_role", RLS.lower())
        self.assertRegex(RLS.lower(), r"revoke insert, update, delete, truncate, references, trigger on[\s\S]*?from public, service_role")
        self.assertIn("audit.read", CORE)
        self.assertIn("audit.read", RLS)
        self.assertNotIn("admin.audit", DOC + CORE + RLS + RPC)
        self.assertIn("audit.read", DOC)
        for fn in ("admin_provision_profile", "admin_set_primary_sector", "admin_assign_sector",
                   "admin_set_user_permission", "admin_set_sector_active"):
            body = function_body(RPC, fn)
            self.assertIn("assert_admin_permission", body)
            self.assertIn("append_audit", body)

    def test_service_role_and_unimplemented_resources_are_documented(self):
        self.assertIn("service_role", DOC)
        self.assertIn("omitir RLS", DOC)
        self.assertIn("reportes", DOC.lower())
        self.assertIn("malleo ia", DOC.lower())
        self.assertIn("productos y ubicaciones", DOC.lower())
        self.assertIn("Auth Admin API", DOC)

    def test_order_creation_does_not_change_inventory(self):
        body = function_body(RPC, "create_order")
        self.assertNotIn("inventory_balances", body)
        self.assertIn("order.created", body)
        self.assertIn("append_audit", body)

    def test_cancellation_closes_only_the_remaining_work(self):
        body = function_body(RPC, "cancel_order")
        self.assertIn("for update", body)
        self.assertIn("insert into public.order_cancellations", body)
        self.assertIn("update public.orders set status = 'cancelled'", body)
        self.assertNotIn("update public.deliveries", body)
        self.assertNotIn("update public.delivery_items", body)
        self.assertIn("append_audit", body)
        self.assertIn("orders.cancel_before_preparation", body)
        self.assertIn("orders.cancel_after_preparation", body)
        self.assertIn("v_actor is distinct from v_order.created_by", body)
        self.assertIn("can_access_sector(v_order.sector_id)", body)
        self.assertLess(body.index("orders.cancel_after_preparation"), body.index("if v_order.status = 'cancelled'"))

    def test_preparation_and_partial_stock_delivery_are_recorded_as_real_amounts(self):
        self.assertIn("prepared_at timestamptz", CORE)
        preparation = function_body(RPC, "start_order_preparation")
        self.assertIn("orders.prepare", preparation)
        self.assertIn("preparation_started", preparation)
        delivery = function_body(RPC, "record_delivery")
        self.assertIn("set prepared_at = coalesce(prepared_at, now())", delivery)
        self.assertIn("quantity_delta,\n        balance_after", delivery)
        self.assertIn("-v_quantity", delivery)

    def test_inventory_compensation_is_audited_idempotent_and_single_use(self):
        body = function_body(RPC, "compensate_inventory")
        self.assertIn("assert_sector_permission('inventory.compensate'", body)
        self.assertIn("compensates_movement_id", body)
        self.assertIn("request key already used with another inventory operation", body)
        self.assertIn("inventory.compensated", body)
        self.assertIn("inventory_movements_balance_nonnegative", CORE)
        self.assertRegex(CORE, r"compensates_movement_id uuid unique")
        self.assertIn("inventory.compensate", CORE)

    def test_initial_administrator_bootstrap_is_private_one_time_and_signup_is_disabled(self):
        bootstrap = re.search(
            r"create or replace function private\.bootstrap_first_admin[\s\S]*?\$\$;",
            RPC,
            re.IGNORECASE,
        )
        self.assertIsNotNone(bootstrap)
        body = bootstrap.group(0).lower()
        self.assertIn("for update", body)
        self.assertIn("consumed_at", body)
        self.assertIn("profiles", body)
        self.assertIn("security.initial_admin_bootstrap", body)
        grant_text = RPC[RPC.index("revoke all on function private.bootstrap_first_admin"):RPC.index("create or replace function public.admin_set_sector_active")].lower()
        self.assertIn("from public, anon, authenticated, service_role", grant_text)
        self.assertIn("to postgres", grant_text)
        self.assertIn("enable_signup = false", (ROOT / "supabase/config.toml").read_text(encoding="utf-8"))

    def test_security_definer_paths_and_service_role_function_grants_are_closed(self):
        for path in sorted((ROOT / "supabase/migrations").glob("*.sql")):
            source = path.read_text(encoding="utf-8")
            for declaration in re.finditer(r"create or replace function[\s\S]*?as \$\$", source, re.IGNORECASE):
                header = declaration.group(0).lower()
                if "security definer" in header:
                    self.assertIn("set search_path = pg_catalog, public", header, path.name)
        for name in ("append_audit", "assert_admin_permission", "record_delivery", "compensate_inventory"):
            matching = re.search(rf"revoke all on function public\.{name}\([^;]+;", RPC, re.IGNORECASE)
            self.assertIsNotNone(matching, name)
            self.assertIn("service_role", matching.group(0))

    def test_migration_order_and_frontend_rpc_contracts(self):
        names = [p.name for p in sorted((ROOT / "supabase/migrations").glob("*.sql"))]
        self.assertEqual(names, [
            "20261216000100_core_schema.sql",
            "20261216000200_rls_policies.sql",
            "20261216000300_rpc_functions.sql",
            "20261216000400_admin_resources.sql",
            "20261216000500_shared_catalog.sql",
        ])
        app = (ROOT / "app.mjs").read_text(encoding="utf-8")
        called = set(re.findall(r'rpc\("([a-z_]+)"', app))
        defined = set(re.findall(r"create or replace function public\.([a-z_]+)", "\n".join([
            p.read_text(encoding="utf-8") for p in sorted((ROOT / "supabase/migrations").glob("*.sql"))
        ]), re.IGNORECASE))
        self.assertFalse(called - defined, f"frontend RPCs without SQL functions: {called - defined}")
        for permission in ("orders.prepare", "orders.cancel_before_preparation", "orders.cancel_after_preparation", "inventory.compensate"):
            self.assertIn(permission, CORE)
            self.assertIn(permission, app)

    def test_profile_bootstrap_rpc_is_audited_and_correlatable(self):
        body = function_body(RPC, "admin_provision_profile")
        self.assertIn("assert_admin_permission('users.manage')", body)
        self.assertIn("p_request_id", body)
        self.assertIn("append_audit", body)

    def test_catalog_admin_rpc_is_mfa_sector_scoped_and_audited(self):
        for name in ("admin_upsert_product", "admin_upsert_location"):
            body = function_body(ADMIN, name)
            self.assertIn("assert_admin_permission('catalog.manage')", body)
            self.assertIn("can_operate_in_sector(p_sector_id)", body)
            self.assertIn("assert_active_sector(p_sector_id)", body)
            self.assertIn("append_audit", body)
        self.assertIn("'catalog.manage'", ADMIN)
        self.assertIn("public.has_admin_mfa()", ADMIN)

    def test_admin_profile_deactivation_keeps_one_admin_and_audits(self):
        body = function_body(ADMIN, "admin_set_profile_active")
        self.assertIn("assert_admin_permission('users.manage')", body)
        self.assertIn("lock table public.user_permissions", body)
        self.assertIn("last active user administrator", body)
        self.assertIn("append_audit", body)

    def test_auth_admin_edge_is_the_only_service_role_auth_path(self):
        source = (ROOT / "supabase/functions/admin-users/index.ts").read_text(encoding="utf-8")
        self.assertIn("SUPABASE_SERVICE_ROLE_KEY", source)
        self.assertIn("auth.admin.inviteUserByEmail", source)
        self.assertIn('"admin_provision_profile"', source)
        self.assertIn('"admin_set_user_permission"', source)
        self.assertIn('"admin_log_auth_operation"', source)
        self.assertIn("currentLevel !== \"aal2\"", source)
        self.assertNotIn("serviceKey).from(", source)

    def test_shared_catalog_keeps_sector_instances_and_scopes_sharing(self):
        self.assertIn("create table public.catalog_items", CATALOG.lower())
        self.assertIn("add column catalog_item_id uuid", CATALOG.lower())
        self.assertIn("products_catalog_item_sector_unique", CATALOG)
        self.assertIn("catalog_items_sync_products", CATALOG)
        share = function_body(CATALOG, "admin_share_catalog_product")
        self.assertIn("assert_admin_permission('catalog.manage')", share)
        self.assertIn("can_operate_in_sector(v_source.sector_id)", share)
        self.assertIn("can_operate_in_sector(p_target_sector_id)", share)
        self.assertIn("assert_active_sector(p_target_sector_id)", share)
        self.assertIn("on conflict (catalog_item_id, sector_id) do nothing", share)
        self.assertIn("catalog.product_shared", share)
        self.assertIn("admin_set_sector_product_active", CATALOG)

    def test_ai_edge_is_permission_scoped_read_only_and_stateless_by_default(self):
        source = (ROOT / "supabase/functions/malleo-ai/index.ts").read_text(encoding="utf-8")
        self.assertIn("malleo_ai.read", source)
        self.assertIn("MALLEO_AI_EXTERNAL_DATA_APPROVED", source)
        self.assertIn("store: false", source)
        self.assertIn("userClient.from(\"orders\")", source)
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", source)
        for mutation in ("create_order", "record_delivery", "cancel_order", "adjust_inventory"):
            self.assertNotIn(f'userClient.rpc("{mutation}"', source)
        self.assertNotIn("auth.admin", source)


if __name__ == "__main__":
    unittest.main(verbosity=2)
