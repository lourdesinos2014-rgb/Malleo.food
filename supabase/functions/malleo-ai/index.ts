import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";

type ReadContext = { orders: unknown[]; orderLines: unknown[]; balances: unknown[]; products: unknown[]; locations: unknown[]; reports: unknown; conversation: string };
interface AIProvider { answer(question: string, context: ReadContext): Promise<string> }

class GeminiProvider implements AIProvider {
  async answer(question: string, context: ReadContext): Promise<string> {
    const key = Deno.env.get("GEMINI_API_KEY");
    const model = Deno.env.get("MALLEO_AI_MODEL") || "gemini-3.8-flash";
    if (!key) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ model, store: false, background: false, system_instruction: "Sos MALLEO IA, asistente operativo de solo lectura de Malleo Lodge. Respondé en español usando exclusivamente el contexto autorizado provisto. No supongas datos. Si falta información, decilo. No ordenes ni propongas ejecutar cambios en registros.", input: `Consulta: ${question}\n\nDatos autorizados actuales (JSON): ${JSON.stringify(context)}` }),
      });
      if (response.status === 429) throw new Error("AI_RATE_LIMITED");
      if (!response.ok) throw new Error("AI_PROVIDER_UNAVAILABLE");
      const result = await response.json();
      const answer = result?.steps?.filter((step: { type?: string }) => step.type === "model_output").flatMap((step: { content?: Array<{ type?: string; text?: string }> }) => step.content || []).filter((part: { type?: string }) => part.type === "text").map((part: { text?: string }) => part.text || "").join("\n").trim();
      if (!answer) throw new Error("AI_EMPTY_RESPONSE");
      return answer;
    } finally { clearTimeout(timeout); }
  }
}

const corsHeaders = (origin: string | null) => {
  const allowed = (Deno.env.get("APP_ALLOWED_ORIGINS") || "http://localhost:8000").split(",").map((value) => value.trim()).filter(Boolean);
  if (origin && !allowed.includes(origin)) throw new Response("Origin not allowed", { status: 403 });
  return { "Access-Control-Allow-Origin": origin || allowed[0], "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin", "Content-Type": "application/json" };
};
const reply = (body: unknown, status: number, headers: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });

