const app = document.querySelector("#app");
const toastRegion = document.querySelector("#toast-region");
const labels = { dashboard: "Panel", orders: "Pedidos", inventory: "Inventario", catalog: "Productos", reports: "Reportes", admin: "Administración", ai: "MALLEO IA", mfa: "Seguridad" };
const state = { client: null, session: null, user: null, profile: null, sectors: [], sectorIds: [], permissions: new Set(), orders: [], orderItems: [], products: [], locations: [], balances: [], page: "dashboard", modal: null, aiMessages: [], mfa: null, busy: false, compensationRetries: new Map() };
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const can = (permission) => state.permissions.has(permission);
const uuid = () => crypto.randomUUID();
const money = (value) => new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 2 }).format(Number(value || 0));
const qty = (value) => new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 }).format(Number(value || 0));
const labelStatus = (value) => ({ open: "Pendiente", partially_delivered: "Entrega parcial", delivered: "Entregado", cancelled: "Cancelado" })[value] || value;
const notify = (message, error = false) => { const node = document.createElement("div"); node.className = `toast${error ? " toast-error" : ""}`; node.textContent = message; toastRegion.append(node); setTimeout(() => node.remove(), 4500); };
const humanError = (error) => {
  const message = error?.message || String(error || "Error desconocido");
  if (/JWT|token|auth/i.test(message)) return "La sesión venció. Iniciá sesión nuevamente.";
  if (/insufficient|stock|saldo/i.test(message)) return "No hay existencias suficientes en esa ubicación para completar la entrega.";
  if (/permission|sector access|42501/i.test(message)) return "Tu usuario no tiene permiso para esta operación o sector.";
  if (/network|fetch/i.test(message)) return "No se pudo conectar. Revisá la conexión e intentá otra vez.";
  return message;
};
async function aiErrorMessage(error) {
  let code = error?.code || error?.message || "";
  try {
    if (error?.context instanceof Response) code = (await error.context.clone().json())?.error || code;
  } catch { /* use the generic, non-sensitive message */ }
  const messages = {
    authentication_required: "La sesion no esta disponible. Volve a iniciar sesion.",
    invalid_session: "La sesion vencio. Volve a iniciar sesion.",
    malleo_ai_read_required: "Tu cuenta no tiene el permiso individual malleo_ai.read.",
    active_profile_required: "El perfil esta desactivado. Contacta a una persona administradora.",
    ai_provider_not_configured: "MALLEO IA todavia no tiene una API key configurada como secreto del servidor.",
    ai_external_data_transfer_not_approved: "La transferencia de datos al proveedor sigue desactivada en el entorno local.",
    ai_provider_not_supported: "El proveedor configurado no esta disponible.",
    ai_provider_key_rejected: "Gemini rechazo la API key del servidor. Revisala en la configuracion local.",
    ai_provider_model_configuration_error: "Gemini no acepto el modelo o la solicitud. Revisa MALLEO_AI_MODEL.",
    ai_request_rate_limited: "Alcanzaste el limite local de consultas. Espera un minuto e intenta otra vez.",
    ai_provider_rate_limited: "Gemini alcanzo su cuota temporal. Espera un poco e intenta otra vez.",
    ai_authorized_data_unavailable: "No se pudieron consultar tus datos autorizados. No se genero una respuesta con datos inventados.",
    ai_provider_timeout: "Gemini tardo demasiado en responder. Intenta otra vez.",
    ai_response_incomplete: "Gemini devolvio una respuesta incompleta. Intenta con una consulta mas breve.",
    ai_empty_response: "Gemini no devolvio texto. Intenta otra vez.",
    request_too_large: "La consulta o el historial temporal superan el limite permitido.",
  };
  return messages[code] || "MALLEO IA no esta disponible en este momento. No se inventaron datos.";
}
const run = async (action) => {
  if (state.busy) return;
  state.busy = true;
  document.querySelectorAll("button[type=submit]").forEach((button) => { button.disabled = true; button.dataset.previousText ||= button.textContent; button.textContent = "Procesando…"; });
  try { await action(); } catch (error) { console.error("Malleo Food request failed", error); notify(humanError(error), true); }
  finally { state.busy = false; document.querySelectorAll("button[type=submit]").forEach((button) => { button.disabled = false; if (button.dataset.previousText) button.textContent = button.dataset.previousText; }); }
};
const request = async (table, query) => { const { data, error } = await query; if (error) throw error; return data ?? []; };
const rpc = async (name, params) => { const { data, error } = await state.client.rpc(name, params); if (error) throw error; return data; };
const allowedSectors = () => state.sectors.filter((sector) => sector.active && (state.sectorIds.includes(sector.id) || (state.aal2 && (can("users.manage") || can("orders.read_all")))));
const sectorName = (id) => state.sectors.find((sector) => sector.id === id)?.name || id || "—";

function renderLogin(message = "") {
  app.innerHTML = `<main class="auth-screen"><section class="auth-card"><div class="brand-lockup"><span class="brand-mark">M</span><div><strong>malleo<span>.</span></strong><small>FOOD MANAGEMENT</small></div></div><p class="eyebrow">MALLEO LODGE</p><h1>Ingresar</h1><p class="muted">Usá la cuenta que te asignó un administrador.</p>${message ? `<p class="notice notice-error" role="alert">${escapeHtml(message)}</p>` : ""}<form data-form="login" class="stack-form"><label>Correo electrónico<input name="email" type="email" autocomplete="username" maxlength="254" required /></label><label>Contraseña<input name="password" type="password" autocomplete="current-password" minlength="8" required /></label><button class="primary-button" type="submit">Ingresar</button></form><button class="link-button" data-action="forgot">Recuperar acceso</button></section></main>`;
}

function renderPasswordReset() {
  app.innerHTML = `<main class="auth-screen"><section class="auth-card"><p class="eyebrow">RECUPERAR ACCESO</p><h1>Nueva contraseña</h1><p>Elegí una contraseña de al menos 8 caracteres.</p><form data-form="password-reset" class="stack-form"><label>Nueva contraseña<input name="password" type="password" minlength="8" autocomplete="new-password" required></label><button class="primary-button" type="submit">Guardar contraseña</button></form></section></main>`;
}

function renderSetup() {
  app.innerHTML = `<main class="auth-screen"><section class="auth-card"><div class="brand-lockup"><span class="brand-mark">M</span><div><strong>malleo<span>.</span></strong><small>FOOD MANAGEMENT</small></div></div><p class="eyebrow">CONFIGURACIÓN LOCAL</p><h1>Conectá Supabase</h1><p>La aplicación no incluye datos de demostración. Copiá <code>config.js.example</code> como <code>config.js</code> y completá la URL y la clave publicable/anon del proyecto.</p><div class="notice">No coloques una clave <code>service_role</code> en el navegador. Abrí la app con HTTPS o en localhost.</div></section></main>`;
}

