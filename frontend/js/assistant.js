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

const STOP_WORDS = new Set([
  "quiero", "quisiera", "ver", "informacion", "info", "sobre", "para", "como", "esta",
  "cuanto", "debe", "debo", "deuda", "deudas", "cliente", "clientes", "buscar", "busca",
  "dime", "muestra", "mostrar", "ficha", "datos", "hola", "buenas", "favor", "quien",
  "soy", "tiene", "tengo", "del", "las", "los", "una", "uno", "con", "por", "que",
]);

async function findClientesInQuery(queryNorm) {
  try {
    const res = await apiRequest("/clientes");
    const items = res.items || [];
    const tokens = queryNorm
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    if (tokens.length === 0) return [];

    const scored = [];
    for (const c of items) {
      const hay = norm(`${c.razon_social_o_nombre} ${c.documento} ${c.email}`);
      let hits = 0;
      for (const t of tokens) {
        if (hay.includes(t)) hits += t.length >= 6 ? 2 : 1;
      }
      if (hits > 0) scored.push({ cli: c, hits });
    }
    if (scored.length === 0) return [];
    const maxHits = Math.max(...scored.map((s) => s.hits));
    return scored
      .filter((s) => s.hits >= maxHits)
      .slice(0, 5)
      .map((s) => s.cli);
  } catch {
    return [];
  }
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

  // 3. Saludos simples
  if (/^(hola|buenas|hey|que tal|saludos|hi)\b/.test(q) && q.split(/\s+/).length <= 3) {
    return {
      text: `¡Hola ${user.nombre_completo.split(" ")[0]}! Soy **Cobrín**, tu asistente del sistema.\nPuedo buscar a cualquier cliente (ej. *"ver información de Rosa"*), darte cifras reales, iniciar el **Tour guiado** o aprender con \`aprende: pregunta => respuesta\`.`,
    };
  }

  // 4. Búsqueda directa de uno o varios clientes por nombre o DNI/RUC (solo staff)
  if (!esCliente && !/^(como|tutorial|tour|guia)\b/.test(q)) {
    const matches = await findClientesInQuery(q);
    if (matches.length === 1) {
      const cli = matches[0];
      const deudaTxt = Number(cli.deuda_total || 0) > 0 ? money(cli.deuda_total) : "S/ 0.00 (Sin deuda)";
      return {
        text: `Encontré a **${cli.razon_social_o_nombre}**:\n• **${cli.tipo_documento}:** ${cli.documento}\n• **Riesgo:** ${cli.categoria_riesgo}\n• **Facturas pendientes:** ${cli.facturas_pendientes}\n• **Deuda total:** ${deudaTxt}\n• **Contacto:** ${cli.email}${cli.telefono ? ` · Tel: ${cli.telefono}` : ""}`,
        actions: [
          {
            label: `Ver información de ${cli.razon_social_o_nombre.split(" ")[0]}`,
            page: "clientes",
            openClienteId: cli.id_cliente,
          },
        ],
      };
    }
    if (matches.length > 1) {
      const lista = matches
        .map((c) => `• **${c.razon_social_o_nombre}** (${c.tipo_documento} ${c.documento}) — Deuda: ${money(c.deuda_total || 0)}`)
        .join("\n");
      return {
        text: `Encontré **${matches.length} clientes** que coinciden con tu búsqueda. ¿Cuál quieres abrir?\n${lista}`,
        actions: matches.map((c) => ({
          label: `Ver ${c.razon_social_o_nombre.split(" ").slice(0, 2).join(" ")} (${c.documento})`,
          page: "clientes",
          openClienteId: c.id_cliente,
        })),
      };
    }
  }

  // 5. Consultas en vivo: resumen / cuánto debo / cuánto falta cobrar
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

  // 6. Consultas en vivo: vencidas / morosos / a quién cobrar hoy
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

  // 7. Guías de uso del sistema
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
      text: "Canales de contacto:\n• **WhatsApp:** En **Seguimiento Cobros**, el botón verde **WhatsApp** abre chat directo con el mensaje de deuda prellenado.\n• **Gmail:** Los avisos salen vía **Google Apps Script** y puedes ver tus últimos correos en vivo en **Bandeja de Correos**.",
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

  // 8. No encontrado -> ofrecer enseñar
  return {
    unknownFor: question.trim(),
    text: `Aún no tengo una respuesta específica para *"${question.trim()}"*.\n¿Quieres enseñármela para recordarla siempre? Usa el botón de abajo o escribe \`aprende: palabra clave => tu respuesta\`.`,
  };
}

