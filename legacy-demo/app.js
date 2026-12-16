const STORAGE_KEY = "malleo-food-demo-v1";

const initialState = {
  orders: [
    { id: "MF-2408", guest: "Sofía Martínez", room: "Cabaña 04", product: "Desayuno patagónico", qty: 2, total: 18500, status: "Preparando", time: "09:15", date: "2025-12-16" },
    { id: "MF-2407", guest: "Tomás Herrera", room: "Habitación 12", product: "Trucha a la manteca", qty: 1, total: 24000, status: "Pendiente", time: "09:08", date: "2025-12-16" },
    { id: "MF-2406", guest: "Lucía Fernández", room: "Cabaña 02", product: "Tabla de quesos", qty: 1, total: 16800, status: "Listo", time: "08:52", date: "2025-12-16" },
    { id: "MF-2405", guest: "Mateo González", room: "Habitación 08", product: "Café de especialidad", qty: 2, total: 7200, status: "Entregado", time: "08:30", date: "2025-12-16" },
    { id: "MF-2404", guest: "Valentina Díaz", room: "Cabaña 06", product: "Sopa de calabaza", qty: 1, total: 9500, status: "Entregado", time: "08:12", date: "2025-12-16" },
    { id: "MF-2403", guest: "Joaquín Ríos", room: "Habitación 03", product: "Desayuno patagónico", qty: 1, total: 9250, status: "Preparando", time: "07:55", date: "2025-12-16" },
  ],
  inventory: [
    { name: "Trucha fresca", category: "Pescados", unit: "kg", stock: 3, min: 5, emoji: "🐟", cost: 8200 },
    { name: "Frambuesas", category: "Frutas", unit: "kg", stock: 1.5, min: 3, emoji: "🍓", cost: 3900 },
    { name: "Queso de campo", category: "Lácteos", unit: "kg", stock: 2, min: 4, emoji: "🧀", cost: 6100 },
    { name: "Harina orgánica", category: "Almacén", unit: "kg", stock: 12, min: 5, emoji: "🌾", cost: 1200 },
    { name: "Huevos de campo", category: "Lácteos", unit: "un.", stock: 36, min: 24, emoji: "🥚", cost: 390 },
    { name: "Calabaza", category: "Verduras", unit: "kg", stock: 8, min: 4, emoji: "🎃", cost: 1100 },
    { name: "Café en grano", category: "Almacén", unit: "kg", stock: 4, min: 2, emoji: "☕", cost: 12500 },
    { name: "Leche entera", category: "Lácteos", unit: "L", stock: 9, min: 6, emoji: "🥛", cost: 1400 },
  ],
  catalog: [
    { name: "Desayuno patagónico", category: "Desayunos", description: "Pan casero, dulces regionales y fruta de estación.", price: 9250, emoji: "🥐", tone: "gold-bg" },
    { name: "Trucha a la manteca", category: "Platos principales", description: "Trucha del día, papines y hierbas del bosque.", price: 24000, emoji: "🐟", tone: "blue-bg" },
    { name: "Tabla de quesos", category: "Para compartir", description: "Selección de quesos artesanales de la región.", price: 16800, emoji: "🧀", tone: "" },
    { name: "Sopa de calabaza", category: "Entradas", description: "Calabaza asada, semillas y crema fresca.", price: 9500, emoji: "🥣", tone: "pink-bg" },
    { name: "Café de especialidad", category: "Bebidas", description: "Café de origen, tostado artesanal en la Patagonia.", price: 3600, emoji: "☕", tone: "sage-bg" },
    { name: "Tarta de frutos rojos", category: "Postres", description: "Frutos del valle y masa sablée de manteca.", price: 8200, emoji: "🥧", tone: "green-bg" },
  ],
};

const pageNames = { dashboard: "Panel principal", orders: "Pedidos", inventory: "Inventario", catalog: "Catálogo", reports: "Reportes" };
let state = loadState();
let activePage = "dashboard";

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed.orders) && Array.isArray(parsed.inventory)) return { ...initialState, ...parsed };
    }
  } catch (error) {
    console.warn("No se pudieron recuperar los datos de demostración:", error);
  }
  return structuredClone(initialState);
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn("No se pudieron guardar los datos de demostración:", error);
    toast("No se pudieron guardar los cambios en este navegador.");
  }
}

