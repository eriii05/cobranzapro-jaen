import { apiRequest, esc, money } from "./api.js";

const KB_STORAGE_KEY = "cobrin_kb_v1";

const MASCOT_SVG = `
  <svg width="24" height="24" viewBox="0 0 36 36" fill="none" aria-hidden="true">
    <rect x="6" y="10" width="24" height="20" rx="8" fill="#2563EB"/>
    <rect x="9" y="14" width="18" height="10" rx="4" fill="#EFF6FF"/>
    <circle cx="14" cy="19" r="2.1" fill="#1D4ED8"/>
    <circle cx="22" cy="19" r="2.1" fill="#1D4ED8"/>
    <path d="M15 26.5c1.8 1.2 4.2 1.2 6 0" stroke="#93C5FD" stroke-width="2" stroke-linecap="round"/>
    <line x1="18" y1="5" x2="18" y2="10" stroke="#2563EB" stroke-width="2.4" stroke-linecap="round"/>
    <circle cx="18" cy="4.5" r="2.5" fill="#10B981"/>
  </svg>
`;

function norm(txt) {
  return String(txt || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function loadCustomKB() {
  try {
    const raw = localStorage.getItem(KB_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCustomKB(items) {
  localStorage.setItem(KB_STORAGE_KEY, JSON.stringify(items));
}

function findLearnedMatch(queryNorm, kb) {
  let best = null;
  let bestScore = 0;
  const qWords = queryNorm.split(/\s+/).filter((w) => w.length >= 3);
  for (const item of kb) {
    const pNorm = norm(item.pattern);
    if (!pNorm) continue;
    if (queryNorm.includes(pNorm) || pNorm.includes(queryNorm)) {
      return item;
    }
    const pWords = pNorm.split(/\s+/).filter((w) => w.length >= 3);
    const hits = qWords.filter((w) => pWords.includes(w)).length;
    if (hits > bestScore && hits >= 2) {
      bestScore = hits;
      best = item;
    }
  }
  return best;
}

async function resolveAssistantReply(question, user) {
  const q = norm(question);
  const esCliente = user.rol === "cliente";

  // 1. Comando explícito de aprendizaje: "aprende: pregunta => respuesta"
  const teachMatch = question.match(/^aprende\s*:\s*(.+?)\s*=>\s*(.+)$/is);
  if (teachMatch) {
    const pattern = teachMatch[1].trim();
    const answer = teachMatch[2].trim();
    const kb = loadCustomKB();
    kb.unshift({ pattern, answer, createdAt: new Date().toISOString() });
    saveCustomKB(kb);
    return {
      text: `¡Listo! Guardé en mi memoria:\n• Cuando pregunten por: "${pattern}"\n• Responderé: "${answer}"\n\n(Ya tengo ${kb.length} conocimiento(s) aprendido(s)).`,
    };
  }

  // 2. Revisar conocimiento aprendido por el usuario
  const kb = loadCustomKB();
  const learned = findLearnedMatch(q, kb);
  if (learned) {
    return { text: `${learned.answer}\n\n_(Respuesta de mi memoria aprendida)_` };
  }

  // 3. Saludos
  if (/^(hola|buenas|hey|que tal|saludos|hi)\b/.test(q)) {
    return {
      text: `¡Hola ${user.nombre_completo.split(" ")[0]}! Soy **Cobrín**, tu asistente del sistema.\nPuedo darte cifras reales de cartera, guiarte paso a paso o aprender nuevas respuestas con \`aprende: pregunta => respuesta\`.`,
    };
  }

  // 4. Consultas en vivo: resumen / cuánto debo / cuánto falta cobrar
  if (/(cuanto|resumen|total|debo|cobrar|recaudado|cartera|kpi|saldo)/.test(q)) {
    try {
      const dash = await apiRequest("/dashboard");
      const k = dash.kpis;
      if (esCliente) {
        return {
          text: `Aquí está tu resumen en vivo:\n• **Lo que debes:** ${money(k.total_por_cobrar)}\n• **Lo que ya pagaste:** ${money(k.total_recaudado)}\n• **Deudas atrasadas:** ${money(k.total_vencido)} (${k.facturas_criticas_o_vencidas} factura(s))`,
          action: { label: "Ver Mis Facturas", page: "facturas" },
        };
      }
      return {
        text: `Resumen en tiempo real:\n• **Falta cobrar:** ${money(k.total_por_cobrar)}\n• **Total cobrado:** ${money(k.total_recaudado)} (${k.tasa_recuperacion}% de recuperación)\n• **Deudas atrasadas:** ${money(k.total_vencido)} (${k.facturas_criticas_o_vencidas} factura(s) vencidas/críticas)\n• **Clientes activos:** ${k.total_clientes}`,
        action: { label: "Ir a Inicio", page: "dashboard" },
      };
    } catch {
      return { text: "No pude consultar el resumen en este momento. Intenta recargar la página." };
    }
  }

  // 5. Consultas en vivo: vencidas / morosos / a quién cobrar hoy
  if (/(vencid|atrasad|mora|moros|hoy|urgente|pendiente|quien)/.test(q) && !/como/.test(q)) {
    try {
      const res = await apiRequest("/facturas");
      const vencidas = res.items.filter((f) => ["Vencida", "Crítica", "Por vencer"].includes(f.clasificacion));
      if (vencidas.length === 0) {
        return { text: "¡Buenas noticias! No hay facturas vencidas ni por vencer en este momento." };
      }
      const top = vencidas
        .slice(0, 4)
        .map((f) => `• **${f.numero_factura}** — ${f.cliente_nombre}: ${money(f.saldo_pendiente)} (${f.clasificacion})`)
        .join("\n");
      return {
        text: `Encontré **${vencidas.length}** factura(s) prioritaria(s):\n${top}${vencidas.length > 4 ? `\n...y ${vencidas.length - 4} más.` : ""}`,
        action: esCliente ? { label: "Ir a Mis Deudas", page: "facturas" } : { label: "Ir a Seguimiento Cobros", page: "gestiones" },
      };
    } catch {
      return { text: "No pude consultar las facturas ahora mismo." };
    }
  }

  // 6. Guías de uso del sistema
  if (/(cliente|dni|ruc|registrar.*cliente|nuevo cliente)/.test(q)) {
    return {
      text: "Para registrar un cliente:\n1. Ve a **Clientes** → **+ Nuevo Cliente**.\n2. Elige **DNI (8 dígitos)** o **RUC (11 dígitos)** (el sistema valida al instante).\n3. Si marcas **Crear acceso al Portal**, el cliente podrá entrar con su correo y clave inicial `123456`.",
      action: esCliente ? null : { label: "Ir a Clientes", page: "clientes" },
    };
  }

  if (/(factura|credito|critico|riesgo|emision|vencimiento)/.test(q)) {
    return {
      text: "Sobre **Facturas y Deudas**:\n• La fecha de emisión es siempre **hoy** y el vencimiento admite hasta **180 días** (tienes botones rápidos `+15d`, `+30d`, `+60d`, `+90d`).\n• Monto máximo por factura: **S/ 1,000,000.00**.\n• Si un cliente está en riesgo **Crítico**, el sistema bloquea nuevos créditos hasta regularizar su historial.",
      action: { label: "Ir a Facturas", page: "facturas" },
    };
  }

  if (/(pago|abono|pagar|pdf|recibo|constancia|yape|plin)/.test(q)) {
    return {
      text: "Para registrar un pago o abono:\n1. En **Facturas y Deudas** o **Pagos y Recibos PDF**, presiona **Pagar**.\n2. Ingresa el monto total o un abono parcial (nunca mayor al saldo).\n3. Al confirmar, se genera el **recibo PDF** y se envía correo automático.",
      action: { label: "Ir a Pagos y PDF", page: "pagos" },
    };
  }

  if (/(whatsapp|correo|gmail|mensaje|recordatorio|smtp)/.test(q)) {
    return {
      text: "Canales de contacto:\n• **WhatsApp:** En **Seguimiento Cobros**, el botón verde **WhatsApp** abre chat directo con el mensaje de deuda prellenado.\n• **Gmail:** Los avisos salen vía nuestro puente **Google Apps Script** y puedes ver tus últimos correos en vivo en **Bandeja de Correos**.",
      action: esCliente ? { label: "Ir a Mis Correos", page: "notificaciones" } : { label: "Ir a Seguimiento", page: "gestiones" },
    };
  }

  if (/(reporte|excel|exportar|xlsx)/.test(q)) {
    return {
      text: "Puedes descargar reportes gerenciales en **Excel (.xlsx)** o **PDF** desde la sección **Reportes Excel / PDF**.",
      action: esCliente ? null : { label: "Ir a Reportes", page: "reportes" },
    };
  }

  if (/(memoria|aprend|olvida|borrar.*conocimiento)/.test(q)) {
    return {
      text: `Actualmente tengo **${kb.length}** conocimiento(s) personalizado(s) guardado(s).\nPuedes enseñarme cualquier cosa escribiendo:\n\`aprende: horario => Atendemos de lunes a sábado de 8am a 6pm\``,
    };
  }

  // 7. No encontrado -> ofrecer enseñar
  return {
    unknownFor: question.trim(),
    text: `Aún no tengo una respuesta específica para *"${question.trim()}"*.\n¿Quieres enseñármela para recordarla siempre? Usa el botón de abajo o escribe \`aprende: palabra clave => tu respuesta\`.`,
  };
}

export function mountAssistant(containerEl, getUser, navigate) {
  const existing = document.querySelector("#cobrin-drawer");
  if (existing) existing.remove();

  const drawer = document.createElement("aside");
  drawer.id = "cobrin-drawer";
  drawer.className = "cobrin-drawer";
  drawer.innerHTML = `
    <div class="cobrin-header">
      <div class="flex-gap" style="align-items:center;">
        <div class="cobrin-avatar">${MASCOT_SVG}</div>
        <div>
          <div style="font-weight:700; font-size:0.95rem; color:#0f172a;">Cobrín · Asistente IA</div>
          <div class="muted" style="font-size:0.74rem;" id="cobrin-kb-status">Listo para ayudarte</div>
        </div>
      </div>
      <div class="flex-gap">
        <button type="button" class="btn btn-outline btn-sm" id="cobrin-clear-btn" title="Limpiar chat">Limpiar</button>
        <button type="button" class="modal-close" id="cobrin-close-btn" aria-label="Cerrar">×</button>
      </div>
    </div>
    <div class="cobrin-messages" id="cobrin-messages"></div>
    <div class="cobrin-chips" id="cobrin-chips"></div>
    <form class="cobrin-input-row" id="cobrin-form">
      <input type="text" id="cobrin-input" placeholder="Pregúntame algo o usa 'aprende: tema => respuesta'..." autocomplete="off" />
      <button type="submit" class="btn btn-primary btn-sm">Enviar</button>
    </form>
  `;
  document.body.appendChild(drawer);

  const msgBox = drawer.querySelector("#cobrin-messages");
  const chipsBox = drawer.querySelector("#cobrin-chips");
  const kbStatus = drawer.querySelector("#cobrin-kb-status");
  const input = drawer.querySelector("#cobrin-input");
  const form = drawer.querySelector("#cobrin-form");

  const updateKbBadge = () => {
    const count = loadCustomKB().length;
    kbStatus.textContent = count > 0 ? `En línea · ${count} dato(s) aprendido(s)` : "En línea · Conectado al sistema";
  };

  const addMessage = (who, text, extra = {}) => {
    const bubble = document.createElement("div");
    bubble.className = `cobrin-msg ${who === "user" ? "user" : "bot"}`;
    const formatted = esc(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`(.+?)`/g, "<code>$1</code>")
      .replace(/\n/g, "<br>");
    bubble.innerHTML = `<div class="cobrin-bubble">${formatted}</div>`;

    if (extra.action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-outline btn-sm";
      btn.style.marginTop = "0.4rem";
      btn.textContent = extra.action.label;
      btn.addEventListener("click", () => {
        drawer.classList.remove("open");
        navigate(extra.action.page);
      });
      bubble.appendChild(btn);
    }

    if (extra.unknownFor) {
      const teachBtn = document.createElement("button");
      teachBtn.type = "button";
      teachBtn.className = "btn btn-emerald btn-sm";
      teachBtn.style.marginTop = "0.4rem";
      teachBtn.textContent = "+ Enseñar respuesta";
      teachBtn.addEventListener("click", () => {
        input.value = `aprende: ${extra.unknownFor} => `;
        input.focus();
      });
      bubble.appendChild(teachBtn);
    }

    msgBox.appendChild(bubble);
    msgBox.scrollTop = msgBox.scrollHeight;
  };

  const renderChips = () => {
    const user = getUser();
    const chips =
      user?.rol === "cliente"
        ? ["¿Cuánto debo?", "¿Cómo pago?", "¿Tengo deudas vencidas?"]
        : ["¿Cuánto falta cobrar?", "¿A quién cobrar hoy?", "¿Cómo registrar cliente?", "¿Cómo enviar WhatsApp?"];
    chipsBox.innerHTML = chips
      .map((c) => `<button type="button" class="pill-btn cobrin-chip" style="font-size:0.74rem; padding:0.25rem 0.6rem;">${esc(c)}</button>`)
      .join("");
    chipsBox.querySelectorAll(".cobrin-chip").forEach((b) => {
      b.addEventListener("click", () => sendQuestion(b.textContent));
    });
  };

  async function sendQuestion(text) {
    const q = String(text || "").trim();
    if (!q) return;
    addMessage("user", q);
    const reply = await resolveAssistantReply(q, getUser() || { rol: "admin", nombre_completo: "Usuario" });
    updateKbBadge();
    addMessage("bot", reply.text, reply);
  }

  const initGreeting = () => {
    msgBox.innerHTML = "";
    updateKbBadge();
    renderChips();
    const u = getUser();
    const first = (u?.nombre_completo || "usuario").split(" ")[0];
    addMessage(
      "bot",
      `¡Hola **${first}**! Soy **Cobrín**, tu mascota asistente.\nPregúntame sobre saldos, deudas vencidas o cómo usar cualquier módulo. ¡También puedo aprender nuevas respuestas!`
    );
  };

  initGreeting();

  drawer.querySelector("#cobrin-close-btn").addEventListener("click", () => drawer.classList.remove("open"));
  drawer.querySelector("#cobrin-clear-btn").addEventListener("click", initGreeting);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = input.value;
    input.value = "";
    await sendQuestion(val);
  });

  return {
    toggle: () => {
      drawer.classList.toggle("open");
      if (drawer.classList.contains("open")) {
        updateKbBadge();
        renderChips();
        input.focus();
      }
    },
    mascotSvg: MASCOT_SVG,
  };
}