function renderNoAccess() {
  app.innerHTML = `<main class="auth-screen"><section class="auth-card"><div class="brand-lockup"><span class="brand-mark">M</span><div><strong>malleo<span>.</span></strong><small>FOOD MANAGEMENT</small></div></div><p class="eyebrow">ACCESO RESTRINGIDO</p><h1>Cuenta no habilitada</h1><p>Tu usuario no tiene un perfil operativo activo. Contactá a un administrador.</p><button class="secondary-button" data-action="logout">Cerrar sesión</button></section></main>`;
}

function navItems() {
  const items = [{ id: "dashboard", text: "Panel" }, { id: "orders", text: "Pedidos" }];
  if (can("inventory.read") || can("inventory.adjust") || can("inventory.read_movements") || can("inventory.compensate")) items.push({ id: "inventory", text: "Inventario" });
  if (can("orders.create") || can("inventory.read")) items.push({ id: "catalog", text: "Productos" });
  if (can("reports.read")) items.push({ id: "reports", text: "Reportes" });
  if (["users.manage", "permissions.manage", "catalog.manage", "audit.read"].some(can)) items.push({ id: "admin", text: "Administración" });
  if (can("malleo_ai.read")) items.push({ id: "ai", text: "MALLEO IA" });
  return items;
}

function shell(content) {
  const initials = (state.profile?.display_name || state.user?.email || "MF").split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join("");
  const sectors = state.sectors.filter((sector) => state.sectorIds.includes(sector.id)).map((sector) => sector.name).join(" · ");
  app.innerHTML = `<div class="live-shell"><aside class="live-sidebar" id="sidebar"><a class="brand-lockup" href="#" data-page="dashboard"><span class="brand-mark">M</span><div><strong>malleo<span>.</span></strong><small>FOOD MANAGEMENT</small></div></a><p class="nav-caption">OPERACIÓN</p><nav>${navItems().map((item) => `<button class="nav-link ${state.page === item.id ? "active" : ""}" data-page="${item.id}">${escapeHtml(item.text)}${item.id === "orders" ? `<span class="nav-count">${state.orders.filter((order) => ["open", "partially_delivered"].includes(order.status)).length}</span>` : ""}</button>`).join("")}</nav><div class="sidebar-bottom"><div class="user-card"><span class="avatar">${escapeHtml(initials)}</span><div><strong>${escapeHtml(state.profile?.display_name || state.user?.email)}</strong><small>${escapeHtml(sectors || "Sin sector")}</small></div></div><button class="link-button signout" data-action="logout">Cerrar sesión</button></div></aside><main class="live-main"><header class="live-topbar"><button class="mobile-menu" data-action="menu" aria-label="Abrir navegación">☰</button><span>Malleo Lodge <b>/</b> ${escapeHtml(labels[state.page] || "Panel")}</span><time>${new Intl.DateTimeFormat("es-AR", { dateStyle: "full" }).format(new Date())}</time></header><section class="live-content">${content}</section></main></div>${state.modal ? `<div class="modal-backdrop" data-action="close-modal"><section class="live-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button class="close-button" data-action="close-modal" aria-label="Cerrar">×</button>${state.modal}</section></div>` : ""}`;
}

function pageHeading(kicker, title, subtitle, action = "") { return `<div class="page-heading"><div><p class="eyebrow">${escapeHtml(kicker)}</p><h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}</p></div>${action}</div>`; }
function renderDashboard() {
  const activeOrders = state.orders.filter((order) => ["open", "partially_delivered"].includes(order.status));
  const low = state.balances.filter((row) => Number(row.quantity) <= 0);
  return `${pageHeading("MALLEO FOOD", "Panel operativo", "Pedidos y existencias de tus sectores autorizados.", can("orders.create") ? `<button class="primary-button" data-action="new-order">＋ Nuevo pedido</button>` : "")}<div class="metrics-grid">${metricCard("Pedidos abiertos", activeOrders.length)}${metricCard("Entregas registradas", state.orders.filter((order) => order.status === "delivered").length)}${metricCard("Sectores activos", allowedSectors().length)}${metricCard("Productos visibles", state.products.length)}</div><div class="panel"><div class="panel-heading"><div><h2>Pedidos recientes</h2><p>Actualizados desde Supabase</p></div><button class="secondary-button" data-page="orders">Ver pedidos</button></div>${activeOrders.length ? `<div class="order-list">${activeOrders.slice(0, 6).map(orderCard).join("")}</div>` : `<p class="empty-state">No hay pedidos abiertos en tus sectores.</p>`}</div>${state.profile && !state.aal2 && ["users.manage", "permissions.manage", "catalog.manage", "audit.read"].some(can) ? `<div class="notice notice-warn">Las operaciones administrativas requieren segundo factor AAL2. <button class="link-button" data-page="mfa">Configurar/verificar MFA</button></div>` : ""}`;
}
function metricCard(title, value) { return `<article class="metric-card"><span>${escapeHtml(title)}</span><strong>${escapeHtml(value)}</strong></article>`; }

