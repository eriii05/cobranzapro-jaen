import { apiRequest, clasificacionBadge, downloadFile, esc, money, rolLabel } from "./api.js";
import { ICONS } from "./icons.js";

function buildDonutSvg(counts, colorsMap, centerLabel, centerSub) {
  const entries = Object.entries(counts).filter(([, v]) => v > 0);
  const total = entries.reduce((acc, [, v]) => acc + v, 0);
  const r = 52;
  const cx = 66;
  const cy = 66;
  const circum = 2 * Math.PI * r;

  if (total === 0) {
    return `<svg width="132" height="132" viewBox="0 0 132 132">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="18"></circle>
      <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-size="14" font-weight="800" fill="#0f172a">0%</text>
    </svg>`;
  }

  let offset = 0;
  const segments = entries
    .map(([label, val]) => {
      const dash = (val / total) * circum;
      const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colorsMap[label] || "#64748b"}" stroke-width="18" stroke-dasharray="${dash} ${circum - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"></circle>`;
      offset += dash;
      return seg;
    })
    .join("");

  return `
    <svg width="132" height="132" viewBox="0 0 132 132" aria-label="Distribución de cartera">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="18"></circle>
      ${segments}
      <text x="${cx}" y="${cy - 5}" text-anchor="middle" font-size="16" font-weight="800" fill="#0f172a">${esc(centerLabel)}</text>
      <text x="${cx}" y="${cy + 13}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#64748b">${esc(centerSub)}</text>
    </svg>
  `;
}

// --- 1. Dashboard ---
export async function renderDashboard(root, user, { openModal, closeModal, openPayModal, navigate, toast }) {
  const [data, empPub] = await Promise.all([
    apiRequest("/dashboard"),
    apiRequest("/empresa-publica").catch(() => ({ whatsapp_numero: "51948307099" })),
  ]);
  const waSoporte = String(empPub.whatsapp_numero || "51948307099").replace(/\D/g, "") || "51948307099";
  const waDisplay = waSoporte.startsWith("51") && waSoporte.length === 11 ? `+51 ${waSoporte.slice(2, 5)} ${waSoporte.slice(5, 8)} ${waSoporte.slice(8)}` : `+${waSoporte}`;
  const k = data.kpis;
  const esCliente = user.rol === "cliente";

  const totalItems = Object.values(data.por_clasificacion).reduce((a, b) => a + b, 0) || 1;
  const barColors = {
    Vigente: "#2563eb",
    "Por vencer": "#d97706",
    Vencida: "#e11d48",
    Crítica: "#9f1239",
    Pagada: "#059669",
  };

  root.innerHTML = `
    ${
      esCliente
        ? `<div class="card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.8rem; background:linear-gradient(135deg,#ecfdf5,#ffffff); border-color:#a7f3d0;">
            <div>
              <div class="card-title" style="color:#065f46;">¿Tienes dudas sobre tus facturas o pagos?</div>
              <div class="muted">Escríbenos directamente por WhatsApp al <strong>${esc(waDisplay)}</strong> y te atenderemos al instante.</div>
            </div>
            <a class="btn btn-emerald" href="https://wa.me/${esc(waSoporte)}?text=${encodeURIComponent(`Hola, soy ${user.nombre_completo} y tengo una consulta sobre mis facturas en el Portal de Cobranzas.`)}" target="_blank" rel="noopener">Contactar por WhatsApp</a>
          </div>`
        : ""
    }
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head">
          <div class="kpi-label">${esCliente ? "Lo que Debo" : "Falta Cobrar"}</div>
          <div class="kpi-icon blue">${ICONS.wallet}</div>
        </div>
        <div class="kpi-value" style="color:var(--primary);">${money(k.total_pendiente)}</div>
        <div class="kpi-sub">${k.facturas_activas} facturas por pagar</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <div class="kpi-label">${esCliente ? "Lo que Ya Pagué" : "Total Cobrado"}</div>
          <div class="kpi-icon green">${ICONS.trending}</div>
        </div>
        <div class="kpi-value" style="color:var(--emerald);">${money(k.total_recaudado)}</div>
        <div class="kpi-sub">Cobrado: ${k.tasa_recuperacion}% de ${money(k.total_emitido)}</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <div class="kpi-label">Deudas Atrasadas</div>
          <div class="kpi-icon red">${ICONS.alert}</div>
        </div>
        <div class="kpi-value" style="color:var(--rose);">${money(k.total_vencido)}</div>
        <div class="kpi-sub">${k.facturas_criticas_o_vencidas} facturas vencidas</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <div class="kpi-label">${esCliente ? "Mis Correos" : "Clientes / Correos"}</div>
          <div class="kpi-icon amber">${ICONS.shield}</div>
        </div>
        <div class="kpi-value">${esCliente ? k.notificaciones_emitidas : `${k.total_clientes} / ${k.notificaciones_emitidas}`}</div>
        <div class="kpi-sub">${esCliente ? "Avisos recibidos" : "Clientes activos / Avisos enviados"}</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div class="card-title">Estado de las Facturas</div>
          <span class="badge badge-blue">En tiempo real</span>
        </div>
        <div class="donut-wrap">
          ${buildDonutSvg(data.por_clasificacion, barColors, `${k.tasa_recuperacion}%`, "Recuperado")}
          <div class="donut-legend">
            ${Object.entries(data.por_clasificacion)
              .map(([label, count]) => {
                const pct = Math.round((count / totalItems) * 100);
                return `
                  <div class="bar-row">
                    <div class="bar-meta">
                      <span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${barColors[label]};margin-right:6px;"></span>${esc(label)} (${count})</span>
                      <span>${money(data.montos_clasificacion[label])} (${pct}%)</span>
                    </div>
                    <div class="bar-track">
                      <div class="bar-fill" style="width:${pct}%; background:${barColors[label] || "#64748b"};"></div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">Pagos según Método</div>
          <button class="btn btn-outline btn-sm" id="go-pagos">Ver pagos</button>
        </div>
        ${
          Object.keys(data.por_metodo).length === 0
            ? `<div class="empty-state">Aún no se registran pagos.</div>`
            : Object.entries(data.por_metodo)
                .map(([m, amt]) => {
                  const pct = k.total_recaudado > 0 ? Math.round((amt / k.total_recaudado) * 100) : 0;
                  return `
                    <div class="bar-row">
                      <div class="bar-meta">
                        <span>${esc(m)}</span>
                        <span>${money(amt)} (${pct}%)</span>
                      </div>
                      <div class="bar-track">
                        <div class="bar-fill" style="width:${pct}%; background:var(--emerald);"></div>
                      </div>
                    </div>
                  `;
                })
                .join("")
        }
        ${
          data.ultimos_pagos.length > 0
            ? `<div style="margin-top:1rem; padding-top:0.85rem; border-top:1px solid var(--border);">
                <div class="muted" style="margin-bottom:0.45rem;"><strong>Últimos pagos validados:</strong></div>
                ${data.ultimos_pagos
                  .slice(0, 3)
                  .map(
                    (p) => `<div class="flex-gap" style="justify-content:space-between; font-size:0.83rem; margin-bottom:0.25rem;">
                      <span><strong>${esc(p.codigo_operacion)}</strong> • ${esc(p.cliente_nombre)}</span>
                      <span style="color:var(--emerald); font-weight:700;">${money(p.monto_pagado)}</span>
                    </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div class="card-title">Facturas Urgentes (Vencidas o Por Vencer)</div>
        <button class="btn btn-primary btn-sm" id="go-facturas">Ir a Facturas</button>
      </div>
      ${
        data.proximas_vencer.length === 0
          ? `<div class="empty-state">No hay facturas vencidas ni próximas a vencer.</div>`
          : `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>N° Factura</th>
                    <th>Cliente</th>
                    <th>Vencimiento</th>
                    <th>Clasificación</th>
                    <th class="text-right">Saldo</th>
                    <th class="text-right">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.proximas_vencer
                    .map(
                      (f) => `
                    <tr>
                      <td><button type="button" class="link-btn fac-detail-btn" data-id="${f.id_factura}">${esc(f.numero_factura)}</button></td>
                      <td>${esc(f.cliente_nombre)}<br><span class="muted">${esc(f.cliente_documento)}</span></td>
                      <td>${esc(f.fecha_vencimiento)}</td>
                      <td>${clasificacionBadge(f.clasificacion)}</td>
                      <td class="text-right"><strong>${money(f.saldo_pendiente)}</strong></td>
                      <td class="text-right">
                        <button class="btn btn-emerald btn-sm pay-now-btn" data-id="${f.id_factura}">Pagar / Abonar</button>
                      </td>
                    </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`
      }
    </div>
  `;

  root.querySelector("#go-pagos")?.addEventListener("click", () => navigate("pagos"));
  root.querySelector("#go-facturas")?.addEventListener("click", () => navigate("facturas"));
  root.querySelectorAll(".pay-now-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const fac = data.proximas_vencer.find((x) => x.id_factura === Number(b.dataset.id));
      if (fac) openPayModal(fac, () => renderDashboard(root, user, { openModal, closeModal, openPayModal, navigate, toast }));
    });
  });
  root.querySelectorAll(".fac-detail-btn").forEach((b) => {
    b.addEventListener("click", () => showFacturaDetalleModal(Number(b.dataset.id), { openModal, closeModal, openPayModal, toast }));
  });
}

