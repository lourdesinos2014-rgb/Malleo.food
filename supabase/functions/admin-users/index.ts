import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";

const corsHeaders = (origin: string | null) => {
  const allowed = (Deno.env.get("APP_ALLOWED_ORIGINS") || "http://localhost:8000").split(",").map((value) => value.trim()).filter(Boolean);
  if (origin && !allowed.includes(origin)) throw new Response("Origin not allowed", { status: 403 });
  return { "Access-Control-Allow-Origin": origin || allowed[0], "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin", "Content-Type": "application/json" };
};
const json = (body: unknown, status = 200, headers: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });
const fail = (message: string, status: number, headers: Record<string, string>) => json({ error: message }, status, headers);

Deno.serve(async (request) => {
  let headers: Record<string, string>;
  try { headers = corsHeaders(request.headers.get("origin")); }
  catch (response) { return response as Response; }
  if (request.method === "OPTIONS") return new Response("ok", { headers });
  if (request.method !== "POST") return fail("Method not allowed", 405, headers);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return fail("Auth backend is not configured", 503, headers);
  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return fail("Authentication required", 401, headers);

  const caller = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const authAdmin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await caller.auth.getUser(token);
  if (authError || !authData.user) return fail("Invalid session", 401, headers);
  const { data: aal, error: aalError } = await caller.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError || aal?.currentLevel !== "aal2") return fail("MFA AAL2 required", 403, headers);
  const { data: allowed, error: permissionError } = await caller.rpc("has_permission", { p_permission_key: "users.manage" });
  if (permissionError || !allowed) return fail("users.manage permission required", 403, headers);
  const { data: profile, error: profileError } = await caller.from("profiles").select("active").eq("user_id", authData.user.id).maybeSingle();
  if (profileError || profile?.active !== true) return fail("Active profile required", 403, headers);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return fail("Invalid JSON", 400, headers); }
  const keys = new Set(["request_id", "email", "display_name", "primary_sector_id", "permissions"]);
  if (!body || Object.keys(body).some((key) => !keys.has(key))) return fail("Unexpected request fields", 400, headers);
  const requestId = typeof body.request_id === "string" && /^[0-9a-f-]{36}$/i.test(body.request_id) ? body.request_id : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
  const sectorId = typeof body.primary_sector_id === "string" ? body.primary_sector_id : "";
  const permissions = Array.isArray(body.permissions) ? body.permissions : [];
  if (!requestId || !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(email) || displayName.length < 1 || displayName.length > 120 || !/^[a-z][a-z0-9_]{0,63}$/.test(sectorId) || permissions.length > 20 || permissions.some((item) => typeof item !== "string" || !/^[a-z][a-z0-9_.]{1,63}$/.test(item))) return fail("Invalid invitation fields", 400, headers);
  if (permissions.length) {
    const { data: canGrant, error } = await caller.rpc("has_permission", { p_permission_key: "permissions.manage" });
    if (error || !canGrant) return fail("permissions.manage required to assign initial permissions", 403, headers);
  }
  const { data: sector, error: sectorError } = await caller.from("sectors").select("id").eq("id", sectorId).eq("active", true).maybeSingle();
  if (sectorError || !sector) return fail("Primary sector must be active", 400, headers);

  const { data: auditAccepted, error: auditError } = await caller.rpc("admin_log_auth_operation", { p_request_id: requestId, p_action: "auth.invite_requested", p_user_id: null });
  if (auditError) return fail("Could not audit invitation request", 500, headers);
  if (auditAccepted !== true) return fail("Request already processed", 409, headers);

  let newUserId: string | null = null;
  try {
    const { data: invited, error: inviteError } = await authAdmin.auth.admin.inviteUserByEmail(email, { data: { display_name: displayName } });
    if (inviteError || !invited.user) throw new Error("Invitation could not be created");
    newUserId = invited.user.id;
    const { error: provisionError } = await caller.rpc("admin_provision_profile", { p_user_id: newUserId, p_display_name: displayName, p_primary_sector_id: sectorId, p_request_id: requestId });
    if (provisionError) throw new Error("Application profile could not be provisioned");
    for (const permissionKey of [...new Set(permissions as string[])]) {
      const { error } = await caller.rpc("admin_set_user_permission", { p_user_id: newUserId, p_permission_key: permissionKey, p_granted: true });
      if (error) throw new Error("Initial permission assignment failed");
    }
    return json({ user_id: newUserId, invited: true }, 201, headers);
  } catch {
    if (newUserId) {
      const { error: deleteError } = await authAdmin.auth.admin.deleteUser(newUserId);
      await caller.rpc("admin_log_auth_operation", { p_request_id: requestId, p_action: deleteError ? "auth.invite_failed" : "auth.invite_compensated", p_user_id: newUserId });
    } else {
      await caller.rpc("admin_log_auth_operation", { p_request_id: requestId, p_action: "auth.invite_failed", p_user_id: null });
    }
    return fail("Invitation failed; the operation was audited and compensation was attempted", 502, headers);
  }
});