function orderCard(order) {
  const items = state.orderItems.filter((item) => item.order_id === order.id);
  const deliveredByItem = deliveredTotals(order.id);
  const lines = items.map((item) => { const delivered = deliveredByItem[item.id] || 0; return `<li>${escapeHtml(item.product_name)} ? ${qty(delivered)} / ${qty(item.quantity)} ${escapeHtml(item.unit)}</li>`; }).join("");
  const canDeliver = can("orders.deliver") && ["open", "partially_delivered"].includes(order.status);
  const openOrder = ["open", "partially_delivered"].includes(order.status);
  const canPrepare = can("orders.prepare") && openOrder && !order.prepared_at;
  const canCancelBefore = openOrder && !order.prepared_at && order.created_by === state.session?.user?.id && can("orders.cancel_before_preparation");
  const canCancelAfter = openOrder && Boolean(order.prepared_at) && can("orders.cancel_after_preparation");
  const deliveryHistory = (state.deliveries || []).filter((delivery) => delivery.order_id === order.id).map((delivery) => {
    const actor = state.profiles?.find((profile) => profile.user_id === delivery.delivered_by)?.display_name || delivery.delivered_by;
    const lines = delivery.delivery_items.map((line) => `${qty(line.quantity)} ? ${escapeHtml(state.orderItems.find((item) => item.id === line.order_item_id)?.product_name || line.order_item_id)}`).join("; ");
    return `<li>${escapeHtml(new Date(delivery.delivered_at).toLocaleString("es-AR"))} ? Responsable ${escapeHtml(actor)} ? ${lines}</li>`;
  }).join("");
  const cancellation = (state.cancellations || []).find((event) => event.order_id === order.id);
  const cancellationHistory = cancellation ? `<li>${escapeHtml(new Date(cancellation.cancelled_at).toLocaleString("es-AR"))} ? Cancelado por ${escapeHtml(cancellation.cancelled_by)} ? ${escapeHtml(cancellation.reason)}</li>` : "";
  const history = deliveryHistory || cancellationHistory ? `<details class="order-history"><summary>Historial de entregas y cancelacion</summary><ul>${deliveryHistory}${cancellationHistory}</ul></details>` : "";
  return `<article class="order-card"><div class="order-card-head"><div><strong>Pedido #${escapeHtml(order.order_number)}</strong><span>${escapeHtml(sectorName(order.sector_id))} ? ${new Date(order.created_at).toLocaleString("es-AR")}</span></div><span class="status-chip ${escapeHtml(order.status)}">${escapeHtml(labelStatus(order.status))}</span></div><p><b>${escapeHtml(order.guest_name || "Sin huesped")}</b> ? ${escapeHtml(order.service_location)}</p>${order.notes ? `<p class="muted">${escapeHtml(order.notes)}</p>` : ""}<ul>${lines || "<li>Pedido sin lineas</li>"}</ul>${history}<div class="card-actions">${canPrepare ? `<button class="secondary-button" data-action="prepare" data-id="${escapeHtml(order.id)}">Iniciar preparacion</button>` : ""}${canDeliver ? `<button class="primary-button" data-action="deliver" data-id="${escapeHtml(order.id)}">Registrar entrega</button>` : ""}${canCancelBefore || canCancelAfter ? `<button class="secondary-button danger-button" data-action="cancel" data-id="${escapeHtml(order.id)}">Cancelar remanente</button>` : ""}</div></article>`;
}
async function loadMovements() {
  return request("inventory_movements", state.client.from("inventory_movements").select("id,sector_id,product_id,location_id,movement_type,quantity_delta,balance_after,compensates_movement_id,reason,created_at").order("created_at", { ascending: false }).limit(100));
}
async function showMovements() {
  const rows = await loadMovements();
  const compensatedIds = new Set(rows.filter((row) => row.compensates_movement_id).map((row) => row.compensates_movement_id));
  formModal("Movimientos recientes", `<div class="audit-list">${rows.map((row) => `<article><time>${escapeHtml(new Date(row.created_at).toLocaleString("es-AR"))}</time><strong>${escapeHtml(row.movement_type)} - ${qty(row.quantity_delta)}</strong><span>${escapeHtml(sectorName(row.sector_id))} - saldo ${qty(row.balance_after)} - ${escapeHtml(row.reason || "delivery")}</span>${can("inventory.compensate") && row.movement_type !== "compensation" && !compensatedIds.has(row.id) ? `<button class="secondary-button" data-action="compensate" data-id="${escapeHtml(row.id)}">Compensar</button>` : ""}</article>`).join("") || "Sin movimientos."}</div>`);
}
function deliveredTotals(orderId) {
  const map = {};
  for (const delivery of state.deliveries || []) if (delivery.order_id === orderId) for (const line of delivery.delivery_items || []) map[line.order_item_id] = (map[line.order_item_id] || 0) + Number(line.quantity);
  return map;
}
function renderOrders() {
  const filters = `<div class="toolbar"><input class="form-control" data-search="orders" placeholder="Buscar por pedido, huésped o ubicación" aria-label="Buscar pedidos"><select class="form-control" data-filter="orders"><option value="">Todos los estados</option><option value="open">Pendientes</option><option value="partially_delivered">Entrega parcial</option><option value="delivered">Entregados</option><option value="cancelled">Cancelados</option></select></div>`;
  return `${pageHeading("OPERACIÓN", "Pedidos", "Los pedidos se registran automáticamente; el stock solo cambia al confirmar entregas.", can("orders.create") ? `<button class="primary-button" data-action="new-order">＋ Nuevo pedido</button>` : "")}${filters}<div class="order-list" id="orders-list">${state.orders.map(orderCard).join("") || `<p class="empty-state">No hay pedidos visibles para tus sectores.</p>`}</div>`;
}

function renderInventory() {
  const rows = state.products.filter((product) => product.inventory_tracked && product.active).flatMap((product) =>
    state.locations.filter((location) => location.sector_id === product.sector_id && location.active).map((location) => {
      const balance = state.balances.find((item) => item.product_id === product.id && item.location_id === location.id);
      const quantity = Number(balance?.quantity || 0);
      return `<tr><td>${escapeHtml(product.name)}</td><td>${escapeHtml(location.name)}</td><td>${qty(quantity)} ${escapeHtml(product.unit)}</td><td>${escapeHtml(sectorName(product.sector_id))}</td><td>${can("inventory.adjust") ? `<button class="secondary-button" data-action="adjust" data-product="${escapeHtml(product.id)}" data-location="${escapeHtml(location.id)}">Ajustar</button>` : "?"}</td></tr>`;
    })
  ).join("");
  return `${pageHeading("EXISTENCIAS", "Inventario por ubicacion", "Los ajustes dejan un movimiento auditado.")}${(can("inventory.read_movements") || can("inventory.compensate")) ? `<button class="secondary-button" data-action="movements">Ver movimientos</button>` : ""}<div class="table-panel"><div class="table-scroll"><table><thead><tr><th>Producto</th><th>Ubicacion</th><th>Existencia</th><th>Sector</th><th>Accion</th></tr></thead><tbody>${rows || `<tr><td colspan="5">No hay ubicaciones o productos inventariables activos.</td></tr>`}</tbody></table></div></div>`;
}
function renderCatalog() {
  return `${pageHeading("CATÁLOGO", "Productos", "Catálogo activo en los sectores a los que tenés acceso.")}<div class="catalog-grid">${state.products.map((product) => `<article class="catalog-card"><p class="eyebrow">${escapeHtml(sectorName(product.sector_id))}</p><h2>${escapeHtml(product.name)}</h2><p>${escapeHtml(product.sku || "Sin SKU")} · ${escapeHtml(product.unit)}</p><strong>${money(product.unit_price)}</strong>${product.inventory_tracked ? `<span class="status-chip">Controla existencias</span>` : `<span class="status-chip">Sin descuento de stock</span>`}</article>`).join("") || `<p class="empty-state">No hay productos activos en tus sectores operativos.</p>`}</div>`;
}

function renderReports() {
  if (!can("reports.read")) return `${pageHeading("REPORTES", "Acceso restringido", "Tu usuario no tiene el permiso individual reports.read.")}`;
  const completed = state.orders.filter((order) => order.status === "delivered").length;
  const partial = state.orders.filter((order) => order.status === "partially_delivered").length;
  const cancelled = state.orders.filter((order) => order.status === "cancelled").length;
  const bySector = allowedSectors().map((sector) => `<tr><td>${escapeHtml(sector.name)}</td><td>${state.orders.filter((order) => order.sector_id === sector.id).length}</td><td>${state.orders.filter((order) => order.sector_id === sector.id && order.status === "delivered").length}</td></tr>`).join("");
  return `${pageHeading("REPORTES", "Reporte operativo", "Agregados sobre pedidos visibles por RLS; no incluye datos de otros sectores.")}<div class="metrics-grid">${metricCard("Pedidos consultados", state.orders.length)}${metricCard("Completos", completed)}${metricCard("Parciales", partial)}${metricCard("Cancelados", cancelled)}</div><div class="table-panel"><table><thead><tr><th>Sector</th><th>Pedidos</th><th>Completados</th></tr></thead><tbody>${bySector}</tbody></table></div>`;
}