async function showFacturaDetalleModal(idFactura, { openModal, closeModal, openPayModal, toast }) {
  try {
    const det = await apiRequest(`/facturas/${idFactura}`);
    const f = det.factura;
    openModal(
      `Detalle de Factura ${f.numero_factura}`,
      `
      <div style="background:var(--surface-alt); padding:0.9rem; border-radius:10px; margin-bottom:1rem; font-size:0.88rem; line-height:1.65;">
        <div class="flex-gap" style="justify-content:space-between;">
          <strong>${esc(f.cliente_nombre)} (${esc(f.cliente_documento)})</strong>
          ${clasificacionBadge(f.clasificacion)}
        </div>
        <div><strong>Concepto:</strong> ${esc(f.concepto)} (${esc(f.categoria)})</div>
        <div><strong>Emisión:</strong> ${esc(f.fecha_emision)} &nbsp;|&nbsp; <strong>Vencimiento:</strong> ${esc(f.fecha_vencimiento)}</div>
        <div><strong>Importe Total:</strong> ${money(f.monto_total)} &nbsp;|&nbsp; <strong>Saldo Pendiente:</strong> <span style="color:var(--primary);font-weight:700;">${money(f.saldo_pendiente)}</span></div>
        ${f.mora_estimada > 0 ? `<div style="color:var(--rose);"><strong>Mora referencial (${f.dias_atraso} días):</strong> ${money(f.mora_estimada)}</div>` : ""}
      </div>

      <div style="margin-bottom:0.9rem;">
        <strong style="font-size:0.88rem;">Historial de Pagos / Abonos (${det.pagos.length})</strong>
        ${
          det.pagos.length === 0
            ? `<p class="muted" style="margin-top:0.35rem;">Sin pagos registrados todavía.</p>`
            : `<div class="table-wrap" style="margin-top:0.4rem;">
                <table>
                  <thead><tr><th>Operación</th><th>Fecha</th><th>Método</th><th class="text-right">Monto</th><th class="text-right">PDF</th></tr></thead>
                  <tbody>
                    ${det.pagos
                      .map(
                        (p) => `<tr>
                          <td><strong>${esc(p.codigo_operacion)}</strong></td>
                          <td>${esc(p.fecha_pago)}</td>
                          <td>${esc(p.metodo_pago)}</td>
                          <td class="text-right" style="color:var(--emerald);font-weight:700;">${money(p.monto_pagado)}</td>
                          <td class="text-right"><button class="btn btn-outline btn-sm mod-dl-pdf" data-id="${p.id_pago}" data-code="${esc(p.codigo_operacion)}">PDF</button></td>
                        </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      </div>

      <div>
        <strong style="font-size:0.88rem;">Gestiones de Cobranza (${det.gestiones.length})</strong>
        ${
          det.gestiones.length === 0
            ? `<p class="muted" style="margin-top:0.35rem;">Sin gestiones registradas.</p>`
            : det.gestiones
                .map(
                  (g) => `<div style="font-size:0.82rem; padding:0.45rem 0; border-bottom:1px solid var(--border);">
                    <span class="badge badge-blue">${esc(g.canal)}</span> <strong>${esc(g.resultado)}</strong> — ${esc(g.fecha_gestion)}
                    <div class="muted">${esc(g.observaciones || "")}</div>
                  </div>`
                )
                .join("")
        }
      </div>

      <div class="flex-gap" style="justify-content:flex-end; margin-top:1.1rem;">
        <button type="button" class="btn btn-outline" id="close-det-fac">Cerrar</button>
        ${f.estado === "pendiente" || f.estado === "pagada_parcial" ? `<button type="button" class="btn btn-emerald" id="pay-from-det">Pagar / Abonar</button>` : ""}
      </div>
    `
    );
    document.querySelector("#close-det-fac").addEventListener("click", closeModal);
    document.querySelector("#pay-from-det")?.addEventListener("click", () => {
      closeModal();
      openPayModal(f);
    });
    document.querySelectorAll(".mod-dl-pdf").forEach((b) => {
      b.addEventListener("click", async () => {
        await downloadFile(`/pagos/${b.dataset.id}/comprobante.pdf`, `${b.dataset.code}.pdf`);
      });
    });
  } catch (err) {
    toast(err.message, "err");
  }
}

const ALFABETO = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

let _liveSearchTimer = null;
function bindLiveSearch(root, selector, currentQuery, onSearch) {
  const el = root.querySelector(selector);
  if (!el) return;
  el.addEventListener("input", () => {
    const val = el.value;
    const pos = el.selectionStart ?? val.length;
    clearTimeout(_liveSearchTimer);
    _liveSearchTimer = setTimeout(async () => {
      await onSearch(val);
      const nextEl = root.querySelector(selector);
      if (nextEl) {
        nextEl.focus();
        try {
          nextEl.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
    }, 320);
  });
}

function firstLetter(nombre) {
  const ch = String(nombre || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .charAt(0);
  return /^[A-Z]$/.test(ch) ? ch : "#";
}

function buildAlphaRail(items, getName, activeLetter) {
  if (!items || items.length === 0) return "";
  const counts = {};
  for (const it of items) {
    const l = firstLetter(getName(it));
    counts[l] = (counts[l] || 0) + 1;
  }
  return `<aside class="alpha-rail" aria-label="Índice alfabético">
    ${ALFABETO.map((L) => {
      const cnt = counts[L] || 0;
      const cls = ["alpha-letter", cnt > 0 ? "has-items" : "", activeLetter === L && cnt > 0 ? "active" : ""].filter(Boolean).join(" ");
      return `<button type="button" class="${cls}" data-alpha="${L}" ${cnt === 0 ? "disabled" : ""} title="${cnt > 0 ? `${cnt} registro(s) con ${L}` : `Sin registros con ${L}`}">${L}</button>`;
    }).join("")}
  </aside>`;
}

function highlightLetterRow(root, letter) {
  const target = root.querySelector(`tr[data-letter="${letter}"]`);
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("row-flash");
  void target.offsetWidth;
  target.classList.add("row-flash");
}

// --- 2. Clientes ---
export async function renderClientes(root, user, { openModal, closeModal, openPayModal, toast }) {
  let q = "";
  let riesgo = "";
  let orden = "recientes";
  let activeLetter = "";

  function hoyPrefix() {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  async function load(jumpToLetter = "") {
    const res = await apiRequest(
      `/clientes?q=${encodeURIComponent(q)}&riesgo=${encodeURIComponent(riesgo)}&orden=${encodeURIComponent(orden)}`
    );
    draw(res.items);
    if (jumpToLetter) highlightLetterRow(root, jumpToLetter);
  }

  function draw(items) {
    const todayStr = hoyPrefix();
    const letterCounts = {};
    for (const c of items) {
      const l = firstLetter(c.razon_social_o_nombre);
      letterCounts[l] = (letterCounts[l] || 0) + 1;
    }

    root.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Lista de Clientes</div>
            <div class="muted">Busca por DNI o RUC, cambia el orden o salta directo con las letras de la derecha</div>
          </div>
          <button class="btn btn-primary" id="new-cli-btn">+ Nuevo Cliente</button>
        </div>

        <div class="toolbar">
          <input type="text" id="cli-search" value="${esc(q)}" placeholder="Buscar por DNI, RUC, nombre o correo..." style="flex:1; min-width:220px;" />
          <select id="cli-riesgo">
            <option value="">Todos los riesgos</option>
            <option value="Normal" ${riesgo === "Normal" ? "selected" : ""}>Normal</option>
            <option value="Observado" ${riesgo === "Observado" ? "selected" : ""}>Observado</option>
            <option value="Critico" ${riesgo === "Critico" ? "selected" : ""}>Crítico</option>
          </select>
          <select id="cli-orden" title="Ordenar clientes">
            <option value="recientes" ${orden === "recientes" ? "selected" : ""}>Más recientes primero</option>
            <option value="deuda" ${orden === "deuda" ? "selected" : ""}>Mayor deuda primero</option>
            <option value="az" ${orden === "az" ? "selected" : ""}>Nombre (A–Z)</option>
          </select>
          <button class="btn btn-outline" id="cli-filter-btn">Buscar</button>
        </div>

        <div class="clients-board">
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Documento</th>
                  <th>Cliente / Razón Social</th>
                  <th>Contacto</th>
                  <th>Riesgo</th>
                  <th class="text-right">Facturas Pend.</th>
                  <th class="text-right">Deuda Total</th>
                  <th class="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                ${
                  items.length === 0
                    ? `<tr><td colspan="7" class="empty-state">No se encontraron clientes con ese criterio.</td></tr>`
                    : items
                        .map((c) => {
                          const letter = firstLetter(c.razon_social_o_nombre);
                          const esHoy = String(c.creado_en || "").startsWith(todayStr);
                          return `
                    <tr data-letter="${esc(letter)}">
                      <td><span class="badge badge-gray">${esc(c.tipo_documento)}</span> <strong>${esc(c.documento)}</strong></td>
                      <td>
                        <button type="button" class="link-btn view-cli-btn" data-id="${c.id_cliente}">${esc(c.razon_social_o_nombre)}</button>${
                            esHoy
                              ? ` <span class="badge badge-blue" style="font-size:0.68rem; padding:0.1rem 0.42rem;">Hoy</span>`
                              : ""
                          }
                        <br><span class="muted">${esc(c.direccion || "-")}</span>
                      </td>
                      <td>${esc(c.email)}<br><span class="muted">Tel: ${esc(c.telefono || "-")}</span></td>
                      <td><span class="badge ${c.categoria_riesgo === "Critico" ? "badge-red" : c.categoria_riesgo === "Observado" ? "badge-amber" : "badge-green"}">${esc(c.categoria_riesgo)}</span></td>
                      <td class="text-right">${c.facturas_pendientes}</td>
                      <td class="text-right"><strong>${money(c.deuda_total)}</strong></td>
                      <td class="text-right">
                        <div class="flex-gap" style="justify-content:flex-end;">
                          <button class="btn btn-outline btn-sm view-cli-btn" data-id="${c.id_cliente}">Ver Deudas</button>
                          <button class="btn btn-outline btn-sm edit-cli-btn" data-id="${c.id_cliente}">Editar</button>
                        </div>
                      </td>
                    </tr>`;
                        })
                        .join("")
                }
              </tbody>
            </table>
          </div>

          ${
            items.length > 0
              ? `<aside class="alpha-rail" aria-label="Índice alfabético de clientes">
                  ${ALFABETO.map((L) => {
                    const cnt = letterCounts[L] || 0;
                    const cls = [
                      "alpha-letter",
                      cnt > 0 ? "has-items" : "",
                      activeLetter === L && cnt > 0 ? "active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return `<button type="button" class="${cls}" data-alpha="${L}" ${cnt === 0 ? "disabled" : ""} title="${cnt > 0 ? `${cnt} cliente(s) con ${L}` : `Sin clientes con ${L}`}">${L}</button>`;
                  }).join("")}
                </aside>`
              : ""
          }
        </div>
      </div>
    `;

    root.querySelector("#cli-filter-btn").addEventListener("click", () => {
      q = root.querySelector("#cli-search").value;
      riesgo = root.querySelector("#cli-riesgo").value;
      orden = root.querySelector("#cli-orden").value;
      activeLetter = "";
      load();
    });
    root.querySelector("#cli-riesgo").addEventListener("change", (e) => {
      riesgo = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelector("#cli-orden").addEventListener("change", (e) => {
      orden = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelector("#cli-search").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        q = e.target.value;
        activeLetter = "";
        load();
      }
    });
    bindLiveSearch(root, "#cli-search", q, (val) => {
      q = val;
      activeLetter = "";
      return load();
    });

    root.querySelectorAll(".alpha-letter.has-items").forEach((btn) => {
      btn.addEventListener("click", () => {
        const L = btn.dataset.alpha;
        activeLetter = L;
        if (orden !== "az") {
          orden = "az";
          load(L);
        } else {
          root.querySelectorAll(".alpha-letter.active").forEach((el) => el.classList.remove("active"));
          btn.classList.add("active");
          highlightLetterRow(root, L);
        }
      });
    });

    root.querySelector("#new-cli-btn").addEventListener("click", () => showClienteForm(null));
    root.querySelectorAll(".edit-cli-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const cli = items.find((x) => x.id_cliente === Number(b.dataset.id));
        if (cli) showClienteForm(cli);
      });
    });
    root.querySelectorAll(".view-cli-btn").forEach((b) => {
      b.addEventListener("click", () => showCliente360(Number(b.dataset.id)));
    });
  }

  async function showCliente360(idCliente) {
    try {
      const det = await apiRequest(`/clientes/${idCliente}`);
      const c = det.cliente;
      openModal(
        `Detalle del Cliente — ${c.razon_social_o_nombre}`,
        `
        <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr); margin-bottom:1rem;">
          <div class="kpi-card" style="padding:0.75rem;">
            <div class="kpi-label">Deuda Actual</div>
            <div style="font-size:1.15rem; font-weight:800; color:var(--rose);">${money(det.resumen.deuda_total)}</div>
          </div>
          <div class="kpi-card" style="padding:0.75rem;">
            <div class="kpi-label">Total Pagado</div>
            <div style="font-size:1.15rem; font-weight:800; color:var(--emerald);">${money(det.resumen.total_pagado)}</div>
          </div>
          <div class="kpi-card" style="padding:0.75rem;">
            <div class="kpi-label">Facturas</div>
            <div style="font-size:1.15rem; font-weight:800;">${det.resumen.total_facturas}</div>
          </div>
        </div>

        <div style="background:var(--surface-alt); padding:0.75rem; border-radius:8px; font-size:0.85rem; margin-bottom:1rem;">
          <strong>${esc(c.tipo_documento)}:</strong> ${esc(c.documento)} &nbsp;|&nbsp; <strong>Tel:</strong> ${esc(c.telefono)} &nbsp;|&nbsp; <strong>Email:</strong> ${esc(c.email)}<br>
          <strong>Dirección:</strong> ${esc(c.direccion || "-")} &nbsp;|&nbsp; <strong>Riesgo:</strong> ${esc(c.categoria_riesgo)}
        </div>

        <strong style="font-size:0.88rem;">Facturas del Cliente</strong>
        <div class="table-wrap" style="margin:0.4rem 0 1rem;">
          <table>
            <thead><tr><th>Factura</th><th>Vence</th><th>Estado</th><th class="text-right">Saldo</th><th class="text-right">Acción</th></tr></thead>
            <tbody>
              ${
                det.facturas.length === 0
                  ? `<tr><td colspan="5" class="muted">Sin facturas registradas.</td></tr>`
                  : det.facturas
                      .map(
                        (f) => `<tr>
                          <td><strong>${esc(f.numero_factura)}</strong></td>
                          <td>${esc(f.fecha_vencimiento)}</td>
                          <td>${clasificacionBadge(f.clasificacion)}</td>
                          <td class="text-right"><strong>${money(f.saldo_pendiente)}</strong></td>
                          <td class="text-right">${
                            f.estado === "pendiente" || f.estado === "pagada_parcial"
                              ? `<button class="btn btn-emerald btn-sm c360-pay" data-id="${f.id_factura}">Pagar</button>`
                              : "-"
                          }</td>
                        </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>

        <div class="flex-gap" style="justify-content:flex-end;">
          <button type="button" class="btn btn-outline" id="close-c360">Cerrar</button>
        </div>
      `
      );
      document.querySelector("#close-c360").addEventListener("click", closeModal);
      document.querySelectorAll(".c360-pay").forEach((b) => {
        b.addEventListener("click", () => {
          const fac = det.facturas.find((x) => x.id_factura === Number(b.dataset.id));
          if (fac) {
            closeModal();
            openPayModal(fac, load);
          }
        });
      });
    } catch (err) {
      toast(err.message, "err");
    }
  }

  function showClienteForm(cli) {
    const isEdit = Boolean(cli);
    openModal(
      isEdit ? `Editar Cliente: ${cli.razon_social_o_nombre}` : "Registrar Nuevo Cliente",
      `
      <form id="cli-form">
        <div class="form-grid">
          <div class="form-group">
            <label>Tipo de documento</label>
            <select name="tipo_documento">
              <option value="DNI" ${cli?.tipo_documento === "DNI" ? "selected" : ""}>DNI (8 dígitos)</option>
              <option value="RUC" ${cli?.tipo_documento === "RUC" ? "selected" : ""}>RUC (11 dígitos)</option>
            </select>
          </div>
          <div class="form-group">
            <label>Número de documento <span id="doc-counter" class="muted"></span></label>
            <input type="text" name="documento" id="cli-doc-input" inputmode="numeric" maxlength="8" placeholder="Solo dígitos" value="${esc(cli?.documento || "")}" required />
            <div id="doc-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
          </div>
        </div>
        <div class="form-group">
          <label>Nombre completo / Razón social</label>
          <input type="text" name="razon_social_o_nombre" id="cli-name-input" value="${esc(cli?.razon_social_o_nombre || "")}" required />
          <div id="name-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Correo electrónico</label>
            <input type="email" name="email" id="cli-email-input" value="${esc(cli?.email || "")}" required />
            <div id="email-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
          </div>
          <div class="form-group">
            <label>Celular (opcional, máx. 9 dígitos)</label>
            <input type="tel" name="telefono" id="cli-tel-input" inputmode="numeric" maxlength="9" value="${esc(cli?.telefono || "")}" placeholder="Ej. 987654321" />
            <div id="tel-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Dirección completa (opcional)</label>
            <input type="text" name="direccion" value="${esc(cli?.direccion || "")}" placeholder="Ej. Jr. Pakamuros 450, Jaén" />
          </div>
          <div class="form-group">
            <label>Categoría de riesgo</label>
            ${
              isEdit
                ? `<select name="categoria_riesgo">
                    <option value="Normal" ${cli?.categoria_riesgo === "Normal" ? "selected" : ""}>Normal</option>
                    <option value="Observado" ${cli?.categoria_riesgo === "Observado" ? "selected" : ""}>Observado</option>
                    <option value="Critico" ${cli?.categoria_riesgo === "Critico" ? "selected" : ""}>Crítico</option>
                  </select>`
                : `<input type="text" value="Normal (Automático)" readonly style="background:var(--surface-alt); color:var(--slate); font-weight:600; cursor:not-allowed;" />
                   <input type="hidden" name="categoria_riesgo" value="Normal" />
                   <div class="muted" style="font-size:0.76rem; margin-top:0.2rem;">Se actualiza sola según sus atrasos y pagos.</div>`
            }
          </div>
        </div>
        ${
          !isEdit || !cli?.id_usuario
            ? `<div class="form-group">
                <label style="display:flex; align-items:center; gap:0.5rem;">
                  <input type="checkbox" name="crear_acceso" style="width:auto;" />
                  Crear acceso al Portal del Cliente (clave inicial: 123456)
                </label>
              </div>`
            : `<div class="form-group">
                <span class="badge badge-success">✓ Este cliente ya tiene acceso al Portal del Cliente</span>
              </div>`
        }
        <div class="flex-gap" style="justify-content:flex-end; margin-top:1rem;">
          <button type="button" class="btn btn-outline" id="cancel-modal">Cancelar</button>
          <button type="submit" class="btn btn-primary">${isEdit ? "Guardar Cambios" : "Registrar Cliente"}</button>
        </div>
      </form>
    `
    );

    document.querySelector("#cancel-modal").addEventListener("click", closeModal);
    const form = document.querySelector("#cli-form");
    const docInput = form.querySelector("#cli-doc-input");
    const docCounter = form.querySelector("#doc-counter");
    const docFeedback = form.querySelector("#doc-feedback");
    const telInput = form.querySelector("#cli-tel-input");
    const telFeedback = form.querySelector("#tel-feedback");
    const nameInput = form.querySelector("#cli-name-input");
    const nameFeedback = form.querySelector("#name-feedback");
    const emailInput = form.querySelector("#cli-email-input");
    const emailFeedback = form.querySelector("#email-feedback");
    const submitCliBtn = form.querySelector('button[type="submit"]');

    const validateClienteFields = () => {
      const tipo = form.tipo_documento.value;
      const reqLen = tipo === "RUC" ? 11 : 8;
      docInput.maxLength = reqLen;
      const cleanDoc = docInput.value.replace(/\D/g, "").slice(0, reqLen);
      if (docInput.value !== cleanDoc) docInput.value = cleanDoc;
      docCounter.textContent = `(${cleanDoc.length}/${reqLen} dígitos)`;

      let docOk = false;
      if (cleanDoc.length === 0) {
        docFeedback.style.color = "var(--muted)";
        docFeedback.textContent = `Ingrese ${reqLen} dígitos numéricos.`;
        docInput.style.borderColor = "";
      } else if (cleanDoc.length < reqLen) {
        docFeedback.style.color = "var(--rose)";
        docFeedback.textContent = `Faltan ${reqLen - cleanDoc.length} dígito(s) para completar el ${tipo}.`;
        docInput.style.borderColor = "var(--rose)";
      } else {
        docFeedback.style.color = "var(--emerald)";
        docFeedback.textContent = `✓ ${tipo} válido (${reqLen} dígitos).`;
        docInput.style.borderColor = "var(--emerald)";
        docOk = true;
      }

      const nameVal = nameInput.value.trim();
      let nameOk = false;
      if (!nameVal) {
        nameFeedback.style.color = "var(--muted)";
        nameFeedback.textContent = "Ingrese al menos 3 caracteres.";
        nameInput.style.borderColor = "";
      } else if (nameVal.length < 3) {
        nameFeedback.style.color = "var(--rose)";
        nameFeedback.textContent = "⚠ Mínimo 3 caracteres.";
        nameInput.style.borderColor = "var(--rose)";
      } else {
        nameFeedback.style.color = "var(--emerald)";
        nameFeedback.textContent = "✓ Nombre válido.";
        nameInput.style.borderColor = "var(--emerald)";
        nameOk = true;
      }

      const emailVal = emailInput.value.trim();
      let emailOk = false;
      if (!emailVal) {
        emailFeedback.style.color = "var(--muted)";
        emailFeedback.textContent = "Ingrese un correo válido.";
        emailInput.style.borderColor = "";
      } else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailVal)) {
        emailFeedback.style.color = "var(--rose)";
        emailFeedback.textContent = "⚠ Formato de correo inválido (ej. nombre@gmail.com).";
        emailInput.style.borderColor = "var(--rose)";
      } else {
        emailFeedback.style.color = "var(--emerald)";
        emailFeedback.textContent = "✓ Correo válido.";
        emailInput.style.borderColor = "var(--emerald)";
        emailOk = true;
      }

      const cleanTel = telInput.value.replace(/\D/g, "").slice(0, 9);
      if (telInput.value !== cleanTel) telInput.value = cleanTel;
      let telOk = true;
      if (cleanTel.length === 0) {
        telFeedback.textContent = "";
        telInput.style.borderColor = "";
      } else if (cleanTel.length < 6) {
        telFeedback.style.color = "var(--rose)";
        telFeedback.textContent = "Mínimo 6 dígitos (9 para celular).";
        telInput.style.borderColor = "var(--rose)";
        telOk = false;
      } else {
        telFeedback.style.color = "var(--emerald)";
        telFeedback.textContent = `✓ Teléfono válido (${cleanTel.length} dígitos).`;
        telInput.style.borderColor = "var(--emerald)";
      }

      submitCliBtn.disabled = !(docOk && nameOk && emailOk && telOk);
      return docOk && nameOk && emailOk && telOk;
    };

    form.tipo_documento.addEventListener("change", validateClienteFields);
    docInput.addEventListener("input", validateClienteFields);
    nameInput.addEventListener("input", validateClienteFields);
    emailInput.addEventListener("input", validateClienteFields);
    telInput.addEventListener("input", validateClienteFields);
    validateClienteFields();
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!validateClienteFields()) {
        toast("Verifique el número de documento o teléfono antes de continuar.", "err");
        return;
      }
      try {
        const body = {
          tipo_documento: form.tipo_documento.value,
          documento: form.documento.value.trim(),
          razon_social_o_nombre: form.razon_social_o_nombre.value.trim(),
          email: form.email.value.trim(),
          telefono: form.telefono.value.trim(),
          direccion: form.direccion.value.trim(),
          categoria_riesgo: form.categoria_riesgo.value,
          crear_acceso: form.crear_acceso ? form.crear_acceso.checked : false,
        };
        if (isEdit) {
          await apiRequest(`/clientes/${cli.id_cliente}`, { method: "PUT", body });
          toast("Cliente actualizado correctamente.", "ok");
        } else {
          await apiRequest("/clientes", { method: "POST", body });
          toast("Cliente registrado con éxito.", "ok");
        }
        closeModal();
        load();
      } catch (err) {
        toast(err.message, "err");
      }
    });
  }

  await load();
  const jumpCid = sessionStorage.getItem("cobrin_open_cliente_id");
  if (jumpCid) {
    sessionStorage.removeItem("cobrin_open_cliente_id");
    showCliente360(Number(jumpCid));
  }
}