const money = (value) => new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(value);
const icon = (name) => {
  const paths = {
    cart: '<path d="M3 4h2l2.2 11.2a2 2 0 0 0 2 1.6h8.2a2 2 0 0 0 1.9-1.4L21 8H6"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>',
    box: '<path d="m4 8 8-4 8 4-8 4-8-4Z"/><path d="m4 12 8 4 8-4M4 16l8 4 8-4"/>',
    plate: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M3 4v6M5 4v6M4 10v10M20 4v16"/>',
    alert: '<path d="m12 3 9 16H3l9-16Z"/><path d="M12 9v4m0 3h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ""}</svg>`;
};

function setPage(page) {
  if (!pageNames[page]) return;
  activePage = page;
  document.querySelectorAll("[data-page-link]").forEach((el) => el.classList.toggle("active", el.dataset.pageLink === page));
  document.getElementById("breadcrumb-current").textContent = pageNames[page];
  document.getElementById("sidebar").classList.remove("open");
  renderPage();
}

function heading(kicker, title, description, action = "") {
  return `<div class="page-heading"><div><div class="eyebrow">${kicker}</div><h1>${title}</h1><p>${description}</p></div>${action}</div>`;
}

function metric(label, value, foot, iconName, color = "") {
  return `<article class="metric-card"><div class="metric-top"><span class="metric-label">${label}</span><span class="metric-icon ${color}">${icon(iconName)}</span></div><div class="metric-value">${value}</div><div class="metric-foot">${foot}</div></article>`;
}

function chartSvg() {
  return `<div class="chart-wrap"><div class="chart-gridlines"><span><b>80</b></span><span><b>60</b></span><span><b>40</b></span><span><b>20</b></span><span></span></div>
    <svg class="chart-svg" viewBox="0 0 600 170" preserveAspectRatio="none" role="img" aria-label="Pedidos y ventas durante la semana">
      <defs><linearGradient id="salesFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#6e9575" stop-opacity=".18"/><stop offset="1" stop-color="#6e9575" stop-opacity="0"/></linearGradient></defs>
      <path d="M0 129 C35 119 48 109 80 114 S132 95 160 103 S215 75 240 86 S292 70 320 78 S370 51 400 62 S450 44 480 57 S540 32 600 38 V170 H0Z" fill="url(#salesFill)"/>
      <path d="M0 129 C35 119 48 109 80 114 S132 95 160 103 S215 75 240 86 S292 70 320 78 S370 51 400 62 S450 44 480 57 S540 32 600 38" fill="none" stroke="#547b5c" stroke-width="3" vector-effect="non-scaling-stroke"/>
      <path d="M0 148 C35 139 48 132 80 138 S132 120 160 128 S215 108 240 115 S292 104 320 110 S370 91 400 101 S450 84 480 93 S540 75 600 81" fill="none" stroke="#c8d9c9" stroke-width="2" vector-effect="non-scaling-stroke"/>
      <circle cx="480" cy="57" r="4" fill="#547b5c" stroke="white" stroke-width="2" vector-effect="non-scaling-stroke"/>
    </svg><div class="chart-labels"><span>Lun</span><span>Mar</span><span>Mié</span><span>Jue</span><span>Vie</span><span>Sáb</span><span>Dom</span></div></div>`;
}

function statusClass(status) {
  return { Pendiente: "pending", Preparando: "preparing", Listo: "ready", Entregado: "delivered" }[status] || "pending";
}

function renderDashboard() {
  const pending = state.orders.filter((order) => order.status === "Pendiente" || order.status === "Preparando").length;
  const revenueToday = state.orders.reduce((sum, order) => sum + order.total, 0);
  const low = state.inventory.filter((item) => item.stock <= item.min);
  const action = `<button class="primary-button" data-action="new-order">${icon("plus")} Nuevo pedido</button>`;
  return `${heading("OPERACIÓN DEL DÍA", "Buen día, equipo 👋", "Un resumen de lo que sucede hoy en la cocina.", action)}
    <section class="metrics-grid">
      ${metric("Pedidos activos", pending, '<span class="positive">+2</span> respecto a ayer', "cart")}
      ${metric("Ventas de hoy", money(revenueToday), '<span class="positive">+12,8%</span> vs. semana pasada', "plate", "orange")}
      ${metric("Productos en menú", state.catalog.length, "En todas las categorías", "box")}
      ${metric("Stock por reponer", low.length, '<span class="negative">Atención</span> · nivel mínimo', "alert", "red")}
    </section>
    <section class="dashboard-grid">
      <article class="panel"><div class="panel-heading"><div><h2>Actividad de la semana</h2><p>Pedidos y ventas registrados</p></div><div class="chart-legend"><span class="legend-item"><i class="legend-dot"></i>Ventas</span><span class="legend-item"><i class="legend-dot pale"></i>Pedidos</span><select class="select-small" aria-label="Período"><option>Esta semana</option><option>Este mes</option></select></div></div>${chartSvg()}</article>
      <article class="panel"><div class="panel-heading"><div><h2>Pedidos recientes</h2><p>Últimos movimientos de cocina</p></div><button class="text-button" data-page-link="orders">Ver todos</button></div><div class="orders-mini">${state.orders.slice(0, 4).map((o) => `<div class="mini-order"><div class="food-thumb">${state.catalog.find((p) => p.name === o.product)?.emoji || "🍽️"}</div><div><strong>${o.product}</strong><span>${o.guest} · ${o.time}</span></div><div class="mini-total">${money(o.total)}</div></div>`).join("")}</div></article>
    </section>
    <section class="panel low-stock-panel"><div class="panel-heading"><div><h2>Atención de inventario</h2><p>Productos que necesitan reposición</p></div><button class="text-button" data-page-link="inventory">Ir al inventario →</button></div><div class="low-stock-list">${low.length ? low.slice(0, 3).map((item) => `<div class="stock-alert"><div class="food-thumb">${item.emoji}</div><div><strong>${item.name}</strong><span>Stock mínimo: ${item.min} ${item.unit}</span></div><span class="stock-level">${item.stock} ${item.unit}</span></div>`).join("") : '<div class="empty-state">Todo el inventario está por encima del mínimo.</div>'}</div></section>`;
}

function renderOrders() {
  const rows = state.orders.map((o, index) => `<tr data-order-row data-status="${o.status}" data-search="${`${o.id} ${o.guest} ${o.product} ${o.room}`.toLowerCase()}"><td><strong>${o.id}</strong></td><td><div class="customer-cell"><div class="customer-avatar">${o.guest.split(" ").map((p) => p[0]).slice(0, 2).join("")}</div><div><span>${o.guest}</span><small>${o.room}</small></div></div></td><td>${o.product} <span style="color:#a1a79f">× ${o.qty}</span></td><td>${o.time}</td><td><span class="status ${statusClass(o.status)}">${o.status}</span></td><td><strong>${money(o.total)}</strong></td><td><select class="filter-select order-status-select" data-order-index="${index}" aria-label="Cambiar estado de ${o.id}"><option ${o.status === "Pendiente" ? "selected" : ""}>Pendiente</option><option ${o.status === "Preparando" ? "selected" : ""}>Preparando</option><option ${o.status === "Listo" ? "selected" : ""}>Listo</option><option ${o.status === "Entregado" ? "selected" : ""}>Entregado</option></select></td></tr>`).join("");
  return `${heading("OPERACIÓN", "Gestión de pedidos", "Seguí cada pedido desde que ingresa hasta que llega a la mesa.", `<button class="primary-button" data-action="new-order">${icon("plus")} Nuevo pedido</button>`)}
    <div class="toolbar"><div class="toolbar-left"><div class="search-box">${iconSearch()}<input class="search-input" id="order-search" placeholder="Buscar pedido, huésped..." aria-label="Buscar pedidos"></div><select class="filter-select" id="order-filter" aria-label="Filtrar por estado"><option value="">Todos los estados</option><option>Pendiente</option><option>Preparando</option><option>Listo</option><option>Entregado</option></select></div><span style="color:#929b93;font-size:10px">${state.orders.length} pedidos</span></div>
    <div class="table-panel"><div class="table-scroll"><table><thead><tr><th>Pedido</th><th>Huésped / ubicación</th><th>Detalle</th><th>Hora</th><th>Estado</th><th>Total</th><th>Actualizar</th></tr></thead><tbody id="orders-body">${rows || '<tr><td colspan="7"><div class="empty-state">Todavía no hay pedidos.</div></td></tr>'}</tbody></table></div><div class="table-footer"><span>Mostrando ${state.orders.length} pedidos recientes</span><span>Los cambios se guardan automáticamente</span></div></div>`;
}

function iconSearch() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/></svg>';
}