function renderAdmin() {
  const sections = [];
  const permissionUserControl = state.profiles?.length ? `<select name="user_id" required>${state.profiles.map((p) => `<option value="${escapeHtml(p.user_id)}">${escapeHtml(p.display_name || p.user_id)}</option>`).join("")}</select>` : `<input name="user_id" type="text" pattern="[0-9a-fA-F-]{36}" required placeholder="UUID del usuario">`;
  const productRows = state.products.map((p) => `<div class="admin-product"><button class="secondary-button" data-action="edit-product" data-id="${escapeHtml(p.id)}">Editar ${escapeHtml(p.name)} ? ${escapeHtml(sectorName(p.sector_id))}</button>${p.active ? `<button class="secondary-button" data-action="share-product" data-id="${escapeHtml(p.id)}">Compartir</button>` : ""}<button class="secondary-button" data-action="set-product-active" data-id="${escapeHtml(p.id)}" data-active="${p.active ? "false" : "true"}">${p.active ? "Desactivar en sector" : "Activar en sector"}</button></div>`).join("");
  if (can("users.manage")) sections.push(`<section class="panel"><h2>Crear cuenta</h2><p>Envía una invitación desde Auth Admin API en la función segura. Se crea el perfil auditado en la misma solicitud.</p><form data-form="create-user" class="form-grid"><label>Correo<input name="email" type="email" maxlength="254" required></label><label>Nombre visible<input name="display_name" maxlength="120" required></label><label>Sector principal<select name="primary_sector_id" required>${allowedSectors().map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}</select></label><label>Permisos iniciales (solo con permissions.manage)<input name="permissions" placeholder="orders.create,inventory.read"></label><button class="primary-button" type="submit">Invitar usuario</button></form></section>`);
  if (can("catalog.manage")) sections.push(`<section class="panel"><h2>Administrar productos</h2><form data-form="product" class="form-grid"><input type="hidden" name="id"><label>Sector<select name="sector_id" required>${allowedSectors().map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}</select></label><label>Nombre<input name="name" maxlength="160" required></label><label>SKU<input name="sku" maxlength="64"></label><label>Unidad<input name="unit" maxlength="32" required></label><label>Precio unitario<input name="unit_price" type="number" min="0" step="0.01" value="0" required></label><label class="check-label"><input name="inventory_tracked" type="checkbox" checked> Descontar stock al entregar</label><label class="check-label"><input name="active" type="checkbox" checked> Activo</label><button class="primary-button" type="submit">Guardar producto</button></form><div class="admin-list">${productRows}</div><form data-form="share-product" class="form-grid"><label>Producto compartido<select name="product_id" required>${state.products.filter((p) => p.active).map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} ? ${escapeHtml(sectorName(p.sector_id))}</option>`).join("")}</select></label><label>Habilitar en sector<select name="sector_id" required>${allowedSectors().map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}</select></label><button class="primary-button" type="submit">Compartir catalogo</button></form></section><section class="panel"><h2>Administrar ubicaciones</h2><form data-form="location" class="form-grid"><input type="hidden" name="id"><label>Sector<select name="sector_id" required>${allowedSectors().map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}</select></label><label>Código<input name="code" maxlength="64" required></label><label>Nombre<input name="name" maxlength="120" required></label><label class="check-label"><input name="active" type="checkbox" checked> Activa</label><button class="primary-button" type="submit">Guardar ubicación</button></form><div class="admin-list">${state.locations.map((l) => `<button class="secondary-button" data-action="edit-location" data-id="${escapeHtml(l.id)}">Editar ${escapeHtml(l.name)}</button>`).join("")}</div></section>`);
  if (can("users.manage")) sections.push(`<section class="panel"><div class="panel-heading"><div><h2>Asignaciones de sector</h2><p>Las asignaciones son explícitas y las administra el servidor.</p></div></div><div class="admin-list">${state.assignments?.map((a) => `<span>${escapeHtml(a.display_name || a.user_id)} · ${escapeHtml(sectorName(a.sector_id))} ${a.is_primary ? "(principal)" : ""}</span>`).join("") || "No hay asignaciones adicionales."}</div><form data-form="assignment" class="form-grid"><label>Usuario<select name="user_id" required>${state.profiles?.map((p) => `<option value="${escapeHtml(p.user_id)}">${escapeHtml(p.display_name || p.user_id)}</option>`).join("")}</select></label><label>Sector<select name="sector_id">${state.sectors.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}${s.active ? "" : " (inactivo)"}</option>`).join("")}</select></label><label>Acción<select name="assigned"><option value="true">Asignar</option><option value="false">Quitar</option></select></label><button class="primary-button" type="submit">Guardar asignación</button></form></section>`);
  if (can("users.manage")) sections.push(`<section class="panel"><h2>Usuarios y sectores principales</h2><div class="admin-list">${state.profiles?.map((p) => `<article class="user-admin-row"><span>${escapeHtml(p.display_name || p.user_id)} ? ${escapeHtml(sectorName(p.primary_sector_id))} ? ${p.active ? "Activo" : "Desactivado"}</span><button class="secondary-button" data-action="toggle-profile" data-id="${escapeHtml(p.user_id)}" data-active="${p.active ? "false" : "true"}">${p.active ? "Desactivar" : "Reactivar"}</button></article>`).join("")}</div><form data-form="primary-sector" class="form-grid"><label>Usuario<select name="user_id">${state.profiles?.map((p) => `<option value="${escapeHtml(p.user_id)}">${escapeHtml(p.display_name || p.user_id)}</option>`).join("")}</select></label><label>Nuevo sector principal<select name="sector_id">${allowedSectors().map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}</select></label><button class="primary-button" type="submit">Cambiar sector principal</button></form><form data-form="sector-active" class="form-grid"><label>Sector<select name="sector_id">${state.sectors.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}</select></label><label>Estado<select name="active"><option value="true">Activo</option><option value="false">Desactivado</option></select></label><button class="primary-button" type="submit">Guardar estado del sector</button></form></section>`);
  if (can("permissions.manage")) sections.push(`<section class="panel"><h2>Permisos individuales</h2><form data-form="permission" class="form-grid"><label>Usuario${permissionUserControl}</label><label>Permiso<select name="permission_key">${state.permissionCatalog?.map((p) => `<option value="${escapeHtml(p.permission_key)}">${escapeHtml(p.permission_key)} · ${escapeHtml(p.description)}</option>`).join("")}</select></label><label>Acción<select name="granted"><option value="true">Otorgar</option><option value="false">Revocar</option></select></label><button class="primary-button" type="submit">Guardar permiso</button></form><p class="muted">Asigná cada permiso explícitamente. Los cambios requieren AAL2 y quedan auditados.</p></section>`);
  if (can("audit.read")) sections.push(`<section class="panel"><div class="panel-heading"><div><h2>Auditoría</h2><p>Solo lectura con permiso audit.read y AAL2.</p></div><button class="secondary-button" data-action="audit">Actualizar</button></div><div class="audit-list">${state.audit?.map((event) => `<article><time>${escapeHtml(new Date(event.created_at).toLocaleString("es-AR"))}</time><strong>${escapeHtml(event.action)}</strong><span>${escapeHtml(event.entity_type)} ${escapeHtml(event.entity_id || "")} · ${escapeHtml(event.sector_id || "global")}</span></article>`).join("") || "Seleccioná actualizar para consultar eventos."}</div></section>`);
  if (!sections.length) sections.push(`<p class="notice">No tenés permisos administrativos individuales.</p>`);
  return `${pageHeading("GESTIÓN", "Administración", "Las operaciones administrativas se validan en RPC/Edge Function y exigen MFA AAL2.")}${sections.join("")}`;
}

