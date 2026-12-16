import { apiRequest, esc, saveSession } from "./api.js";
import { ICONS } from "./icons.js";

function bindPasswordToggles(scope) {
  scope.querySelectorAll(".pw-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = btn.parentElement.querySelector("input");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.innerHTML = show ? ICONS.eyeOff : ICONS.eye;
      btn.setAttribute("aria-label", show ? "Ocultar contraseña" : "Mostrar contraseña");
    });
  });
}

export function renderAuthView(container, empresaInfo, onAuthenticated, toast) {
  let activeTab = "login";
  let resetStep = 1;
  let resetEmail = "";
  let resetDemoCode = "";

  const marca = empresaInfo.nombre_sistema || "CobranzaPro";
  const iniciales = marca
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("") || "CP";
  const tituloHero = empresaInfo.titulo_hero || "Gestión de Cobranzas y Pagos";
  const descHero =
    empresaInfo.descripcion_hero ||
    "Control ordenado de clientes, facturas por cobrar, seguimiento de cobradores y confirmación de pagos en línea.";

  function draw() {
    container.innerHTML = `
      <div class="auth-shell">
        <div class="auth-hero">
          <div>
            <div class="auth-brand">
              <div class="brand-badge" style="overflow:hidden;">
                ${
                  empresaInfo.logo_url
                    ? `<img src="${esc(empresaInfo.logo_url)}" alt="Logo" style="width:100%; height:100%; object-fit:cover;" />`
                    : esc(iniciales)
                }
              </div>
              <span>${esc(marca)}</span>
            </div>
            <h1>${esc(tituloHero)}</h1>
            <p>${esc(empresaInfo.nombre_empresa || "")} — ${esc(descHero)}</p>
            <div class="hero-features">
              <div class="hero-feature">Consulta tus recibos pendientes y fechas de vencimiento en cualquier momento.</div>
              <div class="hero-feature">Realiza pagos totales o abonos parciales de forma ordenada y segura.</div>
              <div class="hero-feature">Descarga tu constancia en PDF y recibe confirmación automática en tu correo.</div>
            </div>
          </div>
          <div style="font-size:0.82rem; color:#94a3b8;">
            ${esc(empresaInfo.nombre_empresa || "")} • Versión ${esc(empresaInfo.version_sistema || "1.5.0")}
          </div>
        </div>

        <div class="auth-panel">
          <div class="auth-card">
            <div style="margin-bottom:1.1rem;">
              <h2 style="font-size:1.45rem;">Bienvenido a ${esc(marca)}</h2>
              <p class="muted">Inicia sesión, crea tu cuenta de cliente o recupera tu clave</p>
            </div>

            <div class="auth-tabs">
              <button class="auth-tab ${activeTab === "login" ? "active" : ""}" data-tab="login">Iniciar Sesión</button>
              <button class="auth-tab ${activeTab === "register" ? "active" : ""}" data-tab="register">Registrarme</button>
              <button class="auth-tab ${activeTab === "reset" ? "active" : ""}" data-tab="reset">Recuperar Clave</button>
            </div>

            ${activeTab === "login" ? renderLoginTab() : activeTab === "register" ? renderRegisterTab() : renderResetTab()}
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll(".auth-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        if (activeTab === "reset") {
          resetStep = 1;
          resetDemoCode = "";
        }
        draw();
      });
    });

    bindPasswordToggles(container);

    if (activeTab === "login") {
      const form = container.querySelector("#login-form");
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Ingresando...";
        try {
          const res = await apiRequest("/auth/login", {
            method: "POST",
            body: {
              email: form.email.value.trim(),
              password: form.password.value,
            },
          });
          saveSession(res.token, res.usuario);
          toast(`Bienvenido, ${res.usuario.nombre_completo}`, "ok");
          onAuthenticated(res.usuario);
        } catch (err) {
          toast(err.message, "err");
          btn.disabled = false;
          btn.textContent = "Ingresar al Sistema";
        }
      });
    } else if (activeTab === "register") {
      const form = container.querySelector("#register-form");
      const docInput = form.querySelector('input[name="documento"]');
      const docHint = form.querySelector("#reg-doc-hint");
      const syncDocHint = () => {
        const req = form.tipo_documento.value === "RUC" ? 11 : 8;
        docHint.textContent = `(${docInput.value.trim().length}/${req})`;
      };
      form.tipo_documento.addEventListener("change", syncDocHint);
      docInput.addEventListener("input", syncDocHint);
      syncDocHint();

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (form.password.value !== form.password_confirm.value) {
          toast("Las contraseñas no coinciden. Verifícalas.", "err");
          return;
        }
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Creando cuenta...";
        try {
          const res = await apiRequest("/auth/register", {
            method: "POST",
            body: {
              tipo_documento: form.tipo_documento.value,
              documento: form.documento.value.trim(),
              nombre_completo: form.nombre_completo.value.trim(),
              email: form.email.value.trim(),
              telefono: form.telefono.value.trim(),
              direccion: form.direccion.value.trim(),
              password: form.password.value,
            },
          });
          saveSession(res.token, res.usuario);
          toast("Cuenta creada con éxito. ¡Bienvenido!", "ok");
          onAuthenticated(res.usuario);
        } catch (err) {
          toast(err.message, "err");
          btn.disabled = false;
          btn.textContent = "Crear Cuenta de Cliente";
        }
      });
    } else if (resetStep === 1) {
      const reqForm = container.querySelector("#forgot-form");
      reqForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = reqForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Enviando...";
        try {
          resetEmail = reqForm.email.value.trim();
          const res = await apiRequest("/auth/forgot-password", {
            method: "POST",
            body: { email: resetEmail },
          });
          resetDemoCode = res.codigo_demo || "";
          resetStep = 2;
          toast(res.mensaje, "ok");
          draw();
        } catch (err) {
          toast(err.message, "err");
          btn.disabled = false;
          btn.textContent = "Enviar código a mi correo";
        }
      });
    } else {
      const rstForm = container.querySelector("#reset-form");
      container.querySelector("#back-step1")?.addEventListener("click", () => {
        resetStep = 1;
        resetDemoCode = "";
        draw();
      });
      rstForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (rstForm.password.value !== rstForm.password_confirm.value) {
          toast("Las contraseñas nuevas no coinciden.", "err");
          return;
        }
        const btn = rstForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Guardando...";
        try {
          const res = await apiRequest("/auth/reset-password", {
            method: "POST",
            body: {
              email: resetEmail,
              codigo: rstForm.codigo.value.trim(),
              password: rstForm.password.value,
            },
          });
          toast(res.mensaje, "ok");
          activeTab = "login";
          resetStep = 1;
          resetDemoCode = "";
          draw();
        } catch (err) {
          toast(err.message, "err");
          btn.disabled = false;
          btn.textContent = "Guardar Nueva Contraseña";
        }
      });
    }
  }

  function renderLoginTab() {
    return `
      <form id="login-form">
        <div class="form-group">
          <label>Correo electrónico</label>
          <input type="email" name="email" placeholder="correo@ejemplo.pe" required />
        </div>
        <div class="form-group">
          <label>Contraseña</label>
          <div class="pw-wrap">
            <input type="password" name="password" placeholder="••••••••" style="padding-right:2.6rem;" required />
            <button type="button" class="pw-toggle" aria-label="Mostrar contraseña">${ICONS.eye}</button>
          </div>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%; margin-top:0.3rem;">Ingresar al Sistema</button>
      </form>
    `;
  }

  function renderRegisterTab() {
    return `
      <form id="register-form">
        <div class="form-grid">
          <div class="form-group">
            <label>Tipo Doc.</label>
            <select name="tipo_documento">
              <option value="DNI">DNI (8 dígitos)</option>
              <option value="RUC">RUC (11 dígitos)</option>
            </select>
          </div>
          <div class="form-group">
            <label>N° Documento <span id="reg-doc-hint" class="muted"></span></label>
            <input type="text" name="documento" placeholder="Ej. 60986527" required />
          </div>
        </div>
        <div class="form-group">
          <label>Nombre completo o Razón social</label>
          <input type="text" name="nombre_completo" placeholder="Nombres y apellidos completos" required />
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Correo electrónico</label>
            <input type="email" name="email" placeholder="correo@ejemplo.pe" required />
          </div>
          <div class="form-group">
            <label>Celular (opcional, solo números)</label>
            <input type="tel" name="telefono" inputmode="numeric" placeholder="Ej. 987654321 (opcional)" />
          </div>
        </div>
        <div class="form-group">
          <label>Dirección completa (opcional)</label>
          <input type="text" name="direccion" placeholder="Ej. Jr. Bolívar 312, Jaén" />
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Contraseña (mín. 6)</label>
            <div class="pw-wrap">
              <input type="password" name="password" minlength="6" placeholder="••••••" style="padding-right:2.6rem;" required />
              <button type="button" class="pw-toggle" aria-label="Mostrar contraseña">${ICONS.eye}</button>
            </div>
          </div>
          <div class="form-group">
            <label>Confirmar contraseña</label>
            <div class="pw-wrap">
              <input type="password" name="password_confirm" minlength="6" placeholder="••••••" style="padding-right:2.6rem;" required />
              <button type="button" class="pw-toggle" aria-label="Mostrar contraseña">${ICONS.eye}</button>
            </div>
          </div>
        </div>
        <p class="muted" style="margin-bottom:0.75rem;">
          Los avisos de pago y códigos de recuperación se enviarán a tu correo electrónico.
        </p>
        <button type="submit" class="btn btn-emerald" style="width:100%;">Crear Cuenta de Cliente</button>
      </form>
    `;
  }

  function renderResetTab() {
    if (resetStep === 1) {
      return `
        <form id="forgot-form">
          <p class="muted" style="margin-bottom:0.9rem;">
            <strong>Paso 1 de 2:</strong> Ingresa tu correo registrado y te enviaremos un código de verificación de 6 dígitos.
          </p>
          <div class="form-group">
            <label>Correo electrónico registrado</label>
            <input type="email" name="email" value="${esc(resetEmail)}" placeholder="correo@ejemplo.pe" required />
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;">Enviar código a mi correo</button>
        </form>
      `;
    }

    return `
      <form id="reset-form">
        <div style="background:var(--primary-soft); color:#1e3a8a; padding:0.7rem 0.85rem; border-radius:8px; font-size:0.84rem; margin-bottom:0.9rem;">
          <strong>Paso 2 de 2:</strong> Enviamos un código a <strong>${esc(resetEmail)}</strong>.
          ${resetDemoCode ? `<br>Código generado (modo local): <code>${esc(resetDemoCode)}</code>` : ""}
        </div>
        <div class="form-group">
          <label>Código de verificación (6 dígitos)</label>
          <input type="text" name="codigo" inputmode="numeric" value="${esc(resetDemoCode)}" placeholder="Ej. 123456" required />
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Nueva contraseña (mín. 6)</label>
            <div class="pw-wrap">
              <input type="password" name="password" minlength="6" style="padding-right:2.6rem;" required />
              <button type="button" class="pw-toggle" aria-label="Mostrar contraseña">${ICONS.eye}</button>
            </div>
          </div>
          <div class="form-group">
            <label>Confirmar contraseña</label>
            <div class="pw-wrap">
              <input type="password" name="password_confirm" minlength="6" style="padding-right:2.6rem;" required />
              <button type="button" class="pw-toggle" aria-label="Mostrar contraseña">${ICONS.eye}</button>
            </div>
          </div>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;">Guardar Nueva Contraseña</button>
        <button type="button" id="back-step1" class="btn btn-outline" style="width:100%; margin-top:0.55rem;">← Cambiar correo o reenviar código</button>
      </form>
    `;
  }

  draw();
}