function renderInventory() {
  const low = state.inventory.filter((item) => item.stock <= item.min).length;
  const totalItems = state.inventory.length;
  const stockValue = state.inventory.reduce((sum, item) => sum + item.stock * item.cost, 0);
  const rows = state.inventory.map((item, index) => {
    const percent = Math.min(100, Math.round(item.stock / (item.min * 2) * 100));
    const needs = item.stock <= item.min;
    return `<tr data-inventory-row data-category="${item.category}"><td><div class="customer-cell"><div class="food-thumb">${item.emoji}</div><div><strong>${item.name}</strong><small style="display:block;margin-top:3px;color:#a0a79f;font-size:9px">${item.category}</small></div></div></td><td>${item.category}</td><td><div class="quantity-control"><button data-stock-change="-1" data-index="${index}" aria-label="Restar ${item.name}">−</button><strong>${item.stock} ${item.unit}</strong><button data-stock-change="1" data-index="${index}" aria-label="Sumar ${item.name}">+</button></div></td><td>${item.min} ${item.unit}</td><td><div class="stock-bar"><span class="${needs ? "low" : ""}" style="width:${percent}%"></span></div></td><td><span class="status ${needs ? "pending" : "ready"}">${needs ? "Reponer" : "Disponible"}</span></td></tr>`;
  }).join("");
  return `${heading("ABASTECIMIENTO", "Inventario", "Controlá las existencias y anticipá lo que necesita la cocina.")}
    <div class="inventory-summary"><div class="summary-chip"><div class="summary-chip-icon">📦</div><div><strong>${totalItems}</strong><span>Productos controlados</span></div></div><div class="summary-chip"><div class="summary-chip-icon" style="background:#fbf0e5;color:#b47c43">⚠️</div><div><strong>${low}</strong><span>Necesitan reposición</span></div></div><div class="summary-chip"><div class="summary-chip-icon">💰</div><div><strong>${money(stockValue)}</strong><span>Valor estimado del stock</span></div></div></div>
    <div class="toolbar"><div class="toolbar-left"><div class="search-box">${iconSearch()}<input class="search-input" id="inventory-search" placeholder="Buscar producto..." aria-label="Buscar productos"></div><select class="filter-select" id="inventory-filter" aria-label="Filtrar categoría"><option value="">Todas las categorías</option>${[...new Set(state.inventory.map((i) => i.category))].map((c) => `<option>${c}</option>`).join("")}</select></div><button class="secondary-button" data-action="restock-low">Reponer alertas</button></div>
    <div class="table-panel"><div class="table-scroll"><table><thead><tr><th>Producto</th><th>Categoría</th><th>Existencia</th><th>Mínimo</th><th>Nivel</th><th>Estado</th></tr></thead><tbody>${rows}</tbody></table></div><div class="table-footer"><span>${totalItems} productos registrados</span><span>Usá + / − para ajustar existencias</span></div></div>`;
}

