"""Static application contract checks; these do not replace browser/integration tests."""
from pathlib import Path
import hashlib
import json
import unittest


ROOT = Path(__file__).resolve().parents[2]
APP = (ROOT / "app.mjs").read_text(encoding="utf-8")
HTML = (ROOT / "index.html").read_text(encoding="utf-8")
SW = (ROOT / "sw.js").read_text(encoding="utf-8")
ADMIN_FN = (ROOT / "supabase/functions/admin-users/index.ts").read_text(encoding="utf-8")
AI_FN = (ROOT / "supabase/functions/malleo-ai/index.ts").read_text(encoding="utf-8")


class ApplicationContractTests(unittest.TestCase):
    def test_frontend_uses_supabase_and_no_demo_local_storage(self):
        self.assertIn("@supabase/supabase-js@2.120.1", APP)
        self.assertIn('rpc("create_order"', APP)
        self.assertIn('rpc("record_delivery"', APP)
        self.assertIn('rpc("cancel_order"', APP)
        self.assertIn('rpc("adjust_inventory"', APP)
        self.assertIn('rpc("admin_share_catalog_product"', APP)
        self.assertIn('rpc("start_order_preparation"', APP)
        self.assertIn('rpc("compensate_inventory"', APP)
        self.assertIn('can("orders.cancel_before_preparation")', APP)
        self.assertIn('can("orders.cancel_after_preparation")', APP)
        self.assertNotIn("localStorage", APP)
        self.assertNotIn("initialState", APP)

    def test_pwa_shell_does_not_cache_api_responses(self):
        manifest = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "Malleo Food")
        self.assertIn("serviceWorker", APP)
        self.assertIn("url.origin !== self.location.origin", SW)
        self.assertIn('url.pathname.includes("/rest/")', SW)
        self.assertIn('url.pathname.includes("/functions/")', SW)
        self.assertIn("STATIC_FILES.some((path) => url.pathname.endsWith(path))", SW)
        self.assertNotIn("SHELL.some", SW)

    def test_inventory_movement_readers_can_reach_inventory_page(self):
        self.assertIn('can("inventory.read_movements") || can("inventory.compensate")) items.push({ id: "inventory"', APP)
        self.assertIn('(can("inventory.read_movements") || can("inventory.compensate")) ? `<button class="secondary-button" data-action="movements"', APP)

    def test_operational_forms_reuse_idempotency_keys_until_success(self):
        for form in ("order", "delivery", "adjustment"):
            self.assertIn(f'data-form="{form}"', APP)
        self.assertGreaterEqual(APP.count('name="request_key" value="${uuid()}"'), 3)
        self.assertIn('fd.get("request_key")', APP)

    def test_admin_and_ai_are_called_only_through_protected_functions(self):
        self.assertIn('functions.invoke("admin-users"', APP)
        self.assertIn('functions.invoke("malleo-ai"', APP)
        self.assertIn("SUPABASE_SERVICE_ROLE_KEY", ADMIN_FN)
        self.assertIn('Deno.env.get("MALLEO_AI_EXTERNAL_DATA_APPROVED") !== "true"', AI_FN)
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", AI_FN)

    def test_configuration_is_explicit_and_never_contains_a_service_key(self):
        template = (ROOT / "config.js.example").read_text(encoding="utf-8")
        self.assertIn("supabaseUrl", template)
        self.assertIn("supabaseAnonKey", template)
        self.assertNotIn("serviceRoleKey", template)
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", template)
        self.assertIn("MALLEO_AI_EXTERNAL_DATA_APPROVED=false", (ROOT / "supabase/functions/env.example").read_text(encoding="utf-8"))

    def test_original_demo_files_are_preserved_byte_for_byte(self):
        expected = {
            "README.md": "3C790FBE9A171746078321A6A98CD6C7F41EDBEA99AD48FCBA8B1C5382C8B42B",
            "index.html": "73BE9F69A623F3816A01ED78A82DE374E9BDA8786DC357E2C90D56D6948E82BE",
            "app.js": "EB57FBF7A40147144884EB2B81CE548CEC07906769B6BA02A954822B5967CD7B",
            "styles.css": "3D6D70DFBFA48B1BDB60AD66A3F1B460C48F021A602DAA12F1646C012DF50C31",
            "favicon.svg": "A80E51094C4F535944EE6908E99C9CA4E4F0CF7CB30328FCF866447B2EA4D937",
        }
        for name, digest in expected.items():
            preserved = ROOT / "legacy-demo" / name
            self.assertTrue(preserved.is_file(), name)
            self.assertEqual(hashlib.sha256(preserved.read_bytes()).hexdigest().upper(), digest, name)


if __name__ == "__main__":
    unittest.main(verbosity=2)