// --- 3. Facturas por Cobrar ---
export async function renderFacturas(root, user, { openModal, closeModal, openConfirmModal, openPayModal, toast }) {
  let q = "";
  let estado = "";
  let clasificacion = "";
  let orden = "recientes";
  let activeLetter = "";
  const puedeCrear = ["admin", "jefe_cobranza"].includes(user.rol);
  const esStaff = user.rol !== "cliente";

  async function load(jumpToLetter = "") {
    const res = await apiRequest(`/facturas?q=${encodeURIComponent(q)}&estado=${encodeURIComponent(estado)}&clasificacion=${encodeURIComponent(clasificacion)}`);
    const items = [...res.items];
    if (orden === "saldo") {
      items.sort((a, b) => Number(b.saldo_pendiente) - Number(a.saldo_pendiente));
    } else if (orden === "az") {
      items.sort((a, b) => String(a.cliente_nombre || "").localeCompare(String(b.cliente_nombre || ""), "es"));
    } else if (orden === "vencimiento") {
      items.sort((a, b) => String(a.fecha_vencimiento || "").localeCompare(String(b.fecha_vencimiento || "")));
    }
    draw(items);
    if (jumpToLetter) highlightLetterRow(root, jumpToLetter);
  }

  function draw(items) {
    const quickPills = [
      { key: "todas", label: "Todas", active: !estado && !clasificacion },
      { key: "Por vencer", label: "Por vencer", active: clasificacion === "Por vencer" },
      { key: "Vencida", label: "Vencidas", active: clasificacion === "Vencida" },
      { key: "Crítica", label: "Críticas", active: clasificacion === "Crítica" },
      { key: "pagada_parcial", label: "Abono parcial", active: estado === "pagada_parcial" },
      { key: "Pagada", label: "Pagadas", active: clasificacion === "Pagada" },
    ];

    root.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">${esStaff ? "Facturas y Deudas por Cobrar" : "Mis Deudas y Facturas"}</div>
            <div class="muted">Crea facturas para tus clientes, mira cuáles ya vencieron y cobra con un clic</div>
          </div>
          ${puedeCrear ? `<button class="btn btn-primary" id="new-fac-btn">+ Nueva Factura</button>` : ""}
        </div>

        <div class="pill-bar">
          ${quickPills
            .map((p) => `<button type="button" class="pill-btn ${p.active ? "active" : ""}" data-pill="${esc(p.key)}">${esc(p.label)}</button>`)
            .join("")}
        </div>

        <div class="toolbar">
          <input type="text" id="fac-q" value="${esc(q)}" placeholder="N° factura, DNI/RUC, cliente o concepto..." style="flex:1; min-width:160px;" />
          <select id="fac-estado">
            <option value="">Todos los estados</option>
            <option value="pendiente" ${estado === "pendiente" ? "selected" : ""}>Pendiente</option>
            <option value="pagada_parcial" ${estado === "pagada_parcial" ? "selected" : ""}>Pagada parcial</option>
            <option value="pagada" ${estado === "pagada" ? "selected" : ""}>Pagada</option>
            <option value="anulada" ${estado === "anulada" ? "selected" : ""}>Anulada</option>
          </select>
          <select id="fac-clas">
            <option value="">Toda clasificación</option>
            <option value="Vigente" ${clasificacion === "Vigente" ? "selected" : ""}>Vigente</option>
            <option value="Por vencer" ${clasificacion === "Por vencer" ? "selected" : ""}>Por vencer</option>
            <option value="Vencida" ${clasificacion === "Vencida" ? "selected" : ""}>Vencida</option>
            <option value="Crítica" ${clasificacion === "Crítica" ? "selected" : ""}>Crítica</option>
            <option value="Pagada" ${clasificacion === "Pagada" ? "selected" : ""}>Pagada</option>
          </select>
          <select id="fac-orden" title="Ordenar facturas">
            <option value="recientes" ${orden === "recientes" ? "selected" : ""}>Más recientes</option>
            <option value="saldo" ${orden === "saldo" ? "selected" : ""}>Mayor saldo</option>
            <option value="vencimiento" ${orden === "vencimiento" ? "selected" : ""}>Vence primero</option>
            <option value="az" ${orden === "az" ? "selected" : ""}>Cliente (A–Z)</option>
          </select>
          <button class="btn btn-outline" id="fac-filter-btn">Filtrar</button>
        </div>

        <div class="clients-board">
          <div class="table-wrap">
            <table>
            <thead>
              <tr>
                <th>Factura</th>
                <th>Cliente</th>
                <th>Concepto / Categoría</th>
                <th>Vencimiento</th>
                <th>Clasificación</th>
                <th class="text-right">Total</th>
                <th class="text-right">Saldo Pend.</th>
                <th class="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${
                items.length === 0
                  ? `<tr><td colspan="8" class="empty-state">No hay facturas que coincidan con los filtros.</td></tr>`
                  : items
                      .map((f) => {
                        const total = Number(f.monto_total) || 1;
                        const pagadoPct = f.estado === "anulada" ? 0 : Math.min(100, Math.max(0, Math.round(((total - Number(f.saldo_pendiente)) / total) * 100)));
                        return `
                  <tr data-letter="${esc(firstLetter(f.cliente_nombre))}">
                    <td class="nowrap">
                      <button type="button" class="link-btn fac-det-btn" data-id="${f.id_factura}">${esc(f.numero_factura)}</button>
                      <br><span class="muted">${esc(f.estado.replace("_", " "))}</span>
                    </td>
                    <td>${esc(f.cliente_nombre)}<br><span class="muted">${esc(f.cliente_documento)}</span></td>
                    <td>${esc(f.concepto)}<br><span class="badge badge-gray">${esc(f.categoria)}</span></td>
                    <td class="nowrap">${esc(f.fecha_vencimiento)}${f.dias_atraso > 0 ? `<br><span style="color:var(--rose);font-size:0.75rem;">${f.dias_atraso}d atraso · mora ${money(f.mora_estimada)}</span>` : ""}</td>
                    <td>${clasificacionBadge(f.clasificacion)}</td>
                    <td class="text-right">${money(f.monto_total)}</td>
                    <td class="text-right">
                      <strong>${money(f.saldo_pendiente)}</strong>
                      <div class="mini-progress" title="Avance de pago: ${pagadoPct}%"><span style="width:${pagadoPct}%;"></span></div>
                    </td>
                    <td class="text-right">
                      <div class="actions-row">
                        ${(() => {
                          const estaAbierta = f.estado === "pendiente" || f.estado === "pagada_parcial";
                          const puedeAnular = puedeCrear && f.estado === "pendiente" && Number(f.saldo_pendiente) === Number(f.monto_total);
                          const payTitle = estaAbierta ? "Registrar pago o abono" : `No disponible (factura ${f.estado})`;
                          const remTitle = estaAbierta ? "Enviar recordatorio por correo" : `No aplica (factura ${f.estado})`;
                          const anuTitle = puedeAnular
                            ? "Anular factura"
                            : !puedeCrear
                            ? "Solo Administrador o Jefe de Cobranzas puede anular"
                            : "No se puede anular (ya tiene pagos o está anulada)";
                          return `
                            <button class="btn btn-emerald btn-sm pay-fac-btn" data-id="${f.id_factura}" ${estaAbierta ? "" : "disabled"} title="${esc(payTitle)}">Pagar</button>
                            ${
                              esStaff
                                ? `<button class="btn btn-outline btn-sm rem-fac-btn" data-id="${f.id_factura}" ${estaAbierta ? "" : "disabled"} title="${esc(remTitle)}">Recordar</button>
                                   <button class="btn btn-danger btn-sm anu-fac-btn" data-id="${f.id_factura}" data-num="${esc(f.numero_factura)}" ${puedeAnular ? "" : "disabled"} title="${esc(anuTitle)}">Anular</button>`
                                : ""
                            }
                          `;
                        })()}
                      </div>
                    </td>
                  </tr>`;
                      })
                      .join("")
              }
              </tbody>
            </table>
          </div>
          ${buildAlphaRail(items, (f) => f.cliente_nombre, activeLetter)}
        </div>
      </div>
    `;

    root.querySelectorAll(".pill-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.dataset.pill;
        if (k === "todas") {
          estado = "";
          clasificacion = "";
        } else if (k === "pagada_parcial") {
          estado = "pagada_parcial";
          clasificacion = "";
        } else {
          estado = "";
          clasificacion = k;
        }
        load();
      });
    });

    root.querySelector("#fac-filter-btn").addEventListener("click", () => {
      q = root.querySelector("#fac-q").value;
      estado = root.querySelector("#fac-estado").value;
      clasificacion = root.querySelector("#fac-clas").value;
      orden = root.querySelector("#fac-orden").value;
      activeLetter = "";
      load();
    });
    root.querySelector("#fac-estado").addEventListener("change", (e) => {
      estado = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelector("#fac-clas").addEventListener("change", (e) => {
      clasificacion = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelector("#fac-orden").addEventListener("change", (e) => {
      orden = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelector("#fac-q").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        q = e.target.value;
        activeLetter = "";
        load();
      }
    });
    bindLiveSearch(root, "#fac-q", q, (val) => {
      q = val;
      activeLetter = "";
      return load();
    });
    root.querySelectorAll(".alpha-letter.has-items").forEach((btn) => {
      btn.addEventListener("click", () => {
        const L = btn.dataset.alpha;
        activeLetter = L;
        if (orden !== "az") {
          orden = "az";
          load(L);
        } else {
          root.querySelectorAll(".alpha-letter.active").forEach((el) => el.classList.remove("active"));
          btn.classList.add("active");
          highlightLetterRow(root, L);
        }
      });
    });

    root.querySelector("#new-fac-btn")?.addEventListener("click", showNewFacturaModal);

    root.querySelectorAll(".fac-det-btn").forEach((b) => {
      b.addEventListener("click", () => showFacturaDetalleModal(Number(b.dataset.id), { openModal, closeModal, openPayModal, toast }));
    });

    root.querySelectorAll(".pay-fac-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const fac = items.find((x) => x.id_factura === Number(b.dataset.id));
        if (fac) openPayModal(fac, load);
      });
    });

    root.querySelectorAll(".rem-fac-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const res = await apiRequest(`/facturas/${b.dataset.id}/recordatorio`, { method: "POST" });
          toast(`Recordatorio emitido a ${res.notificacion.destinatario_email}`, "ok");
        } catch (err) {
          toast(err.message, "err");
        } finally {
          b.disabled = false;
        }
      });
    });

    root.querySelectorAll(".anu-fac-btn").forEach((b) => {
      b.addEventListener("click", () => {
        openConfirmModal(
          "Anular Factura",
          `¿Seguro que deseas anular la factura ${b.dataset.num}? Esta acción dejará su saldo pendiente en S/ 0.00.`,
          async () => {
            await apiRequest(`/facturas/${b.dataset.id}/anular`, { method: "PATCH" });
            toast("Factura anulada correctamente.", "ok");
            load();
          },
          "Sí, anular"
        );
      });
    });
  }

  async function showNewFacturaModal() {
    const [cliRes, facAllRes] = await Promise.all([apiRequest("/clientes"), apiRequest("/facturas")]);
    const maxId = (facAllRes.items || []).reduce((m, f) => Math.max(m, Number(f.id_factura || 0)), 0);
    const nextNum = `F001-${String(maxId + 101).padStart(5, "0")}`;
    const now = new Date();
    const toLocalISO = (d) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };
    const addDaysISO = (days) => toLocalISO(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
    const hoy = toLocalISO(now);
    const venceDef = addDaysISO(15);
    const maxVence = addDaysISO(180);

    openModal(
      "Registrar Factura por Cobrar",
      `
      <form id="fac-form">
        <div class="form-group">
          <label>Cliente asociado</label>
          <select name="id_cliente" id="fac-cli-select" required>
            <option value="">-- Seleccione cliente --</option>
            ${cliRes.items.map((c) => `<option value="${c.id_cliente}">${esc(c.documento)} - ${esc(c.razon_social_o_nombre)} [${esc(c.categoria_riesgo)}]</option>`).join("")}
          </select>
          <div id="fac-cli-status" style="margin-top:0.4rem; font-size:0.82rem;"></div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>N° Factura</label>
            <input type="text" value="${esc(nextNum)}" readonly style="background:var(--surface-alt); color:var(--slate); font-weight:700; cursor:not-allowed;" />
            <div style="font-size:0.76rem; color:var(--emerald); margin-top:0.2rem;">✓ Código generado automáticamente.</div>
          </div>
          <div class="form-group">
            <label>Categoría</label>
            <select name="categoria">
              <option value="Servicios">Servicios</option>
              <option value="Mercadería">Mercadería</option>
              <option value="Cuota">Cuota</option>
              <option value="Mantenimiento">Mantenimiento</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label>Concepto / Descripción</label>
          <input type="text" name="concepto" id="fac-concepto-input" placeholder="Detalle del servicio o crédito" required />
          <div id="fac-concepto-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Fecha emisión <span class="muted">(Solo hoy)</span></label>
            <input type="date" name="fecha_emision" value="${hoy}" min="${hoy}" max="${hoy}" required />
          </div>
          <div class="form-group">
            <label>Fecha vencimiento <span class="muted">(Máx. 180 días)</span></label>
            <input type="date" name="fecha_vencimiento" id="fac-vence-input" value="${venceDef}" min="${hoy}" max="${maxVence}" required />
            <div id="fac-vence-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
            <div class="flex-gap" style="margin-top:0.35rem;">
              <button type="button" class="btn btn-outline btn-sm fac-plazo-btn" data-days="15">+15d</button>
              <button type="button" class="btn btn-outline btn-sm fac-plazo-btn" data-days="30">+30d</button>
              <button type="button" class="btn btn-outline btn-sm fac-plazo-btn" data-days="60">+60d</button>
              <button type="button" class="btn btn-outline btn-sm fac-plazo-btn" data-days="90">+90d</button>
            </div>
          </div>
        </div>
        <div class="form-group">
          <label>Monto total (S/) <span class="muted">(Máx. S/ 1,000,000.00)</span></label>
          <input type="number" step="0.01" min="0.10" max="1000000" name="monto_total" id="fac-monto-input" placeholder="Ej. 450.00" required />
          <div id="fac-monto-feedback" style="font-size:0.78rem; margin-top:0.2rem;"></div>
        </div>
        <div class="form-group">
          <label>Observaciones</label>
          <textarea name="observaciones" rows="2"></textarea>
        </div>
        <div class="flex-gap" style="justify-content:flex-end;">
          <button type="button" class="btn btn-outline" id="cancel-fac">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="save-fac-btn">Guardar Factura</button>
        </div>
      </form>
    `
    );

    document.querySelector("#cancel-fac").addEventListener("click", closeModal);
    const form = document.querySelector("#fac-form");
    const cliSel = form.querySelector("#fac-cli-select");
    const cliStatus = form.querySelector("#fac-cli-status");
    const conceptoInput = form.querySelector("#fac-concepto-input");
    const conceptoFeedback = form.querySelector("#fac-concepto-feedback");
    const venceInput = form.querySelector("#fac-vence-input");
    const venceFeedback = form.querySelector("#fac-vence-feedback");
    const montoInput = form.querySelector("#fac-monto-input");
    const montoFeedback = form.querySelector("#fac-monto-feedback");
    const saveFacBtn = form.querySelector("#save-fac-btn");

    let cliSelected = false;
    let cliBlocked = false;
    let conceptoOk = false;
    let venceOk = true;
    let montoOk = false;
    const syncSaveBtn = () => {
      saveFacBtn.disabled = !cliSelected || cliBlocked || !conceptoOk || !venceOk || !montoOk;
    };

    const validateConcepto = () => {
      const txt = conceptoInput.value.trim();
      if (!txt) {
        conceptoFeedback.style.color = "var(--muted)";
        conceptoFeedback.textContent = "Ingrese una descripción (mínimo 3 caracteres).";
        conceptoInput.style.borderColor = "";
        conceptoOk = false;
      } else if (txt.length < 3) {
        conceptoFeedback.style.color = "var(--rose)";
        conceptoFeedback.textContent = "⚠ Mínimo 3 caracteres.";
        conceptoInput.style.borderColor = "var(--rose)";
        conceptoOk = false;
      } else {
        conceptoFeedback.style.color = "var(--emerald)";
        conceptoFeedback.textContent = "✓ Concepto válido.";
        conceptoInput.style.borderColor = "var(--emerald)";
        conceptoOk = true;
      }
      syncSaveBtn();
    };

    const validateVence = () => {
      const v = venceInput.value;
      if (!v || v < hoy) {
        venceFeedback.style.color = "var(--rose)";
        venceFeedback.textContent = "⚠ No puede ser anterior a hoy.";
        venceInput.style.borderColor = "var(--rose)";
        venceOk = false;
      } else if (v > maxVence) {
        venceFeedback.style.color = "var(--rose)";
        venceFeedback.textContent = "⚠ Máximo 180 días desde hoy.";
        venceInput.style.borderColor = "var(--rose)";
        venceOk = false;
      } else {
        venceFeedback.style.color = "var(--emerald)";
        venceFeedback.textContent = "✓ Plazo válido.";
        venceInput.style.borderColor = "var(--emerald)";
        venceOk = true;
      }
      syncSaveBtn();
    };

    const validateMonto = () => {
      const raw = montoInput.value.trim();
      if (raw.length > 10) {
        montoInput.value = raw.slice(0, 10);
      }
      const val = Number(montoInput.value);
      if (!montoInput.value.trim() || Number.isNaN(val) || val <= 0) {
        montoFeedback.style.color = "var(--muted)";
        montoFeedback.textContent = "Ingrese un monto mayor a S/ 0.00.";
        montoInput.style.borderColor = "";
        montoOk = false;
      } else if (val > 1000000) {
        montoFeedback.style.color = "var(--rose)";
        montoFeedback.textContent = "⚠ El monto máximo permitido por factura es S/ 1,000,000.00.";
        montoInput.style.borderColor = "var(--rose)";
        montoOk = false;
      } else {
        montoFeedback.style.color = "var(--emerald)";
        montoFeedback.textContent = `✓ Monto válido (${money(val)}).`;
        montoInput.style.borderColor = "var(--emerald)";
        montoOk = true;
      }
      syncSaveBtn();
    };

    conceptoInput.addEventListener("input", validateConcepto);
    venceInput.addEventListener("change", validateVence);
    montoInput.addEventListener("input", validateMonto);
    validateConcepto();
    validateVence();
    validateMonto();

    form.querySelectorAll(".fac-plazo-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        venceInput.value = addDaysISO(Number(btn.dataset.days));
        validateVence();
      });
    });

    cliSel.addEventListener("change", () => {
      const c = cliRes.items.find((x) => x.id_cliente === Number(cliSel.value));
      if (!c) {
        cliStatus.innerHTML = `<div style="color:var(--muted);">Seleccione un cliente para ver su historial crediticio.</div>`;
        cliSelected = false;
        cliBlocked = false;
        syncSaveBtn();
        return;
      }
      cliSelected = true;
      if (c.categoria_riesgo === "Critico") {
        cliStatus.innerHTML = `<div style="background:#fef2f2; border:1px solid #fecaca; color:#b91c1c; padding:0.55rem 0.7rem; border-radius:8px;">
          ⛔ <strong>Cliente en riesgo CRÍTICO</strong> (${c.facturas_pendientes} factura(s) pendiente(s) · Deuda: ${money(c.deuda_total)}). No se permite emitir nuevo crédito hasta regularizar su historial.
        </div>`;
        cliBlocked = true;
      } else if (c.categoria_riesgo === "Observado" || c.facturas_pendientes > 0) {
        cliStatus.innerHTML = `<div style="background:#fffbeb; border:1px solid #fde68a; color:#92400e; padding:0.55rem 0.7rem; border-radius:8px;">
          ⚠ <strong>Historial:</strong> Riesgo <strong>${esc(c.categoria_riesgo)}</strong> · Tiene <strong>${c.facturas_pendientes}</strong> factura(s) pendiente(s) por <strong>${money(c.deuda_total)}</strong>. Puede emitir si la empresa lo autoriza.
        </div>`;
        cliBlocked = false;
      } else {
        cliStatus.innerHTML = `<div style="background:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; padding:0.45rem 0.7rem; border-radius:8px;">
          ✓ <strong>Cliente al día</strong> (Riesgo Normal · Sin deuda pendiente).
        </div>`;
        cliBlocked = false;
      }
      syncSaveBtn();
    });
    cliStatus.innerHTML = `<div style="color:var(--muted);">Seleccione un cliente para ver su historial crediticio.</div>`;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiRequest("/facturas", {
          method: "POST",
          body: {
            id_cliente: Number(form.id_cliente.value),
            numero_factura: "",
            categoria: form.categoria.value,
            concepto: form.concepto.value.trim(),
            fecha_emision: form.fecha_emision.value,
            fecha_vencimiento: form.fecha_vencimiento.value,
            monto_total: Number(form.monto_total.value),
            observaciones: form.observaciones.value.trim(),
          },
        });
        toast("Factura por cobrar registrada y sincronizada.", "ok");
        closeModal();
        load();
      } catch (err) {
        toast(err.message, "err");
      }
    });
  }

  await load();
}

// --- 4. Pagos y Constancias ---
export async function renderPagos(root, user, { openPayModal, toast }) {
  let q = "";
  let metodo = "";
  let orden = "recientes";
  let activeLetter = "";

  async function load(jumpToLetter = "") {
    const [pagosRes, facRes] = await Promise.all([
      apiRequest(`/pagos?q=${encodeURIComponent(q)}&metodo=${encodeURIComponent(metodo)}`),
      apiRequest("/facturas"),
    ]);
    const pagos = [...pagosRes.items];
    if (orden === "monto") {
      pagos.sort((a, b) => Number(b.monto_pagado) - Number(a.monto_pagado));
    } else if (orden === "az") {
      pagos.sort((a, b) => String(a.cliente_nombre || "").localeCompare(String(b.cliente_nombre || ""), "es"));
    }
    const pendientes = facRes.items.filter((f) => f.estado === "pendiente" || f.estado === "pagada_parcial");

    root.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Pagos, Abonos y Recibos PDF</div>
            <div class="muted">Registra pagos totales o por partes (abonos). Cada pago crea su recibo PDF y envía correo automático</div>
          </div>
          ${
            pendientes.length > 0
              ? `<button class="btn btn-emerald" id="quick-pay-btn">+ Registrar Pago / Abono</button>`
              : `<span class="badge badge-green">No hay facturas pendientes</span>`
          }
        </div>

        <div class="toolbar">
          <input type="text" id="pag-q" value="${esc(q)}" placeholder="Buscar por operación, factura, DNI o cliente..." style="flex:1; min-width:170px;" />
          <select id="pag-met">
            <option value="">Todos los métodos</option>
            <option value="Yape/Plin" ${metodo === "Yape/Plin" ? "selected" : ""}>Yape/Plin</option>
            <option value="Transferencia" ${metodo === "Transferencia" ? "selected" : ""}>Transferencia</option>
            <option value="Tarjeta" ${metodo === "Tarjeta" ? "selected" : ""}>Tarjeta</option>
            <option value="Efectivo" ${metodo === "Efectivo" ? "selected" : ""}>Efectivo</option>
          </select>
          <select id="pag-orden" title="Ordenar pagos">
            <option value="recientes" ${orden === "recientes" ? "selected" : ""}>Más recientes</option>
            <option value="monto" ${orden === "monto" ? "selected" : ""}>Mayor monto</option>
            <option value="az" ${orden === "az" ? "selected" : ""}>Cliente (A–Z)</option>
          </select>
          <button class="btn btn-outline" id="pag-filter-btn">Buscar</button>
        </div>

        <div class="clients-board">
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Operación</th>
                  <th>Factura</th>
                  <th>Cliente</th>
                  <th>Fecha</th>
                  <th>Método</th>
                  <th>Referencia</th>
                  <th class="text-right">Monto Pagado</th>
                  <th class="text-right">Constancia</th>
                </tr>
              </thead>
              <tbody>
                ${
                  pagos.length === 0
                    ? `<tr><td colspan="8" class="empty-state">No hay pagos que coincidan con el filtro.</td></tr>`
                    : pagos
                        .map((p) => {
                          const puedeValidar = ["admin", "jefe_cobranza"].includes(user.rol) && p.estado === "pendiente";
                          const badgeCls = p.estado === "confirmado" ? "badge-green" : p.estado === "pendiente" ? "badge-amber" : "badge-red";
                          return `
                    <tr data-letter="${esc(firstLetter(p.cliente_nombre))}">
                      <td><strong>${esc(p.codigo_operacion)}</strong><br><span class="badge ${badgeCls}">${esc(p.estado)}</span></td>
                      <td><strong>${esc(p.numero_factura)}</strong><br><span class="muted">Saldo rest.: ${money(p.factura_saldo)}</span></td>
                      <td>${esc(p.cliente_nombre)}<br><span class="muted">${esc(p.cliente_documento)}</span></td>
                      <td>${esc(p.fecha_pago)}</td>
                      <td>${esc(p.metodo_pago)}</td>
                      <td>${esc(p.referencia_externa || "-")}</td>
                      <td class="text-right"><strong style="color:var(--emerald);">${money(p.monto_pagado)}</strong></td>
                      <td class="text-right">
                        <div class="actions-row">
                          ${
                            puedeValidar
                              ? `<button class="btn btn-emerald btn-sm val-pay-btn" data-id="${p.id_pago}" data-acc="confirmar">Confirmar</button>
                                 <button class="btn btn-danger btn-sm val-pay-btn" data-id="${p.id_pago}" data-acc="rechazar">Rechazar</button>`
                              : `<button class="btn btn-outline btn-sm dl-pdf-btn" data-id="${p.id_pago}" data-code="${esc(p.codigo_operacion)}" ${p.estado === "confirmado" ? "" : "disabled"}>${ICONS.download} PDF</button>`
                          }
                        </div>
                      </td>
                    </tr>`;
                        })
                        .join("")
                }
              </tbody>
            </table>
          </div>
          ${buildAlphaRail(pagos, (p) => p.cliente_nombre, activeLetter)}
        </div>
      </div>
    `;

    root.querySelector("#pag-filter-btn").addEventListener("click", () => {
      q = root.querySelector("#pag-q").value;
      metodo = root.querySelector("#pag-met").value;
      orden = root.querySelector("#pag-orden").value;
      activeLetter = "";
      load();
    });
    root.querySelector("#pag-met").addEventListener("change", (e) => {
      metodo = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelector("#pag-orden").addEventListener("change", (e) => {
      orden = e.target.value;
      activeLetter = "";
      load();
    });
    root.querySelectorAll(".alpha-letter.has-items").forEach((btn) => {
      btn.addEventListener("click", () => {
        const L = btn.dataset.alpha;
        activeLetter = L;
        if (orden !== "az") {
          orden = "az";
          load(L);
        } else {
          root.querySelectorAll(".alpha-letter.active").forEach((el) => el.classList.remove("active"));
          btn.classList.add("active");
          highlightLetterRow(root, L);
        }
      });
    });
    if (jumpToLetter) highlightLetterRow(root, jumpToLetter);
    root.querySelector("#pag-q").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        q = e.target.value;
        load();
      }
    });
    bindLiveSearch(root, "#pag-q", q, (val) => {
      q = val;
      activeLetter = "";
      return load();
    });

    root.querySelectorAll(".val-pay-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const res = await apiRequest(`/pagos/${b.dataset.id}/validar`, {
            method: "PATCH",
            body: { accion: b.dataset.acc },
          });
          toast(res.mensaje, "ok");
          load();
        } catch (err) {
          toast(err.message, "err");
          b.disabled = false;
        }
      });
    });

    root.querySelector("#quick-pay-btn")?.addEventListener("click", () => {
      openPayModal(pendientes[0], load, pendientes);
    });

    root.querySelectorAll(".dl-pdf-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await downloadFile(`/pagos/${b.dataset.id}/comprobante.pdf`, `${b.dataset.code}.pdf`);
          toast("Constancia PDF descargada.", "ok");
        } catch (err) {
          toast(err.message, "err");
        }
      });
    });
  }

  await load();
}