function renderCatalog() {
  return `${heading("PROPUESTA GASTRONÓMICA", "Catálogo de alimentos", "Una selección de sabores locales para disfrutar en Malleo Lodge.", `<button class="secondary-button" data-action="catalog-info">✦ &nbsp; Menú de temporada</button>`)}
    <div class="toolbar"><div class="toolbar-left"><div class="search-box">${iconSearch()}<input class="search-input" id="catalog-search" placeholder="Buscar en el menú..." aria-label="Buscar en el catálogo"></div><select class="filter-select" id="catalog-filter" aria-label="Filtrar categoría"><option value="">Todas las categorías</option>${[...new Set(state.catalog.map((i) => i.category))].map((c) => `<option>${c}</option>`).join("")}</select></div><span style="color:#929b93;font-size:10px">${state.catalog.length} propuestas</span></div>
    <div class="catalog-grid" id="catalog-grid">${state.catalog.map((p) => `<article class="catalog-card" data-catalog-card data-category="${p.category}" data-search="${p.name.toLowerCase()}"><div class="catalog-art ${p.tone}"><span class="catalog-tag">${p.category}</span><span aria-hidden="true">${p.emoji}</span></div><div class="catalog-details"><h3>${p.name}</h3><p>${p.description}</p><div class="catalog-meta"><strong>${money(p.price)}</strong><span class="available">● Disponible</span></div></div></article>`).join("")}</div>`;
}

