import { apiRequest, clearSession, downloadFile, esc, getSavedUser, getToken, money, rolLabel } from "./api.js";
import { renderAuthView } from "./authView.js";
import { ICONS } from "./icons.js";
import {
  renderClientes,
  renderConfiguracion,
  renderDashboard,
  renderFacturas,
  renderGestiones,
  renderNotificaciones,
  renderPagos,
  renderReportes,
} from "./views.js";

const appEl = document.querySelector("#app");
const modalRoot = document.querySelector("#modal-root");
const toastRoot = document.querySelector("#toast-root");

let currentUser = null;
let currentPage = "dashboard";
let sidebarCollapsed = localStorage.getItem("sidebar_collapsed") === "1";
let empresaInfo = {
  nombre_sistema: "CobranzaPro",
  titulo_hero: "Gestión de Cobranzas y Pagos",
  descripcion_hero: "",
  nombre_empresa: "Corporación Financiera & Comercial Jaén S.A.C.",
  version_sistema: "1.5.0",
};

function toast(message, type = "ok") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function openModal(title, html) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-box">
        <div class="modal-head">
          <h3>${esc(title)}</h3>
          <button type="button" class="btn btn-outline btn-sm" id="modal-x">✕</button>
        </div>
        <div>${html}</div>
      </div>
    </div>
  `;
  modalRoot.querySelector("#modal-x").addEventListener("click", closeModal);
}

function closeModal() {
  modalRoot.innerHTML = "";
}

function openConfirmModal(title, message, onConfirm, confirmLabel = "Confirmar") {
  openModal(
    title,
    `
    <p style="color:var(--slate); margin-bottom:1.15rem;">${esc(message)}</p>
    <div class="flex-gap" style="justify-content:flex-end;">
      <button type="button" class="btn btn-outline" id="confirm-no">Cancelar</button>
      <button type="button" class="btn btn-danger" id="confirm-yes">${esc(confirmLabel)}</button>
    </div>
  `
  );
  document.querySelector("#confirm-no").addEventListener("click", closeModal);
  document.querySelector("#confirm-yes").addEventListener("click", async () => {
    const btn = document.querySelector("#confirm-yes");
    btn.disabled = true;
    btn.textContent = "Procesando...";
    try {
      await onConfirm();
      closeModal();
    } catch {
      btn.disabled = false;
      btn.textContent = confirmLabel;
    }
  });
}

function openPayModal(factura, onSuccess, facturaOptions = null) {
  const selectHtml = facturaOptions
    ? `<div class="form-group">
        <label>Factura a pagar</label>
        <select name="id_factura" id="pay-fac-select">
          ${facturaOptions
            .map(
              (f) => `<option value="${f.id_factura}" data-saldo="${f.saldo_pendiente}" ${f.id_factura === factura.id_factura ? "selected" : ""}>
                ${esc(f.numero_factura)} — ${esc(f.cliente_nombre)} (Saldo: ${money(f.saldo_pendiente)})
              </option>`
            )
            .join("")}
        </select>
      </div>`
    : `<input type="hidden" name="id_factura" value="${factura.id_factura}" />
       <div style="background:var(--surface-alt); padding:0.75rem; border-radius:8px; margin-bottom:0.9rem; font-size:0.88rem;">
         <strong>Factura:</strong> ${esc(factura.numero_factura)} — ${esc(factura.cliente_nombre)}<br>
         <strong>Concepto:</strong> ${esc(factura.concepto)}<br>
         <strong>Saldo pendiente actual:</strong> <span style="color:var(--primary); font-weight:700;">${money(factura.saldo_pendiente)}</span>
       </div>`;

  openModal(
    "Registrar Pago o Abono",
    `
    <form id="pay-form">
      ${selectHtml}
      <div class="form-grid">
        <div class="form-group">
          <label>Monto a pagar (S/) <span class="muted" id="pay-max-label">(Máx. ${money(factura.saldo_pendiente)})</span></label>
          <input type="number" step="0.01" min="0.10" max="${Number(factura.saldo_pendiente).toFixed(2)}" name="monto_pagado" id="pay-amount" value="${Number(factura.saldo_pendiente).toFixed(2)}" required />
          <div id="pay-amount-feedback" style="font-size:0.8rem; margin-top:0.25rem;"></div>
        </div>
        <div class="form-group">
          <label>Método de pago</label>
          <select name="metodo_pago">
            <option value="Yape/Plin">Yape / Plin</option>
            <option value="Transferencia">Transferencia Bancaria</option>
            <option value="Tarjeta">Tarjeta</option>
            <option value="Efectivo">Efectivo</option>
          </select>
        </div>
      </div>
      <div class="form-grid">
        <div class="form-group">
          <label>N° Operación / Referencia</label>
          <input type="text" name="referencia_externa" placeholder="Ej. OP-123456" />
        </div>
        <div class="form-group">
          <label>Observación</label>
          <input type="text" name="observacion" placeholder="Pago total o abono parcial" />
        </div>
      </div>
      <p class="muted" style="margin-bottom:0.85rem;">
        Al confirmar, se actualizará el saldo al instante y se enviará confirmación por correo al Cliente y Jefe de Cobranzas.
      </p>
      <div class="flex-gap" style="justify-content:flex-end;">
        <button type="button" class="btn btn-outline" id="cancel-pay">Cancelar</button>
        <button type="submit" class="btn btn-emerald">Confirmar Pago</button>
      </div>
    </form>
  `
  );

  document.querySelector("#cancel-pay").addEventListener("click", closeModal);
  const sel = document.querySelector("#pay-fac-select");
  const form = document.querySelector("#pay-form");
  const amountInput = document.querySelector("#pay-amount");
  const amountFeedback = document.querySelector("#pay-amount-feedback");
  const maxLabel = document.querySelector("#pay-max-label");
  const submitBtn = form.querySelector('button[type="submit"]');

  const getCurrentSaldo = () => {
    if (sel) {
      return Number(sel.selectedOptions[0]?.dataset.saldo || 0);
    }
    return Number(factura.saldo_pendiente || 0);
  };

  const validatePayAmount = () => {
    const saldo = Number(getCurrentSaldo().toFixed(2));
    const raw = amountInput.value.trim();
    const val = Number(raw);
    amountInput.max = saldo.toFixed(2);
    if (maxLabel) maxLabel.textContent = `(Máx. ${money(saldo)})`;

    if (!raw || Number.isNaN(val) || val <= 0) {
      amountFeedback.style.color = "var(--rose)";
      amountFeedback.textContent = "Ingrese un monto válido mayor a S/ 0.00.";
      amountInput.style.borderColor = "var(--rose)";
      submitBtn.disabled = true;
      return false;
    }
    if (val > saldo) {
      amountFeedback.style.color = "var(--rose)";
      amountFeedback.textContent = `⚠ El monto excede el saldo pendiente (${money(saldo)}).`;
      amountInput.style.borderColor = "var(--rose)";
      submitBtn.disabled = true;
      return false;
    }
    amountInput.style.borderColor = "var(--emerald)";
    submitBtn.disabled = false;
    const restante = Number((saldo - val).toFixed(2));
    if (restante === 0) {
      amountFeedback.style.color = "var(--emerald)";
      amountFeedback.textContent = "✓ Pago total de la factura.";
    } else {
      amountFeedback.style.color = "var(--primary)";
      amountFeedback.textContent = `✓ Abono parcial — Saldo restante: ${money(restante)}`;
    }
    return true;
  };

  if (sel) {
    sel.addEventListener("change", () => {
      const opt = sel.selectedOptions[0];
      amountInput.value = Number(opt.dataset.saldo).toFixed(2);
      validatePayAmount();
    });
  }
  amountInput.addEventListener("input", validatePayAmount);
  validatePayAmount();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!validatePayAmount()) return;
    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = "Procesando...";
    try {
      const res = await apiRequest("/pagos", {
        method: "POST",
        body: {
          id_factura: Number(form.id_factura.value),
          monto_pagado: Number(form.monto_pagado.value),
          metodo_pago: form.metodo_pago.value,
          referencia_externa: form.referencia_externa.value.trim(),
          observacion: form.observacion.value.trim(),
        },
      });
      closeModal();
      toast(`${res.mensaje} (${res.pago.codigo_operacion})`, "ok");
      openModal(
        "Pago Confirmado Exitosamente",
        `
        <div style="line-height:1.7;">
          <p><span class="badge badge-green">CONFIRMADO</span> Operación <strong>${esc(res.pago.codigo_operacion)}</strong></p>
          <p><strong>Factura:</strong> ${esc(res.pago.numero_factura)} | <strong>Monto pagado:</strong> ${money(res.pago.monto_pagado)}</p>
          <p><strong>Nuevo saldo pendiente:</strong> ${money(res.pago.nuevo_saldo)} (${esc(res.pago.estado_factura)})</p>
          <p><strong>Confirmaciones emitidas (R-06):</strong> ${res.notificaciones.map((n) => esc(n.destinatario_email)).join(" y ")}</p>
        </div>
        <div class="flex-gap" style="justify-content:flex-end; margin-top:1.1rem;">
          <button type="button" class="btn btn-outline" id="close-ok">Cerrar</button>
          <button type="button" class="btn btn-primary" id="dl-rec-ok">Descargar Constancia PDF</button>
        </div>
      `
      );
      document.querySelector("#close-ok").addEventListener("click", () => {
        closeModal();
        if (onSuccess) onSuccess();
        else renderPage();
      });
      document.querySelector("#dl-rec-ok").addEventListener("click", async () => {
        await downloadFile(`/pagos/${res.pago.id_pago}/comprobante.pdf`, `${res.pago.codigo_operacion}.pdf`);
      });
    } catch (err) {
      toast(err.message, "err");
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });
}

function openHelpModal(rol) {
  const esCliente = rol === "cliente";
  const body = esCliente
    ? `
      <div style="line-height:1.65; font-size:0.92rem;">
        <p style="margin-bottom:0.85rem;">¡Hola! Desde este portal puedes ver tus deudas pendientes y pagar sin hacer colas:</p>
        <div style="background:var(--surface-alt); padding:0.85rem; border-radius:8px; margin-bottom:0.75rem;">
          <strong>1. Revisa tus deudas:</strong> En <strong>Inicio</strong> o <strong>Mis Deudas / Facturas</strong> ves cuánto debes y cuándo vence cada factura.
        </div>
        <div style="background:var(--surface-alt); padding:0.85rem; border-radius:8px; margin-bottom:0.75rem;">
          <strong>2. Paga todo o por partes:</strong> Dale al botón verde <strong>Pagar</strong>, elige el monto (total o abono) y tu método (Yape/Plin, transferencia, tarjeta o efectivo).
        </div>
        <div style="background:var(--surface-alt); padding:0.85rem; border-radius:8px;">
          <strong>3. Descarga tu recibo:</strong> Apenas pagas, puedes bajar tu constancia en <strong>PDF</strong> y te llega el aviso en <strong>Mis Correos</strong>.
        </div>
      </div>
    `
    : `
      <div style="line-height:1.65; font-size:0.9rem;">
        <p style="margin-bottom:0.85rem;">Este sistema ordena todo el ciclo de ventas al crédito y cobranza en <strong>4 pasos simples</strong>:</p>
        <div style="background:var(--surface-alt); padding:0.75rem 0.9rem; border-radius:8px; margin-bottom:0.65rem;">
          <strong>Paso 1 — Clientes:</strong> Registras a la persona o empresa con su DNI o RUC (el sistema revisa que no esté repetido).
        </div>
        <div style="background:var(--surface-alt); padding:0.75rem 0.9rem; border-radius:8px; margin-bottom:0.65rem;">
          <strong>Paso 2 — Facturas y Deudas:</strong> Creas la deuda con fecha límite. Sola cambia de color: <em>Vigente</em>, <em>Por vencer</em>, <em>Vencida</em> o <em>Crítica</em> (+30 días).
        </div>
        <div style="background:var(--surface-alt); padding:0.75rem 0.9rem; border-radius:8px; margin-bottom:0.65rem;">
          <strong>Paso 3 — Seguimiento Cobros:</strong> Si alguien se atrasa, miras la cola urgente, lo contactas y anotas qué respondió (o le envías correo).
        </div>
        <div style="background:var(--surface-alt); padding:0.75rem 0.9rem; border-radius:8px;">
          <strong>Paso 4 — Pagos y Recibos PDF:</strong> Registras el pago completo o abono parcial, baja su deuda al instante, sale su <strong>recibo PDF</strong> y se guarda la confirmación en <strong>Bandeja de Correos</strong>.
        </div>
      </div>
    `;
  openModal(
    "¿Cómo funciona el sistema?",
    `${body}
     <div class="flex-gap" style="justify-content:flex-end; margin-top:1rem;">
       <button type="button" class="btn btn-primary" id="help-close-btn">¡Entendido!</button>
     </div>`
  );
  document.querySelector("#help-close-btn").addEventListener("click", closeModal);
}

function getMenuItems(rol) {
  if (rol === "cliente") {
    return [
      { id: "dashboard", label: "Inicio (Mi Resumen)" },
      { id: "facturas", label: "Mis Deudas / Facturas" },
      { id: "pagos", label: "Mis Pagos y Recibos" },
      { id: "notificaciones", label: "Mis Correos" },
    ];
  }
  const items = [
    { id: "dashboard", label: "Inicio (Resumen)" },
    { id: "clientes", label: "Clientes" },
    { id: "facturas", label: "Facturas y Deudas" },
    { id: "gestiones", label: "Seguimiento Cobros" },
    { id: "pagos", label: "Pagos y Recibos PDF" },
    { id: "notificaciones", label: "Bandeja de Correos" },
    { id: "reportes", label: "Reportes Excel / PDF" },
  ];
  if (rol === "admin" || rol === "jefe_cobranza") {
    items.push({ id: "configuracion", label: "Usuarios y Ajustes" });
  }
  return items;
}

function renderShell() {
  const menu = getMenuItems(currentUser.rol);
  if (!menu.some((m) => m.id === currentPage)) {
    currentPage = "dashboard";
  }

  const marca = empresaInfo.nombre_sistema || "CobranzaPro";
  const iniciales = marca.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "CP";
  document.title = `${marca} — ${empresaInfo.nombre_empresa || "Sistema"}`;

  appEl.innerHTML = `
    <div class="app-shell">
      <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
      <aside class="sidebar ${sidebarCollapsed ? "collapsed" : ""}" id="sidebar">
        <div class="sidebar-header">
          <div class="auth-brand" style="font-size:1.02rem;" title="${esc(marca)}">
            <div class="brand-badge" style="width:34px; height:34px; font-size:0.88rem; flex-shrink:0;">${esc(iniciales)}</div>
            <span class="brand-title">${esc(marca)}</span>
          </div>
          <button type="button" class="sidebar-collapse-btn" id="sidebar-collapse-btn" title="${sidebarCollapsed ? "Expandir menú" : "Contraer menú"}">
            ${sidebarCollapsed ? "»" : "«"}
          </button>
        </div>
        <nav class="sidebar-nav">
          ${menu
            .map(
              (m) => `
            <button class="nav-item ${currentPage === m.id ? "active" : ""}" data-page="${m.id}" title="${esc(m.label)}">
              ${ICONS[m.id] || ""}
              <span>${esc(m.label)}</span>
            </button>`
            )
            .join("")}
        </nav>
        <div class="sidebar-footer">
          <div class="sidebar-user-info">
            <div style="font-weight:700; color:#fff;">${esc(currentUser.nombre_completo)}</div>
            <div style="color:#94a3b8; margin-bottom:0.65rem;">${esc(rolLabel(currentUser.rol))}</div>
          </div>
          <button class="btn btn-outline btn-sm" id="logout-btn" title="Cerrar Sesión" style="width:100%; background:#1e293b; color:#fff; border-color:#334155; display:flex; align-items:center; justify-content:center; gap:0.4rem;">
            <span style="font-size:0.95rem; line-height:1;">⎋</span>
            <span class="logout-label">Cerrar Sesión</span>
          </button>
        </div>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <button class="menu-toggle" id="menu-toggle">☰</button>
            <div>
              <div style="font-weight:700; font-size:1rem;">${esc(empresaInfo.nombre_empresa)}</div>
              <div class="muted">${esc(menu.find((m) => m.id === currentPage)?.label || "")}</div>
            </div>
          </div>
          <div class="flex-gap">
            <button type="button" class="btn btn-outline btn-sm" id="help-guide-btn">? Guía Rápida</button>
            <span class="badge badge-blue">${esc(rolLabel(currentUser.rol))}</span>
            <span class="muted">v${esc(empresaInfo.version_sistema || "1.5.0")}</span>
          </div>
        </header>
        <main class="content" id="page-content"></main>
      </div>
    </div>
  `;

  const toggleMenu = (force) => {
    appEl.querySelector("#sidebar").classList.toggle("open", force);
    appEl.querySelector("#sidebar-backdrop").classList.toggle("open", force);
  };
  appEl.querySelector("#menu-toggle").addEventListener("click", () => toggleMenu());
  appEl.querySelector("#sidebar-backdrop").addEventListener("click", () => toggleMenu(false));
  appEl.querySelector("#sidebar-collapse-btn")?.addEventListener("click", () => {
    sidebarCollapsed = !sidebarCollapsed;
    localStorage.setItem("sidebar_collapsed", sidebarCollapsed ? "1" : "0");
    renderShell();
    renderPage();
  });

  appEl.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentPage = btn.dataset.page;
      renderShell();
      renderPage();
    });
  });

  appEl.querySelector("#help-guide-btn")?.addEventListener("click", () => {
    openHelpModal(currentUser.rol);
  });

  appEl.querySelector("#logout-btn").addEventListener("click", () => {
    clearSession();
    currentUser = null;
    bootstrap();
  });
}

async function renderPage() {
  const root = document.querySelector("#page-content");
  if (!root) return;
  root.innerHTML = `<div class="card">Cargando información...</div>`;

  const ctx = {
    openModal,
    closeModal,
    openConfirmModal,
    openPayModal,
    toast,
    navigate: (page) => {
      currentPage = page;
      renderShell();
      renderPage();
    },
    onEmpresaUpdated: (cfg) => {
      empresaInfo = cfg;
      renderShell();
      renderPage();
    },
    onHardReset: () => {
      clearSession();
      currentUser = null;
      bootstrap();
    },
  };

  try {
    if (currentPage === "dashboard") await renderDashboard(root, currentUser, ctx);
    else if (currentPage === "clientes") await renderClientes(root, currentUser, ctx);
    else if (currentPage === "facturas") await renderFacturas(root, currentUser, ctx);
    else if (currentPage === "pagos") await renderPagos(root, currentUser, ctx);
    else if (currentPage === "gestiones") await renderGestiones(root, currentUser, ctx);
    else if (currentPage === "notificaciones") await renderNotificaciones(root, ctx);
    else if (currentPage === "reportes") await renderReportes(root, currentUser, ctx);
    else if (currentPage === "configuracion") await renderConfiguracion(root, currentUser, ctx);
  } catch (err) {
    if (!getToken()) {
      currentUser = null;
      bootstrap();
      return;
    }
    root.innerHTML = `<div class="card"><strong style="color:var(--rose);">Error:</strong> ${esc(err.message)}</div>`;
  }
}

async function bootstrap() {
  try {
    empresaInfo = await apiRequest("/empresa-publica");
  } catch {
    // Fallback si aún carga
  }

  const saved = getSavedUser();
  if (getToken() && saved) {
    try {
      const me = await apiRequest("/auth/me");
      currentUser = { ...saved, rol: me.usuario.rol, nombre_completo: me.usuario.nombre };
      renderShell();
      renderPage();
      return;
    } catch {
      clearSession();
    }
  }

  renderAuthView(
    appEl,
    empresaInfo,
    (usuario) => {
      currentUser = usuario;
      currentPage = "dashboard";
      renderShell();
      renderPage();
    },
    toast
  );
}

bootstrap();