// --- 5. Gestiones de Cobranza (Cobrador) ---
export async function renderGestiones(root, user, { openModal, closeModal, toast }) {
  async function load() {
    const [gesRes, facRes] = await Promise.all([apiRequest("/gestiones"), apiRequest("/facturas")]);
    const now = new Date();
    const hoy = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const compromisoPorFactura = {};
    const enviadoHoyPorFactura = {};
    for (const g of gesRes.items) {
      if (g.fecha_compromiso && !compromisoPorFactura[g.id_factura]) {
        compromisoPorFactura[g.id_factura] = g.fecha_compromiso;
      }
      if (g.canal === "Correo" && String(g.fecha_gestion || "").startsWith(hoy)) {
        enviadoHoyPorFactura[g.id_factura] = true;
      }
    }
    const pendientes = facRes.items.filter((f) => f.estado === "pendiente" || f.estado === "pagada_parcial");
    const prioritarias = pendientes.filter((f) => {
      const comp = compromisoPorFactura[f.id_factura];
      return ["Crítica", "Vencida", "Por vencer"].includes(f.clasificacion) || (comp && comp <= hoy);
    });

    root.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Clientes a Quienes Cobrar Hoy</div>
            <div class="muted">Lista automática de deudas vencidas, por vencer o con compromiso de pago para hoy</div>
          </div>
          <div class="flex-gap">
            <button class="btn btn-emerald" id="new-msg-btn">+ Enviar Mensaje (Correo / WhatsApp)</button>
            <button class="btn btn-primary" id="new-ges-btn">+ Anotar Llamada / Visita</button>
          </div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Factura</th>
                <th>Cliente / Teléfono</th>
                <th>Estado</th>
                <th class="text-right">Saldo</th>
                <th class="text-right">Acciones Rápidas</th>
              </tr>
            </thead>
            <tbody>
              ${
                prioritarias.length === 0
                  ? `<tr><td colspan="5" class="empty-state">No hay facturas vencidas ni compromisos pendientes en cola.</td></tr>`
                  : prioritarias
                      .map((f) => {
                        const comp = compromisoPorFactura[f.id_factura];
                        const compBadge =
                          comp && comp <= hoy
                            ? `<br><span class="badge ${comp === hoy ? "badge-amber" : "badge-red"}" style="margin-top:0.25rem;">${comp === hoy ? "Compromiso hoy" : "Compromiso vencido"}</span>`
                            : "";
                        const yaEnviadoHoy = !!enviadoHoyPorFactura[f.id_factura];
                        const enviadoBadge = yaEnviadoHoy
                          ? `<br><span class="badge badge-green" style="margin-top:0.25rem;">Correo enviado hoy ✓</span>`
                          : "";
                        return `
                  <tr data-letter="${esc(firstLetter(f.cliente_nombre))}">
                    <td class="nowrap"><strong>${esc(f.numero_factura)}</strong><br><span class="muted">Vence: ${esc(f.fecha_vencimiento)}</span></td>
                    <td><strong>${esc(f.cliente_nombre)}</strong><br><span class="muted">Tel: ${esc(f.cliente_telefono || "-")} | ${esc(f.cliente_email)}</span></td>
                    <td>${clasificacionBadge(f.clasificacion)}${compBadge}${enviadoBadge}</td>
                    <td class="text-right"><strong>${money(f.saldo_pendiente)}</strong></td>
                    <td class="text-right">
                      <div class="actions-row">
                        <button class="btn btn-outline btn-sm ges-quick-btn" data-id="${f.id_factura}">Registrar Contacto</button>
                        <button class="btn ${yaEnviadoHoy ? "btn-outline" : "btn-primary"} btn-sm ges-rem-btn" data-id="${f.id_factura}">${yaEnviadoHoy ? "Reenviar Correo" : "Enviar Correo"}</button>
                        ${(() => {
                          const telDig = String(f.cliente_telefono || "").replace(/\D/g, "");
                          if (telDig.length >= 9) {
                            const num = telDig.startsWith("51") ? telDig : `51${telDig}`;
                            const pdfLink = f.pdf_public_url ? `\n\nVer detalle y estado de cuenta en PDF: ${window.location.origin}${f.pdf_public_url}` : "";
                            const msg = encodeURIComponent(
                              `Hola ${f.cliente_nombre}, le recordamos su factura ${f.numero_factura} por ${money(f.saldo_pendiente)} (vencimiento ${f.fecha_vencimiento}). Por favor regularizar su pago.${pdfLink}`
                            );
                            return `<a class="btn btn-emerald btn-sm" href="https://wa.me/${num}?text=${msg}" target="_blank" rel="noopener" title="Abrir WhatsApp con mensaje y enlace al PDF">WhatsApp</a>`;
                          }
                          return `<button class="btn btn-outline btn-sm" disabled title="Cliente sin celular de 9 dígitos">WhatsApp</button>`;
                        })()}
                      </div>
                    </td>
                  </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">Historial de Llamadas y Seguimiento</div>
          <span class="muted">${gesRes.items.length} registros</span>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Factura</th>
                <th>Cliente</th>
                <th>Canal</th>
                <th>Resultado</th>
                <th>Compromiso</th>
                <th>Cobrador</th>
              </tr>
            </thead>
            <tbody>
              ${
                gesRes.items.length === 0
                  ? `<tr><td colspan="7" class="empty-state">Sin gestiones registradas aún.</td></tr>`
                  : gesRes.items
                      .map((g) => {
                        const fechaFmt = String(g.fecha_gestion || "").replace("T", " ").slice(0, 16);
                        let compHtml = esc(g.fecha_compromiso || "-");
                        if (g.fecha_compromiso && Number(g.saldo_pendiente) > 0 && g.fecha_compromiso <= hoy) {
                          const esHoy = g.fecha_compromiso === hoy;
                          compHtml = `
                            <span class="badge ${esHoy ? "badge-amber" : "badge-red"}">${esHoy ? "Hoy" : "Venció"} (${esc(g.fecha_compromiso)})</span>
                            <div style="margin-top:0.3rem;">
                              <button class="btn btn-primary btn-sm ges-rem-btn" data-id="${g.id_factura}">Enviar Correo</button>
                            </div>`;
                        } else if (g.fecha_compromiso && Number(g.saldo_pendiente) <= 0) {
                          compHtml = `<span class="muted">${esc(g.fecha_compromiso)} (Pagado)</span>`;
                        }
                        return `
                  <tr>
                    <td class="nowrap">${esc(fechaFmt)}</td>
                    <td class="nowrap"><strong>${esc(g.numero_factura)}</strong><br><span class="muted">Saldo: ${money(g.saldo_pendiente)}</span></td>
                    <td>${esc(g.cliente_nombre)}<br><span class="muted">${esc(g.cliente_documento)}</span></td>
                    <td><span class="badge badge-blue">${esc(g.canal)}</span></td>
                    <td><strong>${esc(g.resultado)}</strong><br><span class="muted">${esc(g.observaciones || "")}</span></td>
                    <td class="nowrap">${compHtml}</td>
                    <td>${esc(g.cobrador_nombre)}</td>
                  </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    function openGestionModal(defaultFacturaId = null) {
      if (pendientes.length === 0) {
        toast("No hay facturas pendientes por gestionar.", "err");
        return;
      }
      const now = new Date();
      const toLocalISO = (d) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return `${y}-${m}-${day}`;
      };
      const hoy = toLocalISO(now);
      const maxCompromiso = toLocalISO(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30));

      openModal(
        "Registrar Gestión de Cobranza",
        `
        <form id="ges-form">
          <div class="form-group">
            <label>Factura pendiente</label>
            <select name="id_factura" required>
              ${pendientes
                .map(
                  (f) => `<option value="${f.id_factura}" ${f.id_factura === defaultFacturaId ? "selected" : ""}>${esc(f.numero_factura)} — ${esc(f.cliente_nombre)} (Saldo ${money(f.saldo_pendiente)} | ${esc(f.clasificacion)})</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="form-grid">
            <div class="form-group">
              <label>Canal de contacto</label>
              <select name="canal">
                <option value="Llamada">Llamada</option>
                <option value="WhatsApp">WhatsApp</option>
                <option value="Correo">Correo</option>
                <option value="Visita">Visita</option>
              </select>
            </div>
            <div class="form-group">
              <label>Resultado</label>
              <select name="resultado">
                <option value="Compromiso de pago">Compromiso de pago</option>
                <option value="Recordatorio enviado">Recordatorio enviado</option>
                <option value="Reprogramado">Reprogramado</option>
                <option value="Sin respuesta">Sin respuesta</option>
              </select>
            </div>
          </div>
          <div class="form-group">
            <label>Fecha de compromiso (si aplica)</label>
            <input type="date" name="fecha_compromiso" min="${hoy}" max="${maxCompromiso}" />
            <div class="muted" style="font-size:0.78rem; margin-top:0.2rem;">Rango permitido: desde hoy hasta máximo 30 días (${maxCompromiso}).</div>
          </div>
          <div class="form-group">
            <label>Observaciones de la gestión</label>
            <textarea name="observaciones" rows="3" placeholder="Acuerdo alcanzado con el cliente..."></textarea>
          </div>
          <div class="flex-gap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-outline" id="cancel-ges">Cancelar</button>
            <button type="submit" class="btn btn-primary">Guardar Gestión</button>
          </div>
        </form>
      `
      );
      document.querySelector("#cancel-ges").addEventListener("click", closeModal);
      const form = document.querySelector("#ges-form");
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await apiRequest("/gestiones", {
            method: "POST",
            body: {
              id_factura: Number(form.id_factura.value),
              canal: form.canal.value,
              resultado: form.resultado.value,
              fecha_compromiso: form.fecha_compromiso.value,
              observaciones: form.observaciones.value.trim(),
            },
          });
          toast("Gestión de contacto registrada.", "ok");
          closeModal();
          load();
        } catch (err) {
          toast(err.message, "err");
        }
      });
    }

    root.querySelector("#new-ges-btn").addEventListener("click", () => openGestionModal(null));
    root.querySelector("#new-msg-btn").addEventListener("click", async () => {
      const cliRes = await apiRequest("/clientes");
      openModal(
        "Enviar Mensaje Personalizado (Correo / WhatsApp)",
        `
        <form id="custom-msg-form">
          <div class="form-grid">
            <div class="form-group">
              <label>Cliente destinatario</label>
              <select name="id_cliente" id="msg-cli-sel" required>
                <option value="">-- Seleccione cliente --</option>
                ${cliRes.items.map((c) => `<option value="${c.id_cliente}">${esc(c.razon_social_o_nombre)} (${esc(c.documento)})</option>`).join("")}
              </select>
            </div>
            <div class="form-group">
              <label>Canal de envío</label>
              <select name="canal" id="msg-canal-sel">
                <option value="whatsapp">WhatsApp (desde número de empresa)</option>
                <option value="correo">Correo electrónico (con PDF opcional)</option>
              </select>
            </div>
          </div>
          <div class="form-group">
            <label>Factura asociada (opcional — adjunta Estado de Cuenta PDF en correo)</label>
            <select name="id_factura" id="msg-fac-sel">
              <option value="">-- Sin factura específica --</option>
              ${pendientes.map((f) => `<option value="${f.id_factura}">${esc(f.numero_factura)} — ${esc(f.cliente_nombre)} (Saldo ${money(f.saldo_pendiente)})</option>`).join("")}
            </select>
          </div>
          <div class="form-group" id="msg-asunto-wrap" style="display:none;">
            <label>Asunto del correo</label>
            <input type="text" name="asunto" value="Comunicación de Cobranzas" />
          </div>
          <div class="form-group">
            <label>Contenido del mensaje</label>
            <textarea name="mensaje" rows="4" placeholder="Escribe el mensaje para el cliente..." required></textarea>
          </div>
          <div class="flex-gap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-outline" id="cancel-cmsg">Cancelar</button>
            <button type="submit" class="btn btn-emerald" id="send-cmsg-btn">Enviar Mensaje</button>
          </div>
        </form>
      `
      );
      document.querySelector("#cancel-cmsg").addEventListener("click", closeModal);
      const mForm = document.querySelector("#custom-msg-form");
      const canalSel = mForm.querySelector("#msg-canal-sel");
      const asuntoWrap = mForm.querySelector("#msg-asunto-wrap");
      canalSel.addEventListener("change", () => {
        asuntoWrap.style.display = canalSel.value === "correo" ? "block" : "none";
      });
      mForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const res = await apiRequest("/mensajes/enviar", {
            method: "POST",
            body: {
              id_cliente: Number(mForm.id_cliente.value),
              canal: mForm.canal.value,
              id_factura: mForm.id_factura.value ? Number(mForm.id_factura.value) : null,
              asunto: mForm.asunto.value.trim(),
              mensaje: mForm.mensaje.value.trim(),
            },
          });
          closeModal();
          if (res.canal === "whatsapp" && res.wa_link) {
            toast("Mensaje registrado. Abriendo WhatsApp...", "ok");
            window.open(res.wa_link, "_blank", "noopener");
          } else {
            toast("Correo enviado y registrado correctamente.", "ok");
          }
          load();
        } catch (err) {
          toast(err.message, "err");
        }
      });
    });
    root.querySelectorAll(".ges-quick-btn").forEach((b) => {
      b.addEventListener("click", () => openGestionModal(Number(b.dataset.id)));
    });
    root.querySelectorAll(".ges-rem-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          const res = await apiRequest(`/facturas/${b.dataset.id}/recordatorio`, { method: "POST" });
          toast(`Recordatorio emitido a ${res.notificacion.destinatario_email}`, "ok");
          load();
        } catch (err) {
          toast(err.message, "err");
        }
      });
    });
  }

  await load();
}

// --- 6. Interoperabilidad y Bandeja de Correos (R-06) ---
export async function renderNotificaciones(root, { toast } = {}) {
  let tipo = "";
  let q = "";

  const tipoLabel = {
    confirmacion_pago: "Confirmación de Pago",
    recordatorio_cobro: "Recordatorio de Cobro",
    recuperacion_clave: "Recuperación de Clave",
  };
  const rolLabel = {
    cliente: "Cliente",
    jefe_cobranza: "Jefe de Cobranza",
    admin: "Administrador",
    cobrador: "Cobrador",
  };

  async function load() {
    const [res, emp] = await Promise.all([
      apiRequest(`/notificaciones?tipo=${encodeURIComponent(tipo)}&q=${encodeURIComponent(q)}`),
      apiRequest("/empresa-publica").catch(() => ({})),
    ]);
    const remitente = emp.email_contacto || "cobranzas@corporacionjaen.pe";

    root.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Bandeja de Notificaciones Enviadas</div>
            <div class="muted">Registro seguro de avisos operativos enviados desde <strong>${esc(remitente)}</strong> (correos personales y códigos de seguridad permanecen ocultos).</div>
          </div>
        </div>

        <div class="toolbar">
          <input type="text" id="notif-q" value="${esc(q)}" placeholder="Buscar por correo o asunto..." style="flex:1; min-width:220px;" />
          <select id="notif-tipo">
            <option value="">Todos los tipos</option>
            <option value="confirmacion_pago" ${tipo === "confirmacion_pago" ? "selected" : ""}>Confirmación de pago</option>
            <option value="recordatorio_cobro" ${tipo === "recordatorio_cobro" ? "selected" : ""}>Recordatorio de cobro</option>
            <option value="recuperacion_clave" ${tipo === "recuperacion_clave" ? "selected" : ""}>Recuperación de clave</option>
          </select>
          <button class="btn btn-outline" id="notif-filter-btn">Filtrar</button>
        </div>

        ${
          res.items.length === 0
            ? `<div class="empty-state">No hay correos que coincidan con el filtro.</div>`
            : res.items
                .map((n, idx) => {
                  const fechaFmt = String(n.creado_en || "").replace("T", " ").slice(0, 16);
                  return `
            <div class="card" style="box-shadow:none; background:var(--surface-alt); margin-bottom:0.85rem; border:1px solid var(--border);">
              <div class="flex-gap" style="justify-content:space-between; margin-bottom:0.5rem;">
                <div class="flex-gap">
                  <span class="badge ${n.canal === "WhatsApp" ? "badge-green" : "badge-blue"}">${esc(n.canal === "WhatsApp" ? "WhatsApp" : "Correo")}</span>
                  <span class="badge ${n.http_status === 200 ? "badge-green" : "badge-red"}">${
                    n.estado_envio === "enviado"
                      ? "Enviado"
                      : n.estado_envio === "enviando"
                      ? "Enviando..."
                      : n.estado_envio === "enlace_generado"
                      ? "Enviado (WhatsApp)"
                      : n.http_status === 200
                      ? "Registrado"
                      : "Error SMTP (Respaldo)"
                  }</span>
                  <span class="badge badge-blue">${esc(tipoLabel[n.tipo] || n.tipo)}</span>
                  <span class="badge badge-gray">Para: ${esc(rolLabel[n.rol_destinatario] || n.rol_destinatario)}</span>
                </div>
                <span class="muted nowrap">${esc(fechaFmt)}</span>
              </div>
              <div style="font-size:0.86rem; margin-bottom:0.25rem;">
                <span class="muted">De:</span> <strong>${esc(n.canal === "WhatsApp" ? `+${emp.whatsapp_numero || "51948307099"}` : remitente)}</strong> &nbsp;→&nbsp;
                <span class="muted">Para:</span> <strong>${esc(n.destinatario_email)}</strong>
              </div>
              <div style="font-size:0.92rem; margin-bottom:0.5rem;">
                <span class="muted">Asunto:</span> <strong>${esc(n.asunto)}</strong>
              </div>
              <div style="background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:0.75rem 0.9rem; white-space:pre-line; font-size:0.86rem; color:var(--text); line-height:1.45;">${esc(n.cuerpo)}</div>
              ${
                n.id_pago || n.id_factura
                  ? `<div class="flex-gap" style="margin-top:0.5rem;">
                      ${n.id_pago ? `<button type="button" class="btn btn-outline btn-sm msg-dl-pago" data-id="${n.id_pago}">${ICONS.download} Descargar Recibo PDF</button>` : ""}
                      ${n.id_factura ? `<button type="button" class="btn btn-outline btn-sm msg-dl-fac" data-id="${n.id_factura}">${ICONS.download} Estado de Cuenta PDF</button>` : ""}
                    </div>`
                  : ""
              }
              <details style="margin-top:0.45rem;">
                <summary class="muted" style="cursor:pointer; font-size:0.78rem;">Ver detalle técnico (JSON)</summary>
                <div style="margin-top:0.45rem;">
                  <button type="button" class="btn btn-outline btn-sm copy-json-btn" data-idx="${idx}">${ICONS.copy} Copiar JSON</button>
                  <pre class="code-box">${esc(n.payload_json)}</pre>
                </div>
              </details>
            </div>`;
                })
                .join("")
        }
      </div>
    `;

    root.querySelector("#notif-filter-btn").addEventListener("click", () => {
      q = root.querySelector("#notif-q").value;
      tipo = root.querySelector("#notif-tipo").value;
      load();
    });
    root.querySelector("#notif-tipo").addEventListener("change", (e) => {
      tipo = e.target.value;
      load();
    });
    root.querySelector("#notif-q").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        q = e.target.value;
        load();
      }
    });
    bindLiveSearch(root, "#notif-q", q, (val) => {
      q = val;
      return load();
    });
    root.querySelectorAll(".msg-dl-pago").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await downloadFile(`/pagos/${b.dataset.id}/comprobante.pdf`, `Recibo_${b.dataset.id}.pdf`);
          toast?.("Recibo PDF descargado.", "ok");
        } catch (err) {
          toast?.(err.message, "err");
        }
      });
    });
    root.querySelectorAll(".msg-dl-fac").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await downloadFile(`/facturas/${b.dataset.id}/estado-cuenta.pdf`, `Estado_Cuenta_${b.dataset.id}.pdf`);
          toast?.("Estado de cuenta PDF descargado.", "ok");
        } catch (err) {
          toast?.(err.message, "err");
        }
      });
    });

    root.querySelectorAll(".copy-json-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        const payload = res.items[Number(b.dataset.idx)]?.payload_json || "";
        try {
          await navigator.clipboard.writeText(payload);
          toast?.("Payload JSON copiado al portapapeles.", "ok");
        } catch {
          toast?.("No se pudo copiar automáticamente.", "err");
        }
      });
    });
  }

  await load();
}