function getTourSteps(rol) {
  if (rol === "cliente") {
    return [
      {
        page: "dashboard",
        title: "1. Tu Resumen Personal",
        text: "Esta es tu pantalla principal. Aquí ves de forma sencilla cuánto debes en total, cuánto ya pagaste y si tienes alguna factura atrasada. También tienes un botón verde para escribirnos directo por WhatsApp si necesitas ayuda.",
      },
      {
        page: "facturas",
        title: "2. Mis Deudas / Facturas",
        text: "Aquí aparece el listado de todas tus compras o cuotas pendientes con su fecha límite. Si quieres pagar todo o solo una parte (abono), presiona el botón verde 'Pagar' en la fila de tu factura.",
      },
      {
        page: "pagos",
        title: "3. Mis Pagos y Recibos PDF",
        text: "Cada vez que pagas una cuota, aquí queda guardado tu comprobante para siempre. Puedes presionar 'PDF' en cualquier momento para descargar tu constancia oficial.",
      },
      {
        page: "notificaciones",
        title: "4. Mis Correos",
        text: "Aquí puedes revisar todos los avisos y confirmaciones de pago que la empresa te ha enviado a tu correo electrónico.",
      },
    ];
  }
  const steps = [
    {
      page: "dashboard",
      title: "1. Inicio (Resumen del Negocio)",
      text: "Si es tu primer día, empieza aquí: los 4 cuadros de arriba te dicen cuánto dinero falta cobrar, cuánto ya entró, cuánto está atrasado y cuántos clientes tienes. Los gráficos de abajo muestran si la mayoría de tus clientes están al día o en mora.",
    },
    {
      page: "clientes",
      title: "2. Clientes (Tu Cartera)",
      text: "Antes de fiar o emitir una factura, registra aquí al cliente con '+ Nuevo Cliente'. Solo pones su DNI (8 dígitos) o RUC (11 dígitos) y el sistema verifica que no falten números. Puedes buscar por nombre, ordenar por deuda o saltar rápido con las letras A–Z de la derecha.",
    },
    {
      page: "facturas",
      title: "3. Facturas y Deudas por Cobrar",
      text: "Aquí creas las deudas con '+ Nueva Factura'. El sistema no deja emitir créditos a clientes en riesgo Crítico, pone la fecha de hoy automáticamente y te da botones rápidos (+15d, +30d...) para elegir el vencimiento. En cada fila tienes 3 botones ordenados: Pagar, Recordar y Anular.",
    },
    {
      page: "gestiones",
      title: "4. Seguimiento de Cobros (Cobrador)",
      text: "Esta lista muestra automáticamente a los clientes vencidos o por vencer que debes contactar hoy. Puedes anotar si llamaste o visitaste ('Registrar Contacto' con fecha compromiso máx. 30 días), enviarles un correo o abrirles WhatsApp con el mensaje ya escrito.",
    },
    {
      page: "pagos",
      title: "5. Pagos, Abonos y Recibos PDF",
      text: "Cuando un cliente te paga (completo o por partes), lo registras con '+ Registrar Pago / Abono'. El sistema no deja ingresar montos mayores a la deuda, actualiza el saldo al instante y genera un recibo PDF descargable.",
    },
    {
      page: "notificaciones",
      title: "6. Bandeja de Correos + Widget Gmail",
      text: "Arriba ves una vista previa en vivo de tu Gmail conectado (puedes refrescarlo con '↻ Actualizar'), y abajo queda el historial completo de todos los correos que el sistema envió automáticamente al registrar pagos o recordatorios.",
    },
    {
      page: "reportes",
      title: "7. Reportes Excel y PDF",
      text: "Si tu jefe o docente te pide un informe, aquí descargas toda la cartera de cobranzas en un clic: en Excel (.xlsx) para editar en tabla o en PDF ejecutivo listo para imprimir.",
    },
  ];
  if (rol === "admin" || rol === "jefe_cobranza") {
    steps.push({
      page: "configuracion",
      title: "8. Usuarios y Ajustes del Sistema",
      text: "Solo para administradores/jefes: aquí creas cuentas para tu equipo (cobradores, jefes), cambias el nombre o logo de tu empresa, configuras el porcentaje de mora diaria, conectas Gmail y hasta puedes restaurar los datos demo si quieres practicar.",
    });
  }
  return steps;
}