function renderReports() {
  const total = state.orders.reduce((sum, o) => sum + o.total, 0);
  const delivered = state.orders.filter((o) => o.status === "Entregado").length;
  const average = state.orders.length ? Math.round(total / state.orders.length) : 0;
  return `${heading("RENDIMIENTO", "Reportes y estadísticas", "Una mirada simple al movimiento gastronómico del lodge.", '<select class="filter-select" aria-label="Período del reporte"><option>Esta semana</option><option>Este mes</option></select>')}
    <section class="report-top-grid"><div class="report-highlight"><span>Ventas registradas hoy</span><strong>${money(total)}</strong><small>↗ 12,8% respecto a la semana anterior</small></div><div class="report-stat"><span>Pedidos completados</span><strong>${delivered} <small style="display:inline">/ ${state.orders.length}</small></strong><small>Pedidos entregados</small></div><div class="report-stat"><span>Ticket promedio</span><strong>${money(average)}</strong><small>Por pedido realizado</small></div></section>
    <section class="report-grid"><article class="panel"><div class="panel-heading"><div><h2>Ventas por día</h2><p>Comparativa de los últimos 7 días</p></div><div class="chart-legend"><span class="legend-item"><i class="legend-dot"></i>Esta semana</span><span class="legend-item"><i class="legend-dot pale"></i>Anterior</span></div></div><div class="bar-chart">${["Lun","Mar","Mié","Jue","Vie","Sáb","Dom"].map((day, i) => `<div class="bar-group"><div class="bar-pair"><i class="bar" style="height:${30 + (i * 13 + 19) % 70}%"></i><i class="bar dark" style="height:${26 + (i * 17 + 27) % 70}%"></i></div>${day}</div>`).join("")}</div></article><article class="panel"><div class="panel-heading"><div><h2>Más elegidos</h2><p>Productos destacados del menú</p></div></div>${[...state.catalog].sort((a,b) => state.orders.filter(o => o.product === b.name).length - state.orders.filter(o => o.product === a.name).length).slice(0,4).map((p, i) => `<div class="category-row"><div class="category-icon">${p.emoji}</div><div class="category-name"><strong>${p.name}</strong><span>${i === 0 ? 8 : 6 - i} pedidos este período</span><div class="progress-track"><span style="width:${88 - i * 16}%"></span></div></div><span class="category-value">${money(p.price)}</span></div>`).join("")}</article></section>`;
}

function renderPage() {
  const templates = { dashboard: renderDashboard, orders: renderOrders, inventory: renderInventory, catalog: renderCatalog, reports: renderReports };
  document.getElementById("page-content").innerHTML = templates[activePage]();
  document.getElementById("pending-count").textContent = state.orders.filter((o) => o.status === "Pendiente" || o.status === "Preparando").length;
}

function toast(message) {
  const region = document.getElementById("toast-region");
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  region.append(item);
  window.setTimeout(() => item.remove(), 3000);
}

