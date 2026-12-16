"""Servidor HTTP y Router API REST de CobranzaPro."""

import json
import mimetypes
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .auth import ROLES_GESTION, ROLES_STAFF, decode_token, sign_factura_pdf_token, verify_factura_pdf_token
from .config import APP_NAME, APP_VERSION, DEFAULT_DB_PATH, DEFAULT_PORT, FRONTEND_DIR
from .database import get_connection, init_db
from .exports import generar_comprobante_pago_pdf, generar_estado_cuenta_factura_pdf, generar_reporte_excel, generar_reporte_pdf
from .openapi_spec import build_openapi_spec
from .services import (
    ServiceError,
    anular_factura,
    authenticate_user,
    create_cliente,
    create_factura,
    create_gestion,
    create_usuario,
    delete_cliente,
    enviar_mensaje_cliente,
    enviar_recordatorio_factura,
    formatear_base_datos,
    get_cliente_detalle,
    get_dashboard,
    get_empresa_config,
    get_factura_detalle,
    get_gmail_inbox,
    get_mi_perfil,
    list_audit_logs,
    list_clientes,
    list_facturas,
    list_gestiones,
    list_notificaciones,
    list_pagos,
    list_usuarios,
    register_cliente_public,
    registrar_pago,
    request_password_reset,
    reset_password,
    toggle_usuario,
    update_cliente,
    update_empresa_config,
    update_mi_perfil,
    update_usuario,
    validar_pago_admin,
)