function renderAI() {
  return `${pageHeading("ASISTENTE DE LECTURA", "MALLEO IA", "Consulta de solo lectura limitada por RLS a tus sectores. La conversación existe solo en memoria de esta sesión.")}<section class="panel ai-panel"><div class="ai-messages" id="ai-messages">${state.aiMessages.length ? state.aiMessages.map((m) => `<article class="ai-message ${m.role}"><strong>${m.role === "user" ? "Vos" : "MALLEO IA"}</strong><p>${escapeHtml(m.text)}</p></article>`).join("") : `<p class="empty-state">Preguntá por pedidos abiertos, entregas o existencias autorizadas. Las respuestas reales requieren que el backend y el proveedor estén configurados; si no están disponibles, se informa el error sin simular datos.</p>`}</div><form data-form="ai" class="ai-input"><label class="sr-only" for="ai-question">Consulta a MALLEO IA</label><textarea id="ai-question" name="question" maxlength="1200" required placeholder="¿Qué pedidos siguen pendientes?"></textarea><button class="primary-button" type="submit">Consultar</button></form><p class="muted">No se guardan conversaciones. El proveedor externo solo recibe datos cuando el backend está habilitado con transferencia aprobada.</p></section>`;
}

function renderMfa() {
  const qr = state.mfa?.qr ? `<img class="mfa-qr" alt="Código QR de inscripción TOTP" src="${escapeHtml(state.mfa.qr)}"><p>Clave manual: <code>${escapeHtml(state.mfa.secret)}</code></p>` : "";
  return `${pageHeading("SEGURIDAD", "Verificación en dos pasos", "Las operaciones administrativas se bloquean hasta que Supabase confirme el nivel AAL2.")}<section class="panel mfa-panel">${state.mfa?.factorId ? `<p>Escaneá el código con una aplicación autenticadora y escribí el código de seis dígitos.</p>${qr}` : `<p>Ingresá el código de tu factor TOTP. Si todavía no tenés uno, iniciá la inscripción.</p>`}<form data-form="mfa" class="inline-form"><label>Código de autenticación<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,8}" minlength="6" maxlength="8" required></label><button class="primary-button" type="submit">Verificar</button></form>${state.mfa?.factorId ? "" : `<button class="secondary-button" data-action="enroll-mfa">Inscribir autenticador TOTP</button>`}</section>`;
}

function renderPage() {
  if (!state.session) return renderLogin();
  if (!state.profile?.active) return renderNoAccess();
  if (state.passwordRecovery) return renderPasswordReset();
  const pages = { dashboard: renderDashboard, orders: renderOrders, inventory: renderInventory, catalog: renderCatalog, reports: renderReports, admin: renderAdmin, ai: renderAI, mfa: renderMfa };
  if (!(state.page in pages)) state.page = "dashboard";
  const isAdmin = ["users.manage", "permissions.manage", "catalog.manage", "audit.read"].some(can);
  if (state.page === "admin" && isAdmin && !state.aal2) state.page = "mfa";
  shell(pages[state.page]());
}

async function hydrate() {
  const { data: auth } = await state.client.auth.getUser();
  state.user = auth.user;
  if (!state.user) { state.session = null; state.profile = null; state.aiMessages = []; renderPage(); return; }
  const { data: sessionData } = await state.client.auth.getSession();
  state.session = sessionData.session;
  const { data: assurance } = await state.client.auth.mfa.getAuthenticatorAssuranceLevel();
  state.aal2 = assurance?.currentLevel === "aal2";
  state.profile = await request("profiles", state.client.from("profiles").select("user_id,display_name,primary_sector_id,active").eq("user_id", state.user.id).maybeSingle());
  if (!state.profile?.active) { state.permissions.clear(); state.sectorIds = []; renderPage(); return; }
  const [permissions, assignments, sectors] = await Promise.all([
    request("user_permissions", state.client.from("user_permissions").select("permission_key").eq("user_id", state.user.id)),
    request("user_sector_assignments", state.client.from("user_sector_assignments").select("sector_id").eq("user_id", state.user.id)),
    request("sectors", state.client.from("sectors").select("id,name,active").order("name")),
  ]);
  state.permissions = new Set(permissions.map((item) => item.permission_key));
  state.sectorIds = [...new Set([state.profile.primary_sector_id, ...assignments.map((item) => item.sector_id)].filter(Boolean))];
  state.sectors = sectors;
  await refreshData();
  if (isAdminLike() && !state.aal2 && state.page === "admin") state.page = "mfa";
  renderPage();
}
function isAdminLike() { return ["users.manage", "permissions.manage", "catalog.manage", "audit.read"].some(can); }

async function refreshData() {
  const [orders, products, locations, balances] = await Promise.all([
    request("orders", state.client.from("orders").select("*").order("created_at", { ascending: false }).limit(200)),
    can("orders.create") || can("inventory.read") || can("inventory.adjust") || can("inventory.compensate") || can("catalog.manage") || can("malleo_ai.read") ? request("products", state.client.from("products").select("*").order("name").then((result) => can("catalog.manage") ? result : { ...result, data: result.data?.filter((product) => product.active) })) : Promise.resolve([]),
    can("orders.deliver") || can("inventory.read") || can("inventory.adjust") || can("inventory.compensate") || can("catalog.manage") ? request("locations", state.client.from("locations").select("*").order("name").then((result) => can("catalog.manage") ? result : { ...result, data: result.data?.filter((location) => location.active) })) : Promise.resolve([]),
    can("inventory.read") || can("inventory.adjust") || can("inventory.compensate") || can("malleo_ai.read") ? request("inventory_balances", state.client.from("inventory_balances").select("*")) : Promise.resolve([]),
  ]);
  state.orders = orders;
  state.products = products;
  state.locations = locations;
  state.balances = balances;
  const ids = orders.map((order) => order.id);
  state.orderItems = ids.length ? await request("order_items", state.client.from("order_items").select("*").in("order_id", ids)) : [];
  const deliveries = ids.length ? await request("deliveries", state.client.from("deliveries").select("id,order_id,delivered_by,delivered_at").in("order_id", ids)) : [];
  const deliveryIds = deliveries.map((delivery) => delivery.id);
  const deliveryItems = deliveryIds.length ? await request("delivery_items", state.client.from("delivery_items").select("delivery_id,order_id,order_item_id,quantity,location_id,created_at").in("delivery_id", deliveryIds)) : [];
  state.deliveries = deliveries.map((delivery) => ({ ...delivery, delivery_items: deliveryItems.filter((item) => item.delivery_id === delivery.id) }));
  state.cancellations = ids.length ? await request("order_cancellations", state.client.from("order_cancellations").select("order_id,cancelled_by,reason,cancelled_at").in("order_id", ids)) : [];
  if (can("reports.read")) state.reportOrderIds = orders.map((order) => order.id);
}