export function mountAssistant(containerEl, getUser, navigate) {
  document.querySelector("#cobrin-drawer")?.remove();
  document.querySelector("#cobrin-dock")?.remove();
  document.querySelector("#cobrin-tour")?.remove();

  // 1. Drawer principal del Chat
  const drawer = document.createElement("aside");
  drawer.id = "cobrin-drawer";
  drawer.className = "cobrin-drawer";
  drawer.innerHTML = `
    <div class="cobrin-header">
      <div class="flex-gap" style="align-items:center;">
        <div class="cobrin-avatar">${MASCOT_SVG}</div>
        <div>
          <div style="font-weight:700; font-size:0.95rem; color:#0f172a;">Cobrín · Asistente IA</div>
          <div class="muted" style="font-size:0.73rem;" id="cobrin-kb-status">En línea</div>
        </div>
      </div>
      <div class="flex-gap" style="gap:0.35rem; flex-wrap:nowrap;">
        <button type="button" class="btn btn-outline btn-sm" id="cobrin-tour-btn" title="Iniciar tutorial paso a paso">Tour</button>
        <button type="button" class="btn btn-outline btn-sm" id="cobrin-clear-btn" title="Limpiar chat">Limpiar</button>
        <button type="button" class="cobrin-icon-btn min" id="cobrin-min-btn" title="Minimizar chat" aria-label="Minimizar">–</button>
        <button type="button" class="cobrin-icon-btn close" id="cobrin-close-btn" title="Cerrar chat" aria-label="Cerrar">×</button>
      </div>
    </div>
    <div class="cobrin-messages" id="cobrin-messages"></div>
    <div class="cobrin-chips" id="cobrin-chips"></div>
    <form class="cobrin-input-row" id="cobrin-form">
      <input type="text" id="cobrin-input" placeholder="Busca un cliente, pregunta algo o 'aprende: ...'" autocomplete="off" />
      <button type="submit" class="btn btn-primary btn-sm">Enviar</button>
    </form>
  `;
  document.body.appendChild(drawer);

  // 2. Burbuja minimizada estilo Facebook Messenger
  const dock = document.createElement("button");
  dock.id = "cobrin-dock";
  dock.type = "button";
  dock.className = "cobrin-dock";
  dock.title = "Restaurar chat con Cobrín IA";
  dock.innerHTML = `
    <span class="cobrin-dock-dot"></span>
    ${MASCOT_SVG}
    <span>Cobrín IA</span>
  `;
  document.body.appendChild(dock);

  // 3. Caja de Tour Interactivo tipo Videojuego
  const tourBox = document.createElement("div");
  tourBox.id = "cobrin-tour";
  tourBox.className = "cobrin-tour-box";
  tourBox.innerHTML = `
    <div class="flex-gap" style="justify-content:space-between; align-items:center; margin-bottom:0.45rem;">
      <div class="flex-gap" style="align-items:center;">
        <div class="cobrin-avatar" style="width:30px; height:30px;">${MASCOT_SVG}</div>
        <strong id="tour-title" style="font-size:0.92rem; color:#0f172a;">Tutorial</strong>
      </div>
      <span class="badge badge-blue" id="tour-counter">1 / 6</span>
    </div>
    <p id="tour-text" style="font-size:0.84rem; color:#334155; line-height:1.45; margin-bottom:0.75rem;"></p>
    <div class="flex-gap" style="justify-content:space-between; align-items:center;">
      <button type="button" class="btn btn-outline btn-sm" id="tour-skip-btn">Saltar (Skip)</button>
      <div class="flex-gap">
        <button type="button" class="btn btn-outline btn-sm" id="tour-prev-btn">← Anterior</button>
        <button type="button" class="btn btn-primary btn-sm" id="tour-next-btn">Siguiente →</button>
      </div>
    </div>
  `;
  document.body.appendChild(tourBox);

  const msgBox = drawer.querySelector("#cobrin-messages");
  const chipsBox = drawer.querySelector("#cobrin-chips");
  const kbStatus = drawer.querySelector("#cobrin-kb-status");
  const input = drawer.querySelector("#cobrin-input");
  const form = drawer.querySelector("#cobrin-form");

  let tourSteps = [];
  let tourIndex = 0;

  const updateKbBadge = () => {
    const count = loadCustomKB().length;
    kbStatus.textContent = count > 0 ? `En línea · ${count} dato(s) aprendido(s)` : "En línea · Conectado al sistema";
  };

  const renderTourStep = () => {
    const step = tourSteps[tourIndex];
    if (!step) return;
    tourBox.querySelector("#tour-title").textContent = step.title;
    tourBox.querySelector("#tour-text").textContent = step.text;
    tourBox.querySelector("#tour-counter").textContent = `${tourIndex + 1} / ${tourSteps.length}`;
    tourBox.querySelector("#tour-prev-btn").disabled = tourIndex === 0;
    tourBox.querySelector("#tour-next-btn").textContent = tourIndex === tourSteps.length - 1 ? "¡Finalizar!" : "Siguiente →";
    navigate(step.page);
  };

  const startTour = () => {
    const u = getUser();
    tourSteps = getTourSteps(u?.rol || "admin");
    tourIndex = 0;
    drawer.classList.remove("open");
    dock.classList.remove("visible");
    tourBox.classList.add("open");
    renderTourStep();
  };

  tourBox.querySelector("#tour-skip-btn").addEventListener("click", () => {
    tourBox.classList.remove("open");
    dock.classList.add("visible");
  });
  tourBox.querySelector("#tour-prev-btn").addEventListener("click", () => {
    if (tourIndex > 0) {
      tourIndex -= 1;
      renderTourStep();
    }
  });
  tourBox.querySelector("#tour-next-btn").addEventListener("click", () => {
    if (tourIndex < tourSteps.length - 1) {
      tourIndex += 1;
      renderTourStep();
    } else {
      tourBox.classList.remove("open");
      dock.classList.add("visible");
    }
  });

  const addMessage = (who, text, extra = {}) => {
    const bubble = document.createElement("div");
    bubble.className = `cobrin-msg ${who === "user" ? "user" : "bot"}`;
    const formatted = esc(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`(.+?)`/g, "<code>$1</code>")
      .replace(/\n/g, "<br>");
    bubble.innerHTML = `<div class="cobrin-bubble">${formatted}</div>`;

    const actionList = extra.actions || (extra.action ? [extra.action] : []);
    if (actionList.length > 0) {
      const wrap = document.createElement("div");
      wrap.className = "flex-gap";
      wrap.style.marginTop = "0.45rem";
      for (const act of actionList) {
        if (!act) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary btn-sm";
        btn.textContent = act.label;
        btn.addEventListener("click", () => {
          if (act.openClienteId) {
            sessionStorage.setItem("cobrin_open_cliente_id", String(act.openClienteId));
          }
          drawer.classList.remove("open");
          dock.classList.add("visible");
          navigate(act.page);
        });
        wrap.appendChild(btn);
      }
      bubble.appendChild(wrap);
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
        ? ["¿Cuánto debo?", "¿Cómo pago?", "🎮 Tour guiado"]
        : ["Ver info de Rosa", "¿Cuánto falta cobrar?", "¿A quién cobrar hoy?", "🎮 Tour guiado"];
    chipsBox.innerHTML = chips
      .map((c) => `<button type="button" class="pill-btn cobrin-chip" style="font-size:0.74rem; padding:0.25rem 0.6rem;">${esc(c)}</button>`)
      .join("");
    chipsBox.querySelectorAll(".cobrin-chip").forEach((b) => {
      b.addEventListener("click", () => {
        if (b.textContent.includes("Tour guiado")) {
          startTour();
        } else {
          sendQuestion(b.textContent);
        }
      });
    });
  };

  async function sendQuestion(text) {
    const q = String(text || "").trim();
    if (!q) return;
    if (/^(tour|tutorial|guia interactiva)$/i.test(norm(q))) {
      startTour();
      return;
    }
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
      `¡Hola **${first}**! Soy **Cobrín**, tu mascota asistente.\nPuedes pedirme datos de cualquier cliente (ej. *"ver información de Rosa"*), iniciar el **Tour guiado** o enseñarme nuevas respuestas.`
    );
  };

  initGreeting();

  drawer.querySelector("#cobrin-tour-btn").addEventListener("click", startTour);
  drawer.querySelector("#cobrin-min-btn").addEventListener("click", () => {
    drawer.classList.remove("open");
    dock.classList.add("visible");
  });
  drawer.querySelector("#cobrin-close-btn").addEventListener("click", () => {
    drawer.classList.remove("open");
    dock.classList.remove("visible");
  });
  dock.addEventListener("click", () => {
    dock.classList.remove("visible");
    drawer.classList.add("open");
    input.focus();
  });
  drawer.querySelector("#cobrin-clear-btn").addEventListener("click", initGreeting);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = input.value;
    input.value = "";
    await sendQuestion(val);
  });

  return {
    toggle: () => {
      const opening = !drawer.classList.contains("open");
      drawer.classList.toggle("open", opening);
      if (opening) {
        dock.classList.remove("visible");
        tourBox.classList.remove("open");
        updateKbBadge();
        renderChips();
        input.focus();
      }
    },
    mascotSvg: MASCOT_SVG,
  };
}