def make_handler(db_path: Path, frontend_dir: Path):
    """Fábrica de RequestHandler inyectando la ruta de BD (facilita pruebas)."""

    class CobranzaHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Logs limpios sin ruido excesivo en consola
            pass

        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
            self.end_headers()
            self.wfile.write(body)

        def _send_bytes(self, content: bytes, content_type: str, filename: str | None = None, status: int = 200) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(content)))
            if filename:
                self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.end_headers()
            self.wfile.write(content)

        def _read_json(self) -> dict[str, Any]:
            try:
                length = int(self.headers.get("Content-Length", "0") or "0")
            except ValueError:
                raise ServiceError("Cabecera Content-Length inválida.", 400)
            if length < 0 or length > 2 * 1024 * 1024:
                raise ServiceError("Tamaño de solicitud fuera de rango.", 400)
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            try:
                parsed = json.loads(raw.decode("utf-8"))
                if not isinstance(parsed, dict):
                    raise ValueError
                return parsed
            except Exception:
                raise ServiceError("El cuerpo de la solicitud debe ser un objeto JSON válido.", 400)

        def _require_auth(self, roles: tuple[str, ...] | None = None) -> dict[str, Any]:
            auth_header = self.headers.get("Authorization", "")
            if not auth_header.startswith("Bearer "):
                raise ServiceError("Falta token de autenticación válido (Bearer).", 401)
            token = auth_header[7:].strip()
            payload = decode_token(token)
            if not payload:
                raise ServiceError("Sesión inválida o expirada. Vuelva a iniciar sesión.", 401)
            if roles and payload.get("rol") not in roles:
                raise ServiceError("Acceso no autorizado para su rol actual.", 403)
            conn = get_connection(db_path)
            try:
                u = conn.execute("SELECT id_usuario, rol, activo FROM usuarios WHERE id_usuario = ?", (payload.get("sub"),)).fetchone()
                if not u or not u["activo"]:
                    raise ServiceError("Sesión inválida o usuario inactivo. Vuelva a iniciar sesión.", 401)
            finally:
                conn.close()
            return payload

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _serve_static(self, path: str) -> None:
            if path == "/favicon.ico":
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            rel = path.lstrip("/") or "index.html"
            target = (frontend_dir / rel).resolve()
            if not str(target).startswith(str(frontend_dir.resolve())) or not target.exists() or target.is_dir():
                target = (frontend_dir / "index.html").resolve()
            if not target.exists():
                self._send_json({"ok": False, "error": "Frontend no encontrado."}, 404)
                return
            mime, _ = mimetypes.guess_type(str(target))
            self._send_bytes(target.read_bytes(), mime or "application/octet-stream")

        def _handle_request(self, method: str) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            query = {k: v[0] for k, v in parse_qs(parsed.query).items()}

            if not path.startswith("/api/"):
                if method == "GET":
                    self._serve_static(path)
                else:
                    self._send_json({"ok": False, "error": "Método no permitido."}, 405)
                return

            try:
                # Endpoints públicos
                if method == "GET" and path == "/api/v1/health":
                    self._send_json({"ok": True, "app": APP_NAME, "version": APP_VERSION})
                    return
                if method == "GET" and path == "/api/v1/openapi.json":
                    self._send_json(build_openapi_spec())
                    return
                if method == "GET" and path == "/api/v1/empresa-publica":
                    conn = get_connection(db_path)
                    try:
                        cfg = get_empresa_config(conn)
                    finally:
                        conn.close()
                    self._send_json({
                        "nombre_sistema": cfg.get("nombre_sistema", APP_NAME),
                        "titulo_hero": cfg.get("titulo_hero", "Gestión de Cobranzas y Pagos"),
                        "descripcion_hero": cfg.get("descripcion_hero", ""),
                        "nombre_empresa": cfg.get("nombre_empresa"),
                        "ruc_empresa": cfg.get("ruc_empresa"),
                        "whatsapp_numero": cfg.get("whatsapp_numero", "51948307099"),
                        "logo_url": cfg.get("logo_url", ""),
                        "version_sistema": cfg.get("version_sistema", APP_VERSION),
                    })
                    return

                if method == "POST" and path == "/api/v1/auth/login":
                    data = self._read_json()
                    res = authenticate_user(db_path, data.get("email", ""), data.get("password", ""))
                    self._send_json(res, 200)
                    return

                if method == "POST" and path == "/api/v1/auth/register":
                    data = self._read_json()
                    res = register_cliente_public(db_path, data)
                    self._send_json(res, 201)
                    return

                if method == "POST" and path == "/api/v1/auth/forgot-password":
                    data = self._read_json()
                    self._send_json(request_password_reset(db_path, data.get("email", "")), 200)
                    return

                if method == "POST" and path == "/api/v1/auth/reset-password":
                    data = self._read_json()
                    self._send_json(reset_password(db_path, data.get("email", ""), data.get("codigo", ""), data.get("password", "")), 200)
                    return

                if method == "GET" and path == "/api/v1/auth/me":
                    actor = self._require_auth()
                    self._send_json({"usuario": actor}, 200)
                    return

                # Dashboard
                if method == "GET" and path == "/api/v1/dashboard":
                    actor = self._require_auth()
                    self._send_json(get_dashboard(db_path, actor), 200)
                    return

                # Clientes
                if method == "GET" and path == "/api/v1/clientes":
                    self._require_auth(ROLES_STAFF)
                    self._send_json(
                        {"items": list_clientes(db_path, query.get("q", ""), query.get("riesgo", ""), query.get("orden", "recientes"))},
                        200,
                    )
                    return
                if method == "POST" and path == "/api/v1/clientes":
                    actor = self._require_auth(ROLES_STAFF)
                    self._send_json({"item": create_cliente(db_path, actor, self._read_json())}, 201)
                    return
                m = re.fullmatch(r"/api/v1/clientes/(\d+)", path)
                if m and method == "GET":
                    self._require_auth(ROLES_STAFF)
                    self._send_json(get_cliente_detalle(db_path, int(m.group(1))), 200)
                    return
                if m and method == "PUT":
                    actor = self._require_auth(ROLES_STAFF)
                    self._send_json({"item": update_cliente(db_path, actor, int(m.group(1)), self._read_json())}, 200)
                    return
                if m and method == "DELETE":
                    actor = self._require_auth(ROLES_STAFF)
                    self._send_json(delete_cliente(db_path, actor, int(m.group(1))), 200)
                    return

                # Usuarios
                if method == "GET" and path == "/api/v1/usuarios":
                    self._require_auth(ROLES_GESTION)
                    self._send_json({"items": list_usuarios(db_path)}, 200)
                    return
                if method == "POST" and path == "/api/v1/usuarios":
                    actor = self._require_auth(ROLES_GESTION)
                    self._send_json({"item": create_usuario(db_path, actor, self._read_json())}, 201)
                    return
                m = re.fullmatch(r"/api/v1/usuarios/(\d+)/estado", path)
                if m and method == "PATCH":
                    actor = self._require_auth(ROLES_GESTION)
                    data = self._read_json()
                    self._send_json({"item": toggle_usuario(db_path, actor, int(m.group(1)), int(data.get("activo", 1)))}, 200)
                    return
                m = re.fullmatch(r"/api/v1/usuarios/(\d+)", path)
                if m and method == "PUT":
                    actor = self._require_auth(("admin",))
                    self._send_json({"item": update_usuario(db_path, actor, int(m.group(1)), self._read_json())}, 200)
                    return

                # Facturas
                if method == "GET" and path == "/api/v1/facturas":
                    actor = self._require_auth()
                    items = list_facturas(db_path, actor, query.get("estado", ""), query.get("clasificacion", ""), query.get("q", ""))
                    for it in items:
                        fid = int(it["id_factura"])
                        it["pdf_public_url"] = f"/api/v1/public/factura-pdf/{fid}?sig={sign_factura_pdf_token(fid)}"
                    self._send_json({"items": items}, 200)
                    return
                if method == "POST" and path == "/api/v1/facturas":
                    actor = self._require_auth(ROLES_GESTION)
                    self._send_json({"item": create_factura(db_path, actor, self._read_json())}, 201)
                    return
                m = re.fullmatch(r"/api/v1/facturas/(\d+)", path)
                if m and method == "GET":
                    actor = self._require_auth()
                    self._send_json(get_factura_detalle(db_path, actor, int(m.group(1))), 200)
                    return
                m = re.fullmatch(r"/api/v1/facturas/(\d+)/anular", path)
                if m and method == "PATCH":
                    actor = self._require_auth(ROLES_GESTION)
                    self._send_json({"item": anular_factura(db_path, actor, int(m.group(1)))}, 200)
                    return
                m = re.fullmatch(r"/api/v1/facturas/(\d+)/recordatorio", path)
                if m and method == "POST":
                    actor = self._require_auth(ROLES_STAFF)
                    self._send_json(enviar_recordatorio_factura(db_path, actor, int(m.group(1))), 201)
                    return
                m = re.fullmatch(r"/api/v1/facturas/(\d+)/estado-cuenta\.pdf", path)
                if m and method == "GET":
                    actor = self._require_auth()
                    fid = int(m.group(1))
                    get_factura_detalle(db_path, actor, fid)
                    pdf_bytes, fname = generar_estado_cuenta_factura_pdf(db_path, fid)
                    self._send_bytes(pdf_bytes, "application/pdf", fname, 200)
                    return
                m = re.fullmatch(r"/api/v1/public/factura-pdf/(\d+)", path)
                if m and method == "GET":
                    fid = int(m.group(1))
                    sig = query.get("sig", "")
                    if not verify_factura_pdf_token(fid, sig):
                        self._send_json({"error": "Enlace de PDF inválido o expirado."}, 403)
                        return
                    pdf_bytes, fname = generar_estado_cuenta_factura_pdf(db_path, fid)
                    self._send_bytes(pdf_bytes, "application/pdf", fname, 200)
                    return

                # Pagos y Comprobante PDF
                if method == "GET" and path == "/api/v1/pagos":
                    actor = self._require_auth()
                    self._send_json({"items": list_pagos(db_path, actor, query.get("q", ""), query.get("metodo", ""))}, 200)
                    return
                if method == "POST" and path == "/api/v1/pagos":
                    actor = self._require_auth()
                    self._send_json(registrar_pago(db_path, actor, self._read_json()), 201)
                    return
                m = re.fullmatch(r"/api/v1/pagos/(\d+)/validar", path)
                if m and method == "PATCH":
                    actor = self._require_auth(ROLES_GESTION)
                    data = self._read_json()
                    self._send_json(validar_pago_admin(db_path, actor, int(m.group(1)), data.get("accion", "")), 200)
                    return
                m = re.fullmatch(r"/api/v1/pagos/(\d+)/comprobante\.pdf", path)
                if m and method == "GET":
                    actor = self._require_auth()
                    pdf_bytes, fname = generar_comprobante_pago_pdf(db_path, actor, int(m.group(1)))
                    self._send_bytes(pdf_bytes, "application/pdf", fname, 200)
                    return

                # Gestiones de Cobranza
                if method == "GET" and path == "/api/v1/gestiones":
                    self._require_auth(ROLES_STAFF)
                    self._send_json({"items": list_gestiones(db_path)}, 200)
                    return
                if method == "POST" and path == "/api/v1/gestiones":
                    actor = self._require_auth(ROLES_STAFF)
                    self._send_json({"item": create_gestion(db_path, actor, self._read_json())}, 201)
                    return

                # Reportes Excel / PDF
                if method == "GET" and path == "/api/v1/reportes/excel":
                    actor = self._require_auth(ROLES_STAFF)
                    xlsx = generar_reporte_excel(db_path, actor)
                    self._send_bytes(xlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "reporte_cobranzas.xlsx", 200)
                    return
                if method == "GET" and path == "/api/v1/reportes/pdf":
                    actor = self._require_auth(ROLES_STAFF)
                    pdf = generar_reporte_pdf(db_path, actor)
                    self._send_bytes(pdf, "application/pdf", "reporte_ejecutivo_cobranzas.pdf", 200)
                    return

                # Perfil propio y Mensajería
                if method == "GET" and path == "/api/v1/auth/perfil":
                    actor = self._require_auth()
                    self._send_json(get_mi_perfil(db_path, actor), 200)
                    return
                if method == "PUT" and path == "/api/v1/auth/perfil":
                    actor = self._require_auth()
                    self._send_json(update_mi_perfil(db_path, actor, self._read_json()), 200)
                    return
                if method == "POST" and path == "/api/v1/mensajes/enviar":
                    actor = self._require_auth(ROLES_STAFF)
                    self._send_json(enviar_mensaje_cliente(db_path, actor, self._read_json()), 201)
                    return

                # Notificaciones y Auditoría
                if method == "GET" and path == "/api/v1/notificaciones":
                    actor = self._require_auth()
                    self._send_json({"items": list_notificaciones(db_path, actor, query.get("tipo", ""), query.get("q", ""))}, 200)
                    return
                if method == "GET" and path == "/api/v1/gmail/inbox":
                    self._require_auth(ROLES_STAFF)
                    self._send_json(get_gmail_inbox(5, force=(query.get("force") == "1")), 200)
                    return
                if method == "GET" and path == "/api/v1/auditoria":
                    self._require_auth(ROLES_GESTION)
                    self._send_json({"items": list_audit_logs(db_path)}, 200)
                    return

                # Configuración empresa
                if method == "GET" and path == "/api/v1/configuracion":
                    self._require_auth(ROLES_STAFF)
                    conn = get_connection(db_path)
                    try:
                        cfg = get_empresa_config(conn)
                    finally:
                        conn.close()
                    cfg.pop("smtp_password", None)
                    cfg.pop("whatsapp_api_token", None)
                    self._send_json({"config": cfg}, 200)
                    return
                if method == "PUT" and path == "/api/v1/configuracion":
                    actor = self._require_auth(("admin",))
                    self._send_json({"config": update_empresa_config(db_path, actor, self._read_json())}, 200)
                    return
                if method == "POST" and path == "/api/v1/sistema/formatear":
                    actor = self._require_auth(("admin",))
                    data = self._read_json()
                    self._send_json(formatear_base_datos(db_path, actor, (data.get("modo") or "").strip()), 200)
                    return

                self._send_json({"ok": False, "error": f"Endpoint no encontrado: {path}"}, 404)
            except ServiceError as exc:
                self._send_json({"ok": False, "error": exc.message}, exc.status_code)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"Error interno del servidor: {exc}"}, 500)

        def do_GET(self) -> None:
            self._handle_request("GET")

        def do_HEAD(self) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()

        def do_POST(self) -> None:
            self._handle_request("POST")

        def do_PUT(self) -> None:
            self._handle_request("PUT")

        def do_PATCH(self) -> None:
            self._handle_request("PATCH")

        def do_DELETE(self) -> None:
            self._handle_request("DELETE")

    return CobranzaHandler


def create_server(host: str = "127.0.0.1", port: int = DEFAULT_PORT, db_path: Path | None = None) -> ThreadingHTTPServer:
    resolved_db = db_path or DEFAULT_DB_PATH
    init_db(resolved_db)
    handler = make_handler(resolved_db, FRONTEND_DIR)
    return ThreadingHTTPServer((host, port), handler)


def main() -> None:
    server = create_server("0.0.0.0", DEFAULT_PORT, DEFAULT_DB_PATH)
    print(f"[{APP_NAME} v{APP_VERSION}] Servidor iniciado en http://localhost:{DEFAULT_PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido correctamente.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