Deno.serve(async (request) => {
  let headers: Record<string, string>;
  try { headers = corsHeaders(request.headers.get("origin")); } catch (response) { return response as Response; }
  if (request.method === "OPTIONS") return new Response("ok", { headers });
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405, headers);
  if (Deno.env.get("MALLEO_AI_EXTERNAL_DATA_APPROVED") !== "true") return reply({ error: "ai_external_data_transfer_not_approved" }, 503, headers);
  const providerName = Deno.env.get("MALLEO_AI_PROVIDER") || "gemini";
  if (providerName !== "gemini") return reply({ error: "ai_provider_not_supported" }, 503, headers);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!url || !anonKey || !token) return reply({ error: "authentication_required" }, 401, headers);
  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !authData.user) return reply({ error: "invalid_session" }, 401, headers);
  const { data: allowed, error: permissionError } = await userClient.rpc("has_permission", { p_permission_key: "malleo_ai.read" });
  if (permissionError || !allowed) return reply({ error: "malleo_ai_read_required" }, 403, headers);
  const { data: profile, error: profileError } = await userClient.from("profiles").select("active").eq("user_id", authData.user.id).maybeSingle();
  if (profileError || profile?.active !== true) return reply({ error: "active_profile_required" }, 403, headers);
  let body: unknown;
  try { body = await request.json(); } catch { return reply({ error: "invalid_json" }, 400, headers); }
  if (!body || typeof body !== "object" || Object.keys(body).some((key) => !["question", "messages"].includes(key))) return reply({ error: "unexpected_fields" }, 400, headers);
  const question = typeof (body as { question?: unknown }).question === "string" ? (body as { question: string }).question.trim() : "";
  if (!question || question.length > 1200) return reply({ error: "question_required_max_1200_chars" }, 400, headers);
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages) || messages.length > 10 || messages.some((message) => !message || typeof message !== "object"
    || Object.keys(message).some((key) => !["role", "text"].includes(key))
    || !["user", "assistant"].includes((message as { role?: unknown }).role as string)
    || typeof (message as { text?: unknown }).text !== "string" || (message as { text: string }).text.length > 1200)
    || messages.reduce((sum, message) => sum + String((message as { text: string }).text).length, 0) > 6000) {
    return reply({ error: "invalid_temporary_chat_context" }, 400, headers);
  }

  try {
    // These user-scoped PostgREST reads retain the caller JWT and RLS; the service role is never used.
    const { data: orders, error: orderError } = await userClient.from("orders").select("id,order_number,sector_id,status,created_at").order("created_at", { ascending: false }).limit(60);
    if (orderError) throw new Error("READ_FAILED");
    const orderIds = (orders || []).map((order) => order.id);
    const [linesResult, productsResult, balancesResult, locationsResult] = await Promise.all([
      orderIds.length ? userClient.from("order_items").select("order_id,product_name,unit,quantity").in("order_id", orderIds) : Promise.resolve({ data: [], error: null }),
      userClient.from("products").select("id,sector_id,name,unit,inventory_tracked").eq("active", true).limit(300),
      userClient.from("inventory_balances").select("product_id,location_id,sector_id,quantity,updated_at").limit(500),
      userClient.from("locations").select("id,sector_id,name,code").eq("active", true).limit(200),
    ]);
    if (linesResult.error || productsResult.error || balancesResult.error || locationsResult.error) throw new Error("READ_FAILED");
    const productNames = new Map((productsResult.data || []).map((product) => [product.id, product.name]));
    const locationNames = new Map((locationsResult.data || []).map((location) => [location.id, location.name]));
    const context: ReadContext = {
      orders: (orders || []).map(({ id, order_number, sector_id, status, created_at }) => ({ id, order_number, sector_id, status, created_at })),
      orderLines: linesResult.data || [],
      products: productsResult.data || [],
      locations: locationsResult.data || [],
      balances: (balancesResult.data || []).map((balance) => ({ ...balance, product_name: productNames.get(balance.product_id) || "Producto", location_name: locationNames.get(balance.location_id) || "Ubicación" })),
      reports: {
        visibleOrders: (orders || []).length,
        openOrders: (orders || []).filter((order) => ["open", "partially_delivered"].includes(order.status)).length,
        deliveredOrders: (orders || []).filter((order) => order.status === "delivered").length,
        cancelledOrders: (orders || []).filter((order) => order.status === "cancelled").length,
        bySector: [...new Set((orders || []).map((order) => order.sector_id))].map((sectorId) => ({
          sectorId,
          count: (orders || []).filter((order) => order.sector_id === sectorId).length,
          open: (orders || []).filter((order) => order.sector_id === sectorId && ["open", "partially_delivered"].includes(order.status)).length,
        })),
      },
      conversation: "",
    };
    const provider: AIProvider = new GeminiProvider();
    const temporaryConversation = messages.map((message) => `${(message as { role: string }).role}: ${(message as { text: string }).text}`).join("\n");
    const answer = await provider.answer(question, { ...context, conversation: temporaryConversation });
    return reply({ answer }, 200, headers);
  } catch (error) {
    const code = error instanceof Error ? error.message : "AI_PROVIDER_UNAVAILABLE";
    if (code === "AI_PROVIDER_NOT_CONFIGURED") return reply({ error: "ai_provider_not_configured" }, 503, headers);
    if (code === "AI_RATE_LIMITED") return reply({ error: "ai_provider_rate_limited" }, 429, headers);
    return reply({ error: "ai_temporarily_unavailable" }, 503, headers);
  }
});