// --- 6B. Mi Perfil (Portal del Cliente) ---
export async function renderPerfil(root, user, { toast }) {
  const data = await apiRequest("/auth/perfil");
  const u = data.usuario;
  const c = data.cliente;

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Mi Perfil y Seguridad</div>
          <div class="muted">Consulta tus datos registrados y actualiza tu información de contacto o contraseña</div>
        </div>
        ${c ? `<span class="badge ${c.categoria_riesgo === "Critico" ? "badge-red" : c.categoria_riesgo === "Observado" ? "badge-amber" : "badge-green"}">Riesgo: ${esc(c.categoria_riesgo)}</span>` : ""}
      </div>
      <form id="perfil-form">
        <div class="form-grid">
          <div class="form-group">
            <label>Nombre completo / Razón social</label>
            <input type="text" value="${esc(u.nombre_completo)}" readonly style="background:var(--surface-alt);" />
          </div>
          <div class="form-group">
            <label>Correo electrónico</label>
            <input type="email" value="${esc(u.email)}" readonly style="background:var(--surface-alt);" />
          </div>
          ${
            c
              ? `<div class="form-group">
                  <label>${esc(c.tipo_documento)}</label>
                  <input type="text" value="${esc(c.documento)}" readonly style="background:var(--surface-alt);" />
                </div>
                <div class="form-group">
                  <label>Celular (máx. 9 dígitos)</label>
                  <input type="tel" name="telefono" id="perf-tel" maxlength="9" inputmode="numeric" value="${esc(c.telefono || "")}" placeholder="Ej. 987654321" />
                </div>
                <div class="form-group full">
                  <label>Dirección</label>
                  <input type="text" name="direccion" value="${esc(c.direccion || "")}" placeholder="Tu dirección actual" />
                </div>`
              : ""
          }
          <div class="form-group full">
            <label>Nueva contraseña (opcional — dejar vacío para mantener la actual)</label>
            <input type="password" name="password" minlength="6" placeholder="Mínimo 6 caracteres" />
          </div>
        </div>
        <button type="submit" class="btn btn-primary">Guardar Cambios</button>
      </form>
    </div>
  `;

  const telEl = root.querySelector("#perf-tel");
  if (telEl) {
    telEl.addEventListener("input", () => {
      telEl.value = telEl.value.replace(/\D/g, "").slice(0, 9);
    });
  }
  root.querySelector("#perfil-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await apiRequest("/auth/perfil", {
        method: "PUT",
        body: {
          telefono: f.telefono ? f.telefono.value.trim() : undefined,
          direccion: f.direccion ? f.direccion.value.trim() : undefined,
          password: f.password.value.trim(),
        },
      });
      toast("Perfil actualizado correctamente.", "ok");
      renderPerfil(root, user, { toast });
    } catch (err) {
      toast(err.message, "err");
    }
  });
}

// --- 6B. Centro Documental y Trazabilidad QA (Para Sustentación del Curso) ---
export async function renderDocumentacion(root) {
  const health = await apiRequest("/health").catch(() => ({ ok: false, version: "1.5.0" }));

  const rtmRows = [
    ["R-01", "Registro de clientes y usuarios", "Alta de clientes y registro web", "CP-01, CP-04, CP-16", "Implementado"],
    ["R-02", "Validación de datos y seguridad", "DNI/RUC único, Bcrypt, formatos", "CP-04, CP-05", "Implementado"],
    ["R-03", "Registro y clasificación de facturas", "Facturas por cobrar + colores", "CP-06", "Implementado"],
    ["R-04", "Notificación y contacto cobradores", "Cola urgente + recordatorios", "CP-09", "Implementado"],
    ["R-05", "Función de pagos y abonos", "Pago total/parcial + recibo PDF", "CP-07, CP-08", "Implementado"],
    ["R-06", "Validación y confirmación vía correo", "Correo Cliente + Jefe + registros", "CP-08, CP-10", "Implementado"],
    ["R-07", "Roles RBAC y recuperación de clave", "4 roles + recuperar clave en 2 pasos", "CP-02, CP-03, CP-11", "Implementado"],
    ["R-08", "Búsqueda rápida por DNI/RUC", "Filtros clientes/facturas/pagos", "CP-05, SC-001", "Implementado"],
    ["R-09", "Indicadores y exportación", "Gráficos + Excel (.xlsx) + PDF", "CP-12, SC-002", "Implementado"],
    ["R-10", "Auditoría, marca, formateo y ajustes", "Logs + config SMTP + marca + formateo", "CP-10, CP-13..17", "Implementado"],
  ];

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Requisitos del Curso y Trazabilidad (IESTP "4 de Junio de 1821")</div>
          <div class="muted">Sincronización entre el sistema, la matriz de requisitos, pruebas QA y carpeta docs/ — Versión ${esc(health.version || "1.5.0")}</div>
        </div>
        <div class="flex-gap">
          <span class="badge ${health.ok ? "badge-green" : "badge-red"}">${health.ok ? "Sistema Activo • HTTP 200" : "Sistema Offline"}</span>
          <a href="/api/v1/openapi.json" target="_blank" class="btn btn-primary btn-sm">OpenAPI 3.0 JSON</a>
        </div>
      </div>

      <div class="doc-grid">
        <div class="doc-tile">
          <strong>Arquitectura 3 Capas (IEEE 1016)</strong>
          <p class="muted" style="margin-top:0.3rem;">1. Pantalla Web (HTML/CSS/JS)<br>2. Servidor y Reglas en Python (/api/v1)<br>3. Base de datos SQLite (+ scripts MySQL y SQL Server)</p>
        </div>
        <div class="doc-tile">
          <strong>Estándares del Curso</strong>
          <p class="muted" style="margin-top:0.3rem;">ISO/IEC/IEEE 29148 (Requisitos)<br>ISO/IEC 25010 (Calidad)<br>ISO/IEC/IEEE 29119 (Pruebas QA)</p>
        </div>
        <div class="doc-tile">
          <strong>Historial de Versiones</strong>
          <p class="muted" style="margin-top:0.3rem;">v1.0.0 Base → v1.1.0–1.4.0 Mejoras QA → <strong>v1.5.0 Marca, 2 pasos y Formateo</strong></p>
        </div>
      </div>

      <div class="card-title" style="margin-bottom:0.6rem;">Matriz de Trazabilidad de Requisitos (RTM: R-01 a R-10)</div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Ítem</th>
              <th>Requisito</th>
              <th>Módulo / Implementación</th>
              <th>Casos de Prueba</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            ${rtmRows
              .map(
                ([id, req, mod, cp, st]) => `
              <tr>
                <td><strong>${id}</strong></td>
                <td>${esc(req)}</td>
                <td>${esc(mod)}</td>
                <td><span class="badge badge-blue">${esc(cp)}</span></td>
                <td><span class="badge badge-green">${esc(st)}</span></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// --- 7. Reportes y Auditoría ---
export async function renderReportes(root, user, { toast }) {
  const puedeAuditar = ["admin", "jefe_cobranza"].includes(user.rol);
  let logs = [];
  if (puedeAuditar) {
    const res = await apiRequest("/auditoria");
    logs = res.items;
  }

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Reportes en Excel y PDF</div>
          <div class="muted">Descarga tus listas reales en Excel (.xlsx) o PDF listas para imprimir o presentar</div>
        </div>
      </div>
      <div class="flex-gap">
        <button class="btn btn-emerald" id="dl-excel-btn">${ICONS.download} Descargar Reporte Excel (.xlsx)</button>
        <button class="btn btn-primary" id="dl-pdf-btn">${ICONS.download} Descargar Reporte Ejecutivo (.pdf)</button>
      </div>
    </div>

    ${
      puedeAuditar
        ? `
      <div class="card">
        <div class="card-header">
          <div class="card-title">Historial de Actividad (Auditoría)</div>
          <span class="muted">Últimos ${logs.length} movimientos registrados</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Usuario</th>
                <th>Acción</th>
                <th>Entidad</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              ${logs
                .map(
                  (l) => `
                <tr>
                  <td class="nowrap">${esc(String(l.fecha || "").replace("T", " ").slice(0, 16))}</td>
                  <td>${esc(l.usuario_nombre)} <span class="badge badge-gray">${esc(l.usuario_rol)}</span></td>
                  <td><strong>${esc(l.accion)}</strong></td>
                  <td>${esc(l.entidad)} #${esc(l.id_entidad ?? "-")}</td>
                  <td>${esc(l.detalle)}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>`
        : ""
    }
  `;

  root.querySelector("#dl-excel-btn").addEventListener("click", async () => {
    try {
      await downloadFile("/reportes/excel", "reporte_cobranzas.xlsx");
      toast("Archivo Excel descargado.", "ok");
    } catch (err) {
      toast(err.message, "err");
    }
  });

  root.querySelector("#dl-pdf-btn").addEventListener("click", async () => {
    try {
      await downloadFile("/reportes/pdf", "reporte_ejecutivo_cobranzas.pdf");
      toast("Reporte PDF descargado.", "ok");
    } catch (err) {
      toast(err.message, "err");
    }
  });
}

// --- 8. Usuarios y Configuración ---
export async function renderConfiguracion(root, user, { openModal, closeModal, openConfirmModal, onEmpresaUpdated, onHardReset, toast }) {
  const [usersRes, cfgRes] = await Promise.all([apiRequest("/usuarios"), apiRequest("/configuracion")]);
  const cfg = cfgRes.config;
  const esAdmin = user.rol === "admin";

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Usuarios y Permisos</div>
          <div class="muted">Crea cuentas para trabajadores o clientes y controla quién puede entrar al sistema</div>
        </div>
        <button class="btn btn-primary" id="new-usr-btn">+ Nuevo Usuario</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Correo</th>
              <th>Rol</th>
              <th>Estado</th>
              <th class="text-right">Acción</th>
            </tr>
          </thead>
          <tbody>
            ${usersRes.items
              .map(
                (u) => `
              <tr>
                <td><strong>${esc(u.nombre_completo)}</strong></td>
                <td>${esc(u.email)}</td>
                <td><span class="badge badge-blue">${esc(rolLabel(u.rol))}</span></td>
                <td><span class="badge ${u.activo ? "badge-green" : "badge-red"}">${u.activo ? "Activo" : "Inactivo"}</span></td>
                <td class="text-right">
                  <div class="actions-row">
                    ${esAdmin ? `<button class="btn btn-outline btn-sm edit-usr-btn" data-id="${u.id_usuario}">Editar</button>` : ""}
                    <button class="btn btn-outline btn-sm toggle-usr-btn" data-id="${u.id_usuario}" data-next="${u.activo ? 0 : 1}">
                      ${u.activo ? "Desactivar" : "Activar"}
                    </button>
                  </div>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Personalizar Tu Sistema y Empresa</div>
          <div class="muted">${esAdmin ? "Cambia aquí el nombre de tu sistema, textos de portada, datos de empresa y mora" : "Solo lectura (requiere rol Administrador para guardar)"}</div>
        </div>
        <span class="badge badge-gray">Versión ${esc(cfg.version_sistema)}</span>
      </div>
      ${
        esAdmin
          ? ""
          : `<div style="background:var(--amber-soft); color:#92400e; padding:0.65rem 0.85rem; border-radius:8px; font-size:0.84rem; margin-bottom:0.85rem;">
               <strong>Modo solo lectura:</strong> iniciaste sesión como <strong>${esc(rolLabel(user.rol))}</strong>. El botón <em>Guardar Configuración</em> solo aparece si entras como <strong>Administrador</strong> (<code>admin@cobranzajaen.pe</code>).
             </div>`
      }
      <form id="cfg-form">
        <div class="form-grid">
          <div class="form-group">
            <label>Nombre del Sistema / Marca</label>
            <input type="text" name="nombre_sistema" value="${esc(cfg.nombre_sistema || "CobranzaPro")}" ${esAdmin ? "" : "disabled"} required />
          </div>
          <div class="form-group">
            <label>Título Principal en Login</label>
            <input type="text" name="titulo_hero" value="${esc(cfg.titulo_hero || "Gestión de Cobranzas y Pagos")}" ${esAdmin ? "" : "disabled"} required />
          </div>
          <div class="form-group full">
            <label>Descripción de Portada en Login</label>
            <input type="text" name="descripcion_hero" value="${esc(cfg.descripcion_hero || "")}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>Nombre de la Empresa</label>
            <input type="text" name="nombre_empresa" value="${esc(cfg.nombre_empresa)}" ${esAdmin ? "" : "disabled"} required />
          </div>
          <div class="form-group">
            <label>RUC (11 dígitos)</label>
            <input type="text" name="ruc_empresa" value="${esc(cfg.ruc_empresa)}" ${esAdmin ? "" : "disabled"} required />
          </div>
          <div class="form-group">
            <label>Dirección</label>
            <input type="text" name="direccion" value="${esc(cfg.direccion)}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>Teléfono</label>
            <input type="text" name="telefono" value="${esc(cfg.telefono)}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>Correo Área de Cobranzas</label>
            <input type="email" name="email_cobranza" value="${esc(cfg.email_cobranza)}" ${esAdmin ? "" : "disabled"} required />
          </div>
          <div class="form-group">
            <label>Correo Jefe de Cobranzas (Recibe copias de pago)</label>
            <input type="email" name="email_jefe_cobranza" value="${esc(cfg.email_jefe_cobranza)}" ${esAdmin ? "" : "disabled"} required />
          </div>
          <div class="form-group">
            <label>Mora diaria estimada (%)</label>
            <input type="number" step="0.01" min="0" max="10" name="mora_diaria_pct" value="${esc(cfg.mora_diaria_pct)}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>Días previos alerta "Por vencer"</label>
            <input type="number" min="0" max="90" name="dias_alerta_por_vencer" value="${esc(cfg.dias_alerta_por_vencer)}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>Apariencia de la Interfaz</label>
            <select id="cfg-theme-select">
              <option value="auto" ${(localStorage.getItem("theme_mode") || "auto") === "auto" ? "selected" : ""}>Automático (según sistema)</option>
              <option value="light" ${localStorage.getItem("theme_mode") === "light" ? "selected" : ""}>Modo Claro</option>
              <option value="dark" ${localStorage.getItem("theme_mode") === "dark" ? "selected" : ""}>Modo Oscuro</option>
            </select>
          </div>
          <div class="form-group">
            <label>Logotipo de la Empresa (PNG/JPG)</label>
            <div class="flex-gap">
              <input type="file" id="cfg-logo-file" accept="image/png,image/jpeg,image/webp" ${esAdmin ? "" : "disabled"} style="flex:1;" />
              ${esAdmin && cfg.logo_url ? `<button type="button" class="btn btn-outline btn-sm" id="cfg-logo-clear">Quitar</button>` : ""}
            </div>
            <input type="hidden" name="logo_url" id="cfg-logo-url" value="${esc(cfg.logo_url || "")}" />
            <div id="cfg-logo-preview" style="margin-top:0.35rem;">
              ${cfg.logo_url ? `<img src="${esc(cfg.logo_url)}" alt="Logo" style="height:36px; border-radius:8px; border:1px solid var(--border);" />` : `<span class="muted" style="font-size:0.76rem;">Usa las iniciales si no subes imagen.</span>`}
            </div>
          </div>
        </div>

        <div class="card" style="box-shadow:none; background:var(--surface-alt); border:1px solid var(--border); margin:0.75rem 0;">
          <div class="card-title" style="font-size:0.95rem; margin-bottom:0.5rem;">Configuración de WhatsApp (Cobranzas)</div>
          <div class="form-grid">
            <div class="form-group">
              <label>Número WhatsApp Oficial (con código país, ej. 51948307099)</label>
              <input type="text" name="whatsapp_numero" value="${esc(cfg.whatsapp_numero || "51948307099")}" placeholder="51948307099" ${esAdmin ? "" : "disabled"} />
            </div>
            <div class="form-group">
              <label>WhatsApp Business API URL (opcional)</label>
              <input type="text" name="whatsapp_api_url" value="${esc(cfg.whatsapp_api_url || "")}" placeholder="https://graph.facebook.com/v20.0/.../messages" ${esAdmin ? "" : "disabled"} />
            </div>
            <div class="form-group full">
              <label>WhatsApp Business Token (opcional, dejar vacío para mantener)</label>
              <input type="password" name="whatsapp_api_token" placeholder="••••••••" ${esAdmin ? "" : "disabled"} />
            </div>
          </div>
        </div>

        <div class="form-group" style="margin-top:0.5rem;">
          <div class="flex-gap" style="justify-content:space-between; align-items:center; flex-wrap:wrap;">
            <label style="display:flex; align-items:center; gap:0.5rem;">
              <input type="checkbox" name="smtp_habilitado" id="cfg-smtp-chk" style="width:auto;" ${cfg.smtp_habilitado ? "checked" : ""} ${esAdmin ? "" : "disabled"} />
              Habilitar envío SMTP real (si se desmarca, usa Bandeja Simulada Auditada sin depender de internet)
            </label>
            ${
              esAdmin
                ? `<button type="button" class="btn btn-outline btn-sm" id="btn-preset-gmail">Usar datos de Gmail</button>`
                : ""
            }
          </div>
          <div class="muted" style="font-size:0.78rem; margin-top:0.25rem;">Para Gmail usa una <strong>Contraseña de aplicación</strong> de 16 caracteres (Cuenta Google → Seguridad → Verificación en 2 pasos).</div>
        </div>

        <div class="form-grid">
          <div class="form-group">
            <label>SMTP Host</label>
            <input type="text" name="smtp_host" value="${esc(cfg.smtp_host || "")}" placeholder="smtp.gmail.com" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>SMTP Puerto</label>
            <input type="number" name="smtp_port" value="${esc(cfg.smtp_port || 587)}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>SMTP Usuario</label>
            <input type="text" name="smtp_user" value="${esc(cfg.smtp_user || "")}" ${esAdmin ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>SMTP App Password (dejar vacío para mantener)</label>
            <input type="password" name="smtp_password" placeholder="••••••••" ${esAdmin ? "" : "disabled"} />
          </div>
        </div>

        ${esAdmin ? `<button type="submit" class="btn btn-primary">Guardar Configuración</button>` : ""}
      </form>
    </div>

    ${
      esAdmin
        ? `
      <div class="card" style="border-color:#fecdd3; background:#fffafb;">
        <div class="card-header">
          <div>
            <div class="card-title" style="color:var(--rose);">Zona de Pruebas / Formatear Base de Datos</div>
            <div class="muted">Útil después de hacer pruebas o travesuras: vacía todos los registros o restaura los datos iniciales</div>
          </div>
        </div>
        <div class="flex-gap">
          <button type="button" class="btn btn-danger" id="btn-vaciar-bd">Formatear Todo (Dejar en Blanco)</button>
          <button type="button" class="btn btn-outline" id="btn-restaurar-bd">Restaurar Datos de Ejemplo</button>
        </div>
      </div>`
        : ""
    }
  `;

  root.querySelectorAll(".toggle-usr-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      try {
        await apiRequest(`/usuarios/${b.dataset.id}/estado`, {
          method: "PATCH",
          body: { activo: Number(b.dataset.next) },
        });
        toast("Estado del usuario actualizado.", "ok");
        renderConfiguracion(root, user, { openModal, closeModal, openConfirmModal, onEmpresaUpdated, onHardReset, toast });
      } catch (err) {
        toast(err.message, "err");
      }
    });
  });

  root.querySelectorAll(".edit-usr-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const u = usersRes.items.find((x) => x.id_usuario === Number(b.dataset.id));
      if (!u) return;
      openModal(
        `Editar Usuario — ${u.nombre_completo}`,
        `
        <form id="edit-usr-form">
          <div class="form-group">
            <label>Nombre completo</label>
            <input type="text" name="nombre_completo" value="${esc(u.nombre_completo)}" required />
          </div>
          <div class="form-group">
            <label>Correo electrónico</label>
            <input type="email" name="email" value="${esc(u.email)}" required />
          </div>
          <div class="form-grid">
            <div class="form-group">
              <label>Rol</label>
              <select name="rol">
                <option value="admin" ${u.rol === "admin" ? "selected" : ""}>Administrador</option>
                <option value="jefe_cobranza" ${u.rol === "jefe_cobranza" ? "selected" : ""}>Jefe de Cobranza</option>
                <option value="cobrador" ${u.rol === "cobrador" ? "selected" : ""}>Cobrador</option>
                <option value="cliente" ${u.rol === "cliente" ? "selected" : ""}>Cliente</option>
              </select>
            </div>
            <div class="form-group">
              <label>Nueva contraseña (opcional)</label>
              <input type="password" name="password" placeholder="Dejar vacío para mantener" minlength="6" />
            </div>
          </div>
          <div class="flex-gap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-outline" id="cancel-edit-usr">Cancelar</button>
            <button type="submit" class="btn btn-primary">Guardar Cambios</button>
          </div>
        </form>
      `
      );
      document.querySelector("#cancel-edit-usr").addEventListener("click", closeModal);
      document.querySelector("#edit-usr-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = Object.fromEntries(new FormData(e.target).entries());
        try {
          const res = await apiRequest(`/usuarios/${u.id_usuario}`, { method: "PUT", body: fd });
          if (u.id_usuario === user.id_usuario && res.item?.nombre_completo) {
            user.nombre_completo = res.item.nombre_completo;
            const sbName = document.querySelector("#sidebar-user-name");
            if (sbName) sbName.textContent = res.item.nombre_completo;
          }
          toast("Usuario actualizado.", "ok");
          closeModal();
          renderConfiguracion(root, user, { openModal, closeModal, openConfirmModal, onEmpresaUpdated, onHardReset, toast });
        } catch (err) {
          toast(err.message, "err");
        }
      });
    });
  });

  root.querySelector("#new-usr-btn").addEventListener("click", () => {
    openModal(
      "Crear Nuevo Usuario del Sistema",
      `
      <form id="usr-form">
        <div class="form-group">
          <label>Nombre completo</label>
          <input type="text" name="nombre_completo" required />
        </div>
        <div class="form-group">
          <label>Correo electrónico</label>
          <input type="email" name="email" required />
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Rol</label>
            <select name="rol">
              <option value="cobrador">Cobrador</option>
              <option value="jefe_cobranza">Jefe de Cobranza</option>
              <option value="admin">Administrador</option>
              <option value="cliente">Cliente</option>
            </select>
          </div>
          <div class="form-group">
            <label>Contraseña</label>
            <input type="password" name="password" minlength="6" required />
          </div>
        </div>
        <div class="flex-gap" style="justify-content:flex-end;">
          <button type="button" class="btn btn-outline" id="cancel-usr">Cancelar</button>
          <button type="submit" class="btn btn-primary">Crear Usuario</button>
        </div>
      </form>
    `
    );
    document.querySelector("#cancel-usr").addEventListener("click", closeModal);
    const form = document.querySelector("#usr-form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiRequest("/usuarios", {
          method: "POST",
          body: {
            nombre_completo: form.nombre_completo.value.trim(),
            email: form.email.value.trim(),
            rol: form.rol.value,
            password: form.password.value,
          },
        });
        toast("Usuario creado correctamente.", "ok");
        closeModal();
        renderConfiguracion(root, user, { openModal, closeModal, openConfirmModal, onEmpresaUpdated, onHardReset, toast });
      } catch (err) {
        toast(err.message, "err");
      }
    });
  });

  if (esAdmin) {
    const form = root.querySelector("#cfg-form");
    root.querySelector("#cfg-theme-select")?.addEventListener("change", (e) => {
      const mode = e.target.value;
      localStorage.setItem("theme_mode", mode);
      const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      document.documentElement.setAttribute("data-theme", mode === "auto" ? (prefersDark ? "dark" : "light") : mode);
      toast("Apariencia actualizada.", "ok");
    });
    root.querySelector("#cfg-logo-clear")?.addEventListener("click", () => {
      form.querySelector("#cfg-logo-url").value = "";
      form.querySelector("#cfg-logo-preview").innerHTML = `<span class="muted" style="font-size:0.76rem;">Logo quitado (guarda para aplicar).</span>`;
    });
    root.querySelector("#cfg-logo-file")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 160;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL("image/png");
          form.querySelector("#cfg-logo-url").value = dataUrl;
          form.querySelector("#cfg-logo-preview").innerHTML = `<img src="${dataUrl}" alt="Preview" style="height:36px; border-radius:8px; border:1px solid var(--border);" />`;
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
    root.querySelector("#btn-preset-gmail")?.addEventListener("click", () => {
      form.smtp_habilitado.checked = true;
      form.smtp_host.value = "smtp.gmail.com";
      form.smtp_port.value = "587";
      form.smtp_user.focus();
      toast("Plantilla Gmail cargada. Ingresa tu correo y Contraseña de aplicación.", "ok");
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiRequest("/configuracion", {
          method: "PUT",
          body: {
            nombre_sistema: form.nombre_sistema.value.trim(),
            titulo_hero: form.titulo_hero.value.trim(),
            descripcion_hero: form.descripcion_hero.value.trim(),
            nombre_empresa: form.nombre_empresa.value.trim(),
            ruc_empresa: form.ruc_empresa.value.trim(),
            direccion: form.direccion.value.trim(),
            telefono: form.telefono.value.trim(),
            email_cobranza: form.email_cobranza.value.trim(),
            email_jefe_cobranza: form.email_jefe_cobranza.value.trim(),
            mora_diaria_pct: Number(form.mora_diaria_pct.value),
            dias_alerta_por_vencer: Number(form.dias_alerta_por_vencer.value),
            smtp_habilitado: form.smtp_habilitado.checked,
            smtp_host: form.smtp_host.value.trim(),
            smtp_port: Number(form.smtp_port.value),
            smtp_user: form.smtp_user.value.trim(),
            smtp_password: form.smtp_password.value,
            whatsapp_numero: form.whatsapp_numero.value.trim(),
            whatsapp_api_url: form.whatsapp_api_url.value.trim(),
            whatsapp_api_token: form.whatsapp_api_token.value,
            logo_url: form.logo_url.value,
          },
        });
        toast("Configuración de empresa guardada.", "ok");
        onEmpresaUpdated(res.config);
      } catch (err) {
        toast(err.message, "err");
      }
    });

    root.querySelector("#btn-vaciar-bd")?.addEventListener("click", () => {
      openConfirmModal(
        "Formatear Base de Datos (Dejar en Blanco)",
        "Se eliminarán TODOS los clientes, facturas, pagos, gestiones, notificaciones y demás usuarios. Solo se conservará tu cuenta actual de Administrador. ¿Deseas continuar?",
        async () => {
          const res = await apiRequest("/sistema/formatear", { method: "POST", body: { modo: "vaciar" } });
          toast(res.mensaje, "ok");
          renderConfiguracion(root, user, { openModal, closeModal, openConfirmModal, onEmpresaUpdated, onHardReset, toast });
        },
        "Sí, formatear todo"
      );
    });

    root.querySelector("#btn-restaurar-bd")?.addEventListener("click", () => {
      openConfirmModal(
        "Restaurar Datos de Ejemplo",
        "Se borrarán tus cambios actuales y se volverán a cargar los clientes, facturas y usuarios iniciales de demostración (se cerrará tu sesión actual). ¿Continuar?",
        async () => {
          const res = await apiRequest("/sistema/formatear", { method: "POST", body: { modo: "restaurar_demo" } });
          toast(res.mensaje, "ok");
          onHardReset?.();
        },
        "Sí, restaurar ejemplo"
      );
    });
  }
}