function formModal(title, body) {
  state.modal = `<h2 id="modal-title">${escapeHtml(title)}</h2>${body}`;
  renderPage();
}
function openOrder() {
  const sectors = allowedSectors();
  if (!sectors.length || !state.products.length) throw new Error("Se requiere un sector autorizado y al menos un producto activo.");
  const sectorOptions = sectors.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("");
  const productOptions = (sectorId) => state.products.filter((p) => p.sector_id === sectorId && p.active).map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.unit)})</option>`).join("");
  formModal("Nuevo pedido", `<form data-form="order" class="stack-form"><input type="hidden" name="request_key" value="${uuid()}"><label>Sector solicitante<select name="sector_id" required>${sectorOptions}</select></label><label>Ubicación de servicio<input name="service_location" maxlength="120" required placeholder="Habitación, cabaña o sector"></label><label>Huésped (opcional)<input name="guest_name" maxlength="120"></label><label>Notas<textarea name="notes" maxlength="2000"></textarea></label><div class="line-builder" id="order-lines">${orderLine(productOptions(sectors[0].id))}</div><button class="secondary-button" data-action="add-order-line" type="button">＋ Agregar artículo</button><div class="modal-actions"><button class="secondary-button" data-action="close-modal" type="button">Cancelar</button><button class="primary-button" type="submit">Registrar pedido</button></div></form>`);
  const sectorSelect = document.querySelector('[data-form="order"] [name="sector_id"]');
  sectorSelect?.addEventListener("change", () => { const optionHtml = productOptions(sectorSelect.value); document.querySelectorAll("[data-order-line] select[name=product_id]").forEach((select) => { select.innerHTML = optionHtml; }); });
}
function orderLine(options) { return `<div class="order-line" data-order-line><label>Producto<select name="product_id" required>${options}</select></label><label>Cantidad<input name="quantity" type="number" min="0.001" max="999999999" step="0.001" value="1" required></label><button type="button" class="link-button" data-action="remove-order-line" aria-label="Quitar línea">Quitar</button></div>`; }

function openDelivery(orderId) {
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) throw new Error("Pedido no disponible.");
  const delivered = deliveredTotals(orderId);
  const pendingItems = state.orderItems.filter((item) => item.order_id === orderId && Number(item.quantity) - (delivered[item.id] || 0) > 0);
  const locations = state.locations.filter((location) => location.sector_id === order.sector_id && location.active);
  if (!pendingItems.length) throw new Error("No quedan cantidades pendientes para entregar.");
  if (!locations.length) throw new Error("No hay ubicaciones activas en el sector del pedido.");
  const lineInputs = pendingItems.map((item) => {
    const remaining = Number(item.quantity) - (delivered[item.id] || 0);
    const options = locations.map((location) => `<option value="${escapeHtml(location.id)}">${escapeHtml(location.name)}</option>`).join("");
    return `<div class="order-line delivery-line"><input type="hidden" name="order_item_id" value="${escapeHtml(item.id)}"><label>${escapeHtml(item.product_name)} · pendiente ${qty(remaining)} ${escapeHtml(item.unit)}<input name="quantity" type="number" min="0.001" max="${remaining}" step="0.001" value="${remaining}" required></label><label>Ubicación<select name="location_id" required>${options}</select></label></div>`;
  }).join("");
  formModal(`Entrega del pedido #${order.order_number}`, `<p>Se registra cada cantidad real como movimiento independiente. Una repetición segura conserva su clave solo durante esta solicitud.</p><form data-form="delivery" data-order="${escapeHtml(order.id)}" class="stack-form"><input type="hidden" name="request_key" value="${uuid()}"><div class="line-builder">${lineInputs}</div><div class="modal-actions"><button class="secondary-button" data-action="close-modal" type="button">Volver</button><button class="primary-button" type="submit">Confirmar entrega</button></div></form>`);
}

function openAdjustment(productId, locationId) {
  const product = state.products.find((item) => item.id === productId);
  const location = state.locations.find((item) => item.id === locationId);
  formModal("Ajuste auditado de inventario", `<p>${escapeHtml(product?.name || "Producto")} · ${escapeHtml(location?.name || "Ubicación")}</p><form data-form="adjustment" data-product="${escapeHtml(productId)}" data-location="${escapeHtml(locationId)}" class="stack-form"><input type="hidden" name="request_key" value="${uuid()}"><label>Cambio (+ recepción, − corrección)<input name="delta" type="number" step="0.001" min="-99999999999.999" max="99999999999.999" required></label><label>Motivo<textarea name="reason" maxlength="500" required></textarea></label><button class="primary-button" type="submit">Registrar movimiento</button></form>`);
}

async function loadAdminData() {
  if (!state.aal2) throw new Error("Las operaciones administrativas requieren MFA AAL2.");
  const tasks = [];
  if (can("users.manage")) {
    state.profiles = await request("profiles", state.client.from("profiles").select("user_id,display_name,primary_sector_id,active").order("display_name"));
    state.assignments = (await request("user_sector_assignments", state.client.from("user_sector_assignments").select("user_id,sector_id"))).map((row) => ({ ...row, display_name: state.profiles.find((p) => p.user_id === row.user_id)?.display_name, is_primary: state.profiles.find((p) => p.user_id === row.user_id)?.primary_sector_id === row.sector_id }));
  }
  if (can("permissions.manage")) tasks.push(request("permission_catalog", state.client.from("permission_catalog").select("permission_key,description,administrative").order("permission_key")).then((rows) => { state.permissionCatalog = rows; }));
  if (can("audit.read")) await loadAudit();
  await Promise.all(tasks);
  if (state.page === "admin") renderPage();
}
async function loadAudit() { state.audit = await request("audit_log", state.client.from("audit_log").select("id,actor_id,action,entity_type,entity_id,sector_id,request_id,details,created_at").order("created_at", { ascending: false }).limit(100)); }

async function startMfaEnrollment() {
  const { data, error } = await state.client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Malleo Food" });
  if (error) throw error;
  state.mfa = { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret, challengeId: null };
  renderPage();
}

async function submitMfa(form) {
  const code = String(new FormData(form).get("code") || "").trim();
  let factorId = state.mfa?.factorId;
  if (!factorId) {
    const { data, error } = await state.client.auth.mfa.listFactors();
    if (error) throw error;
    factorId = data?.totp?.find((factor) => factor.status === "verified")?.id;
  }
  if (!factorId) throw new Error("No hay un factor TOTP verificado; seleccioná inscribir autenticador.");
  const { data: challenge, error: challengeError } = await state.client.auth.mfa.challenge({ factorId });
  if (challengeError) throw challengeError;
  const { error } = await state.client.auth.mfa.verify({ factorId, challengeId: challenge.id, code });
  if (error) throw error;
  state.mfa = null;
  await hydrate();
  notify("Segundo factor verificado.");
}

