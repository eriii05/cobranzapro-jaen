const TOKEN_KEY = "cobranzapro_token";
const USER_KEY = "cobranzapro_user";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function getSavedUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(token, usuario) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(usuario));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function apiRequest(path, options = {}) {
  const token = getToken();
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`/api/v1${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/login")) {
      clearSession();
    }
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
}

export async function downloadFile(path, filename) {
  const token = getToken();
  const res = await fetch(`/api/v1${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "No se pudo descargar el archivo.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function money(val) {
  return `S/ ${Number(val || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function rolLabel(rol) {
  const map = {
    admin: "Administrador",
    jefe_cobranza: "Jefe de Cobranza",
    cobrador: "Cobrador",
    cliente: "Cliente",
  };
  return map[rol] || rol;
}

export function clasificacionBadge(cl) {
  const map = {
    Pagada: "badge-green",
    Vigente: "badge-blue",
    "Por vencer": "badge-amber",
    Vencida: "badge-red",
    Crítica: "badge-red",
    Anulada: "badge-gray",
  };
  return `<span class="badge ${map[cl] || "badge-gray"}">${esc(cl)}</span>`;
}
