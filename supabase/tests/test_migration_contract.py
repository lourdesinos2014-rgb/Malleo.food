"""Static contract tests for MALLEO FOOD SQL migrations (not a PostgreSQL parser)."""

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[2]
DOC = (ROOT / "docs/ARQUITECTURA-MALLEO-FOOD.md").read_text(encoding="utf-8")
CORE = (ROOT / "supabase/migrations/20261216000100_core_schema.sql").read_text(encoding="utf-8")
RLS = (ROOT / "supabase/migrations/20261216000200_rls_policies.sql").read_text(encoding="utf-8")
RPC = (ROOT / "supabase/migrations/20261216000300_rpc_functions.sql").read_text(encoding="utf-8")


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
        self.assertIn("has_explicit_sector_access", can_operate)
        self.assertIn("can_access_sector(sector_id)", RLS)  # historical order reads remain scoped
        self.assertIn("can_operate_in_sector(sector_id)", RLS)  # operational reads require active sector
        self.assertIn("orders.read_all", RLS)
        self.assertIn("has_admin_mfa()", RLS)
        self.assertNotIn("orders.read_all", explicit)
        self.assertIn("orders.read_all", can_read)
        self.assertIn("has_explicit_sector_access(p_sector_id)", function_body(RPC, "assert_sector_permission"))
        self.assertIn("for share", function_body(RPC, "assert_active_sector"))
        self.assertIn("has_explicit_sector_access(sector_id)", RLS[RLS.index("create policy inventory_movements_read"):])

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
        self.assertIn("b.quantity >= v_quantity", delivery)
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

    def test_profile_bootstrap_rpc_is_audited_and_correlatable(self):
        body = function_body(RPC, "admin_provision_profile")
        self.assertIn("assert_admin_permission('users.manage')", body)
        self.assertIn("p_request_id", body)
        self.assertIn("append_audit", body)


if __name__ == "__main__":
    unittest.main(verbosity=2)