async function handleSubmit(event) {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  await run(async () => {
    const type = form.dataset.form;
    const fd = new FormData(form);
    if (type === "login") {
      const { error } = await state.client.auth.signInWithPassword({ email: fd.get("email"), password: fd.get("password") });
      if (error) throw error;
      await hydrate();
    } else if (type === "password-reset") {
      const { error } = await state.client.auth.updateUser({ password: String(fd.get("password")) });
      if (error) throw error;
      await state.client.auth.signOut(); state.session = null; state.passwordRecovery = false; renderLogin("Contraseña actualizada. Iniciá sesión con la nueva contraseña.");
    } else if (type === "order") {
      const items = [...form.querySelectorAll("[data-order-line]")].map((line) => ({ product_id: line.querySelector('[name="product_id"]').value, quantity: Number(line.querySelector('[name="quantity"]').value) }));
      const id = await rpc("create_order", { p_sector_id: fd.get("sector_id"), p_service_location: String(fd.get("service_location")).trim(), p_guest_name: String(fd.get("guest_name") || "").trim() || null, p_notes: String(fd.get("notes") || "").trim() || null, p_items: items, p_request_key: fd.get("request_key") });
      state.modal = null; await refreshData(); state.page = "orders"; renderPage(); notify(`Pedido registrado (#${state.orders.find((o) => o.id === id)?.order_number || ""}).`);
    } else if (type === "delivery") {
      const rows = [...form.querySelectorAll(".delivery-line")].map((line) => ({ order_item_id: line.querySelector('[name="order_item_id"]').value, location_id: line.querySelector('[name="location_id"]').value, quantity: Number(line.querySelector('[name="quantity"]').value) }));
      await rpc("record_delivery", { p_order_id: form.dataset.order, p_items: rows, p_request_key: fd.get("request_key") });
      state.modal = null; await refreshData(); renderPage(); notify("Se registro la cantidad disponible; el remanente sigue pendiente.");
    } else if (type === "adjustment") {
      await rpc("adjust_inventory", { p_location_id: form.dataset.location, p_product_id: form.dataset.product, p_delta: Number(fd.get("delta")), p_reason: String(fd.get("reason")).trim(), p_request_key: fd.get("request_key") });
      state.modal = null; await refreshData(); renderPage(); notify("Movimiento de inventario registrado.");
    } else if (type === "mfa") {
      await submitMfa(form);
    } else if (type === "create-user") {
      if (!state.aal2 || !can("users.manage")) throw new Error("Requiere users.manage y MFA AAL2.");
      const permissions = can("permissions.manage") ? String(fd.get("permissions") || "").split(",").map((key) => key.trim()).filter(Boolean) : [];
      if (!can("permissions.manage") && String(fd.get("permissions") || "").trim()) throw new Error("Asignar permisos requiere permissions.manage.");
      const { error } = await state.client.functions.invoke("admin-users", { body: { request_id: uuid(), email: String(fd.get("email")).trim().toLowerCase(), display_name: String(fd.get("display_name")).trim(), primary_sector_id: fd.get("primary_sector_id"), permissions } });
      if (error) throw error;
      await loadAdminData(); notify("Invitación enviada y perfil provisionado.");
    } else if (type === "product") {
      await rpc("admin_upsert_product", { p_product_id: fd.get("id") || null, p_sector_id: fd.get("sector_id"), p_sku: String(fd.get("sku") || "").trim() || null, p_name: String(fd.get("name")).trim(), p_unit: String(fd.get("unit")).trim(), p_unit_price: Number(fd.get("unit_price")), p_inventory_tracked: fd.get("inventory_tracked") === "on", p_active: fd.get("active") === "on" });
      await refreshData(); renderPage(); notify("Producto guardado con auditoría.");
    } else if (type === "share-product") {
      await rpc("admin_share_catalog_product", { p_product_id: fd.get("product_id"), p_target_sector_id: fd.get("sector_id") });
      await refreshData(); await loadAdminData(); notify("Producto compartido en el sector.");
    } else if (type === "location") {
      await rpc("admin_upsert_location", { p_location_id: fd.get("id") || null, p_sector_id: fd.get("sector_id"), p_code: String(fd.get("code")).trim(), p_name: String(fd.get("name")).trim(), p_active: fd.get("active") === "on" });
      await refreshData(); renderPage(); notify("Ubicación guardada con auditoría.");
    } else if (type === "assignment") {
      await rpc("admin_assign_sector", { p_user_id: fd.get("user_id"), p_sector_id: fd.get("sector_id"), p_assigned: fd.get("assigned") === "true" });
      await loadAdminData(); notify("Asignación guardada.");
    } else if (type === "permission") {
      await rpc("admin_set_user_permission", { p_user_id: fd.get("user_id"), p_permission_key: fd.get("permission_key"), p_granted: fd.get("granted") === "true" });
      await loadAdminData(); notify("Permiso individual actualizado.");
    } else if (type === "primary-sector") {
      await rpc("admin_set_primary_sector", { p_user_id: fd.get("user_id"), p_sector_id: fd.get("sector_id") });
      await loadAdminData(); notify("Sector principal actualizado.");
    } else if (type === "sector-active") {
      await rpc("admin_set_sector_active", { p_sector_id: fd.get("sector_id"), p_active: fd.get("active") === "true" });
      await refreshData(); await loadAdminData(); notify("Estado del sector actualizado.");
    } else if (type === "ai") {
      const question = String(fd.get("question") || "").trim();
      state.aiMessages.push({ role: "user", text: question });
      state.aiMessages = state.aiMessages.slice(-20);
      renderPage();
      const { data, error } = await state.client.functions.invoke("malleo-ai", { body: { question, messages: state.aiMessages.slice(-10, -1) } });
      if (error) {
        state.aiMessages.push({ role: "assistant", text: await aiErrorMessage(error) });
        state.aiMessages = state.aiMessages.slice(-20);
        renderPage();
        return;
      }
      if (typeof data?.answer !== "string" || !data.answer.trim()) {
        state.aiMessages.push({ role: "assistant", text: "MALLEO IA devolvio una respuesta vacia. Intenta otra vez." });
        renderPage();
        return;
      }
      state.aiMessages.push({ role: "assistant", text: data.answer });
      renderPage();
    }
  });
}