function openOrderModal() {
  const options = state.catalog.map((p) => `<option value="${p.name}">${p.name} · ${money(p.price)}</option>`).join("");
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `<form class="modal" id="order-form"><div class="modal-header"><div><h2>Nuevo pedido</h2><p>Ingresá los datos para enviar a cocina.</p></div><button type="button" class="close-button" data-close-modal aria-label="Cerrar">×</button></div><div class="form-grid"><div class="form-field full"><label for="guest-name">Nombre del huésped</label><input class="form-control" id="guest-name" name="guest" required placeholder="Ej. Ana Pérez"></div><div class="form-field"><label for="guest-room">Habitación / cabaña</label><input class="form-control" id="guest-room" name="room" required placeholder="Ej. Cabaña 03"></div><div class="form-field"><label for="order-qty">Cantidad</label><input class="form-control" id="order-qty" name="qty" type="number" min="1" max="20" value="1" required></div><div class="form-field full"><label for="order-product">Producto</label><select class="form-control" id="order-product" name="product">${options}</select></div></div><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancelar</button><button type="submit" class="primary-button">Crear pedido</button></div></form>`;
  document.body.append(backdrop);
  backdrop.querySelector("#guest-name").focus();
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-modal]")) backdrop.remove();
  });
  backdrop.querySelector("#order-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const product = state.catalog.find((p) => p.name === form.get("product"));
    const qty = Number(form.get("qty"));
    if (!product || !Number.isInteger(qty) || qty < 1) return;
    const now = new Date();
    state.orders.unshift({ id: `MF-${String(2409 + state.orders.length - initialState.orders.length).padStart(4, "0")}`, guest: String(form.get("guest")).trim(), room: String(form.get("room")).trim(), product: product.name, qty, total: product.price * qty, status: "Pendiente", time: now.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }), date: now.toISOString().slice(0, 10) });
    saveState();
    backdrop.remove();
    renderPage();
    toast("Pedido creado y enviado a cocina.");
  });
}

function applyOrderFilters() {
  const search = (document.getElementById("order-search")?.value || "").trim().toLowerCase();
  const status = document.getElementById("order-filter")?.value || "";
  document.querySelectorAll("[data-order-row]").forEach((row) => {
    row.hidden = !(row.dataset.search.includes(search) && (!status || row.dataset.status === status));
  });
}

function bindEvents() {
  document.addEventListener("click", (event) => {
    const pageLink = event.target.closest("[data-page-link]");
    if (pageLink) {
      event.preventDefault();
      setPage(pageLink.dataset.pageLink);
      return;
    }
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "new-order") openOrderModal();
    if (action === "catalog-info") toast("Menú de temporada · Sabores de la Patagonia.");
    if (action === "restock-low") {
      const count = state.inventory.filter((item) => item.stock <= item.min).length;
      state.inventory = state.inventory.map((item) => item.stock <= item.min ? { ...item, stock: item.min * 2 } : item);
      saveState();
      renderPage();
      toast(count ? `${count} productos repuestos al nivel recomendado.` : "No hay alertas de stock para reponer.");
    }
    const stockControl = event.target.closest("[data-stock-change]");
    if (stockControl) {
      const item = state.inventory[Number(stockControl.dataset.index)];
      const increment = Number(stockControl.dataset.stockChange);
      item.stock = Math.max(0, Math.round((item.stock + increment) * 10) / 10);
      saveState();
      renderPage();
      toast(`${item.name}: stock actualizado.`);
    }
  });
  document.addEventListener("change", (event) => {
    if (event.target.matches(".order-status-select")) {
      const order = state.orders[Number(event.target.dataset.orderIndex)];
      order.status = event.target.value;
      saveState();
      renderPage();
      toast(`${order.id}: estado actualizado a "${order.status}".`);
    }
    if (event.target.id === "order-filter") applyOrderFilters();
    if (event.target.id === "inventory-filter") filterInventory();
    if (event.target.id === "catalog-filter") filterCatalog();
  });
  document.addEventListener("input", (event) => {
    if (event.target.id === "order-search") applyOrderFilters();
    if (event.target.id === "inventory-search") filterInventory();
    if (event.target.id === "catalog-search") filterCatalog();
  });
  document.getElementById("mobile-menu").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("open"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") document.querySelector(".modal-backdrop")?.remove();
  });
}

function filterInventory() {
  const search = (document.getElementById("inventory-search")?.value || "").toLowerCase();
  const category = document.getElementById("inventory-filter")?.value || "";
  document.querySelectorAll("[data-inventory-row]").forEach((row) => {
    const text = row.textContent.toLowerCase();
    row.hidden = !(text.includes(search) && (!category || row.dataset.category === category));
  });
}

function filterCatalog() {
  const search = (document.getElementById("catalog-search")?.value || "").toLowerCase();
  const category = document.getElementById("catalog-filter")?.value || "";
  document.querySelectorAll("[data-catalog-card]").forEach((card) => {
    card.hidden = !(card.dataset.search.includes(search) && (!category || card.dataset.category === category));
  });
}

document.getElementById("today-label").textContent = new Intl.DateTimeFormat("es-AR", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date());
bindEvents();
renderPage();
