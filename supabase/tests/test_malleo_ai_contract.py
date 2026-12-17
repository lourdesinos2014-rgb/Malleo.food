"""Runnable static boundary tests for MALLEO IA; no Supabase/Gemini call is made."""
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[2]
EDGE = (ROOT / "supabase/functions/malleo-ai/index.ts").read_text(encoding="utf-8")
APP = (ROOT / "app.mjs").read_text(encoding="utf-8")


class MalleoAIContractTests(unittest.TestCase):
    def test_auth_profile_and_permission_are_verified_before_data_reads(self):
        auth = EDGE.index("userClient.auth.getUser(token)")
        permission = EDGE.index('p_permission_key: "malleo_ai.read"')
        profile = EDGE.index('from("profiles").select("active")')
        order_query = EDGE.index('from("orders")')
        self.assertLess(auth, permission)
        self.assertLess(permission, profile)
        self.assertLess(profile, order_query)
        self.assertIn('return reply({ error: "invalid_session" }, 401', EDGE)
        self.assertIn('return reply({ error: "malleo_ai_read_required" }, 403', EDGE)
        self.assertIn('profile?.active !== true', EDGE)

    def test_all_operational_context_uses_the_verified_user_client_and_rls(self):
        for table in ("orders", "order_items", "deliveries", "delivery_items", "products", "inventory_balances", "locations"):
            self.assertIn(f'userClient.from("{table}")', EDGE)
        self.assertIn('global: { headers: { Authorization: `Bearer ${token}` } }', EDGE)
        self.assertIn("delivered_by,delivered_at", EDGE)
        self.assertIn("location_name", EDGE)
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", EDGE)
        self.assertNotIn("createClient(url, service", EDGE)

    def test_edge_function_has_no_application_write_path(self):
        for mutation in ("create_order", "record_delivery", "cancel_order", "adjust_inventory", "compensate_inventory", "admin_set_user_permission", "admin_provision_profile"):
            self.assertNotIn(mutation, EDGE)
        self.assertNotRegex(EDGE, r"\.from\([^\n]+\)\.(?:insert|update|upsert|delete)\(")
        self.assertEqual(EDGE.count(".rpc("), 1)  # permission check only

    def test_api_key_stays_server_side_and_provider_is_configurable(self):
        self.assertIn('Deno.env.get("GEMINI_API_KEY")', EDGE)
        self.assertIn('Deno.env.get("MALLEO_AI_PROVIDER")', EDGE)
        self.assertIn('Deno.env.get("MALLEO_AI_MODEL")', EDGE)
        for filename in ("app.mjs", "index.html", "config.js.example", "styles.css"):
            self.assertNotIn("GEMINI_API_KEY", (ROOT / filename).read_text(encoding="utf-8"))
        self.assertIn("supabase/functions/.env", (ROOT / ".gitignore").read_text(encoding="utf-8"))
        self.assertIn("GEMINI_API_KEY=REPLACE_WITH_SERVER_SIDE_KEY", (ROOT / "supabase/functions/env.example").read_text(encoding="utf-8"))

    def test_conversation_is_bounded_ephemeral_and_provider_storage_is_disabled(self):
        self.assertIn("messages.length > 9", EDGE)
        self.assertIn("messages.reduce", EDGE)
        self.assertIn("store: false", EDGE)
        self.assertIn('body: { question, messages: state.aiMessages.slice(-10, -1) }', APP)
        self.assertIn("state.aiMessages = [];", APP)
        self.assertNotIn("localStorage", APP)

    def test_limits_and_provider_errors_are_explicit(self):
        self.assertIn("MAX_REQUESTS_PER_WINDOW = 10", EDGE)
        self.assertIn("ai_provider_rate_limited", EDGE)
        self.assertIn("ai_request_rate_limited", EDGE)
        self.assertIn("Retry-After", EDGE)
        self.assertIn("ai_provider_not_configured", EDGE)
        self.assertIn("ai_external_data_transfer_not_approved", EDGE)
        self.assertIn("ai_authorized_data_unavailable", EDGE)
        self.assertIn("Alcanzaste el limite local de consultas", APP)
        self.assertIn("No se inventaron datos", APP)

    def test_chat_is_really_connected_to_ui_and_error_messages_render_in_chat(self):
        self.assertIn('data-form="ai"', APP)
        self.assertIn('functions.invoke("malleo-ai"', APP)
        self.assertIn("aiErrorMessage(error)", APP)
        self.assertIn('state.aiMessages.push({ role: "assistant", text: await aiErrorMessage(error) })', APP)

    def test_demo_fixtures_are_separate_and_fictional(self):
        seed = (ROOT / "supabase/demo/seed.sql").read_text(encoding="utf-8")
        self.assertIn("FICTIONAL DEMO FIXTURES ONLY", seed)
        self.assertIn("DEMO-CAFE-01", seed)
        self.assertIn("Saldo inicial ficticio DEMO", seed)
        self.assertNotIn("create_order", seed)
        self.assertNotIn("auth.users", seed)
        self.assertNotIn("seed.sql", "\n".join(p.name for p in (ROOT / "supabase/migrations").glob("*.sql")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