function editProduct(id) {
  const product = state.products.find((item) => item.id === id);
  if (!product) return;
  renderAdmin();
  const form = document.querySelector('[data-form="product"]');
  for (const key of ["id", "sector_id", "name", "sku", "unit", "unit_price"]) if (form.elements[key]) form.elements[key].value = product[key] ?? "";
  form.elements.inventory_tracked.checked = product.inventory_tracked;
  form.elements.active.checked = product.active;
  form.scrollIntoView({ behavior: "smooth", block: "center" });
}
function editLocation(id) {
  const location = state.locations.find((item) => item.id === id);
  if (!location) return;
  const form = document.querySelector('[data-form="location"]');
  if (!form) return;
  for (const key of ["id", "sector_id", "name", "code"]) form.elements[key].value = location[key] ?? "";
  form.elements.active.checked = location.active;
  form.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function handleClick(event) {
  const button = event.target.closest("[data-action], [data-page]");
  if (!button) return;
  if (button.dataset.page) {
    const page = button.dataset.page;
    if (page === "admin" && isAdminLike() && !state.aal2) { state.page = "mfa"; renderPage(); return; }
    if (page === "admin") await run(async () => { state.page = page; await loadAdminData(); renderPage(); });
    else { state.page = page; if (page === "mfa" && isAdminLike() && !state.aal2) { /* MFA page is intentionally available to admins at aal1. */ } renderPage(); }
    document.querySelector("#sidebar")?.classList.remove("open");
    return;
  }
  const id = button.dataset.id;
  if (button.dataset.action === "logout") await run(async () => { state.aiMessages = []; await state.client.auth.signOut(); state.session = null; renderPage(); });
  if (button.dataset.action === "forgot") {
    const email = window.prompt("Correo de la cuenta");
    if (email) await run(async () => { const { error } = await state.client.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${location.origin}${location.pathname}` }); if (error) throw error; notify("Si la cuenta existe, recibirás un enlace para recuperar el acceso."); });
  }
  if (button.dataset.action === "menu") document.querySelector("#sidebar")?.classList.toggle("open");
  if (button.dataset.action === "new-order") openOrder();
  if (button.dataset.action === "close-modal") { state.modal = null; renderPage(); }
  if (button.dataset.action === "add-order-line") document.querySelector("#order-lines")?.insertAdjacentHTML("beforeend", orderLine(document.querySelector('[data-form="order"] [name="product_id"]')?.innerHTML || ""));
  if (button.dataset.action === "remove-order-line") { if (document.querySelectorAll("[data-order-line]").length > 1) button.closest("[data-order-line]").remove(); }
  if (button.dataset.action === "deliver") openDelivery(id);
  if (button.dataset.action === "prepare") await run(async () => { await rpc("start_order_preparation", { p_order_id: id }); await refreshData(); renderPage(); notify("Preparacion iniciada y auditada."); });
  if (button.dataset.action === "cancel") {
    const reason = window.prompt("Motivo para cancelar el remanente del pedido:");
    if (reason?.trim()) await run(async () => { await rpc("cancel_order", { p_order_id: id, p_reason: reason.trim() }); await refreshData(); renderPage(); notify("Remanente cancelado; las entregas previas permanecen intactas."); });
  }
  if (button.dataset.action === "adjust") openAdjustment(button.dataset.product, button.dataset.location);
  if (button.dataset.action === "audit") await run(async () => { await loadAudit(); renderPage(); });
  if (button.dataset.action === "enroll-mfa") await run(startMfaEnrollment);
  if (button.dataset.action === "edit-product") editProduct(id);
  if (button.dataset.action === "share-product") { const form = document.querySelector('[data-form="share-product"]'); if (form) { form.elements.product_id.value = id; form.scrollIntoView({ behavior: "smooth", block: "center" }); } }
  if (button.dataset.action === "edit-location") editLocation(id);
  if (button.dataset.action === "set-product-active") await run(async () => { await rpc("admin_set_sector_product_active", { p_product_id: id, p_active: button.dataset.active === "true" }); await refreshData(); await loadAdminData(); notify("Disponibilidad del producto por sector actualizada."); });
  if (button.dataset.action === "toggle-profile") await run(async () => { await rpc("admin_set_profile_active", { p_user_id: id, p_active: button.dataset.active === "true" }); await loadAdminData(); notify("Estado del perfil actualizado."); });
  if (button.dataset.action === "compensate") {
    let pending = state.compensationRetries.get(id);
    if (!pending) {
      const reason = window.prompt("Motivo para compensar este movimiento:");
      if (!reason?.trim()) return;
      pending = { requestKey: uuid(), reason: reason.trim() };
      state.compensationRetries.set(id, pending);
    }
    await run(async () => {
      await rpc("compensate_inventory", { p_movement_id: id, p_request_key: pending.requestKey, p_reason: pending.reason });
      state.compensationRetries.delete(id);
      await refreshData(); await showMovements(); notify("Compensacion auditada registrada.");
    });
  }
  if (button.dataset.action === "movements") await run(showMovements);
}

async function boot() {
  const config = window.MALLEO_CONFIG;
  if (!config?.supabaseUrl || !config?.supabaseAnonKey || /TU-PROYECTO|TU_CLAVE/.test(`${config?.supabaseUrl} ${config?.supabaseAnonKey}`)) return renderSetup();
  let createClient;
  try { ({ createClient } = await import("https://esm.sh/@supabase/supabase-js@2.120.1")); }
  catch { app.innerHTML = `<main class="auth-screen"><section class="auth-card"><h1>Sin conexión al cliente Supabase</h1><p>La interfaz está en caché, pero necesita cargar el SDK autenticado para consultar datos. Conectate a internet y recargá.</p></section></main>`; return; }
  state.client = createClient(config.supabaseUrl, config.supabaseAnonKey, { auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true } });
  document.addEventListener("submit", handleSubmit);
  document.addEventListener("click", (event) => { handleClick(event).catch((error) => notify(humanError(error), true)); });
  document.addEventListener("input", (event) => {
    if (event.target.matches('[data-search="orders"]')) {
      const needle = event.target.value.toLowerCase();
      document.querySelectorAll(".order-card").forEach((card) => { card.hidden = !card.textContent.toLowerCase().includes(needle); });
    }
  });
  document.addEventListener("change", (event) => {
    if (event.target.matches('[data-filter="orders"]')) document.querySelectorAll(".order-card").forEach((card) => { card.hidden = Boolean(event.target.value) && !card.querySelector(`.status-chip.${CSS.escape(event.target.value)}`); });
  });
  state.client.auth.onAuthStateChange((event, session) => {
    state.session = session;
    if (event === "SIGNED_OUT") { state.aiMessages = []; state.compensationRetries.clear(); state.orders = []; state.profile = null; state.permissions.clear(); renderPage(); }
    else if (event === "PASSWORD_RECOVERY") { state.passwordRecovery = true; renderPage(); }
    else if (session && ["SIGNED_IN", "TOKEN_REFRESHED", "MFA_CHALLENGE_VERIFIED", "USER_UPDATED"].includes(event)) queueMicrotask(() => hydrate().catch((error) => { console.error(error); notify(humanError(error), true); }));
  });
  try { await hydrate(); } catch (error) { console.error(error); renderLogin(humanError(error)); }
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("./sw.js").catch((error) => console.warn("PWA offline cache unavailable", error));
}

function begin() { boot().catch((error) => { console.error(error); app.innerHTML = `<main class="auth-screen"><section class="auth-card"><h1>No se pudo iniciar</h1><p>${escapeHtml(humanError(error))}</p><button class="secondary-button" onclick="location.reload()">Reintentar</button></section></main>`; }); }
begin();
