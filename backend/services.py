"""Capa de lógica de negocio: validaciones, cobranzas, pagos e interoperabilidad."""

import base64
import html as html_lib
import json
import math
import os
import re
import secrets
import smtplib
import sqlite3
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any

from .auth import ROLES_VALIDOS, create_token, verify_password
from .database import get_connection, hash_password


class ServiceError(Exception):
    """Excepción de negocio con código HTTP asociado."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


PERU_TZ = timezone(timedelta(hours=-5))


def today_pe() -> date:
    """Fecha actual en hora oficial de Perú (UTC-5)."""
    return datetime.now(PERU_TZ).date()


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def parse_positive_int(value: Any, field_label: str) -> int:
    try:
        parsed = int(value)
        if parsed <= 0:
            raise ValueError
        return parsed
    except (TypeError, ValueError):
        raise ServiceError(f"El campo '{field_label}' debe ser un identificador válido.", 400)


def parse_money(value: Any, field_label: str) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        raise ServiceError(f"El campo '{field_label}' debe ser un número válido.", 400)
    if not math.isfinite(parsed):
        raise ServiceError(f"El campo '{field_label}' contiene un valor numérico inválido.", 400)
    return round(parsed, 2)


def validate_documento(tipo: str, documento: str) -> str:
    doc = (documento or "").strip()
    if tipo == "DNI":
        if not re.fullmatch(r"\d{8}", doc):
            raise ServiceError("El DNI debe contener exactamente 8 dígitos numéricos.", 400)
    elif tipo == "RUC":
        if not re.fullmatch(r"\d{11}", doc):
            raise ServiceError("El RUC debe contener exactamente 11 dígitos numéricos.", 400)
    else:
        raise ServiceError("Tipo de documento inválido. Use 'DNI' o 'RUC'.", 400)
    return doc


def validate_email(email: str) -> str:
    cleaned = (email or "").strip().lower()
    if not EMAIL_RE.match(cleaned):
        raise ServiceError("Formato de correo electrónico inválido.", 400)
    return cleaned


def validate_telefono(telefono: str | None, required: bool = False) -> str:
    raw = (telefono or "").strip()
    if not raw:
        if required:
            raise ServiceError("El número de teléfono es obligatorio.", 400)
        return ""
    digits = re.sub(r"[\s\-()+]", "", raw)
    if not re.fullmatch(r"\d{6,9}", digits):
        raise ServiceError("El teléfono solo debe contener números válidos (6 a 9 dígitos, sin letras).", 400)
    return raw


def log_audit(
    conn: sqlite3.Connection,
    id_usuario: int | None,
    accion: str,
    entidad: str,
    id_entidad: int | None,
    detalle: str,
    valores_anteriores: dict[str, Any] | None = None,
    valores_nuevos: dict[str, Any] | None = None,
) -> None:
    uid = id_usuario
    if uid is not None:
        if not conn.execute("SELECT 1 FROM usuarios WHERE id_usuario = ?", (uid,)).fetchone():
            uid = None
    v_ant = json.dumps(valores_anteriores, ensure_ascii=False) if valores_anteriores is not None else ""
    v_nue = json.dumps(valores_nuevos, ensure_ascii=False) if valores_nuevos is not None else ""
    conn.execute(
        "INSERT INTO audit_logs (id_usuario, accion, entidad, id_entidad, detalle, valores_anteriores, valores_nuevos, fecha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (uid, accion, entidad, id_entidad, detalle, v_ant, v_nue, datetime.now().isoformat(timespec="seconds")),
    )


def get_empresa_config(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM configuracion_empresa WHERE id_config = 1").fetchone()
    return dict(row) if row else {}


def enviar_notificacion_correo(
    conn: sqlite3.Connection,
    *,
    destinatario_email: str,
    rol_destinatario: str,
    tipo: str,
    asunto: str,
    cuerpo: str,
    payload: dict[str, Any],
    id_cliente: int | None = None,
    id_factura: int | None = None,
    id_pago: int | None = None,
    db_path: Any = None,
    attach_pago_id: int | None = None,
    attach_factura_id: int | None = None,
    actor_for_pdf: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Envía correo vía SMTP/Apps Script en segundo plano con HTML profesional y PDF adjunto opcional."""
    cfg = get_empresa_config(conn)
    empresa_nombre = cfg.get("nombre_empresa") or "Corporación Financiera & Comercial Jaén S.A.C."
    canal = "Bandeja_Simulada_API"
    estado_envio = "simulado"
    http_status = 200
    payload_safe = dict(payload)
    payload_safe["timestamp_iso"] = datetime.now().isoformat(timespec="seconds")
    payload_safe["destinatario"] = destinatario_email

    cuerpo_html = (
        f"<div style='font-family:Arial,sans-serif;max-width:580px;margin:0 auto;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;'>"
        f"<div style='background:#1a3c6b;color:#fff;padding:14px 20px;font-weight:bold;font-size:15px;'>{html_lib.escape(empresa_nombre)}</div>"
        f"<div style='padding:18px 20px;color:#1e293b;font-size:14px;line-height:1.6;white-space:pre-line;'>{html_lib.escape(cuerpo)}</div>"
        f"<div style='background:#f8fafc;padding:10px 20px;color:#64748b;font-size:12px;border-top:1px solid #e2e8f0;'>{html_lib.escape(empresa_nombre)} · Atención al Cliente: +51 948 307 099 · Jaén, Perú</div>"
        f"</div>"
    )

    bridge_url = (os.environ.get("GMAIL_BRIDGE_URL") or "").strip()
    bridge_secret = (os.environ.get("GMAIL_BRIDGE_SECRET") or "cobranzapro-jaen-2026").strip()
    smtp_host = cfg.get("smtp_host") or os.environ.get("SMTP_HOST", "")
    smtp_port = int(cfg.get("smtp_port") or os.environ.get("SMTP_PORT", 587) or 587)
    smtp_user = cfg.get("smtp_user") or os.environ.get("SMTP_USER", "")
    smtp_pass = cfg.get("smtp_password") or os.environ.get("SMTP_PASSWORD", "")
    smtp_on = bool(cfg.get("smtp_habilitado")) or bool(os.environ.get("SMTP_USER") and os.environ.get("SMTP_PASSWORD"))

    will_send_bridge = bool(bridge_url)
    will_send_smtp = bool((not will_send_bridge) and smtp_on and smtp_host and smtp_user)
    if will_send_bridge:
        canal = "Gmail_Bridge"
        estado_envio = "enviando" if db_path is not None else "simulado"
    elif will_send_smtp:
        canal = "SMTP"
        estado_envio = "enviando" if db_path is not None else "simulado"

    now = datetime.now().isoformat(timespec="seconds")
    cur = conn.execute(
        """
        INSERT INTO notificaciones (
            id_cliente, id_factura, id_pago, destinatario_email, rol_destinatario,
            tipo, asunto, cuerpo, canal, estado_envio, http_status, payload_json, creado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            id_cliente,
            id_factura,
            id_pago,
            destinatario_email,
            rol_destinatario,
            tipo,
            asunto,
            cuerpo,
            canal,
            estado_envio,
            http_status,
            json.dumps(payload_safe, ensure_ascii=False),
            now,
        ),
    )
    notif_id = cur.lastrowid

    if (will_send_bridge or will_send_smtp) and db_path is not None:
        def _send_async():
            new_estado = "enviado"
            new_status = 200
            err_msg = None
            att_bytes = None
            att_name = None
            if attach_pago_id and actor_for_pdf:
                try:
                    from .exports import generar_comprobante_pago_pdf
                    att_bytes, att_name = generar_comprobante_pago_pdf(db_path, actor_for_pdf, attach_pago_id)
                except Exception:
                    att_bytes, att_name = None, None
            elif attach_factura_id:
                try:
                    from .exports import generar_estado_cuenta_factura_pdf
                    att_bytes, att_name = generar_estado_cuenta_factura_pdf(db_path, attach_factura_id)
                except Exception:
                    att_bytes, att_name = None, None
            try:
                if will_send_bridge:
                    req_payload: dict[str, Any] = {
                        "secret": bridge_secret,
                        "to": destinatario_email,
                        "subject": asunto,
                        "body": cuerpo,
                        "html": cuerpo_html,
                        "sender_name": empresa_nombre,
                    }
                    if att_bytes and att_name:
                        req_payload["attachment_name"] = att_name
                        req_payload["attachment_b64"] = base64.b64encode(att_bytes).decode("ascii")
                    body_bytes = json.dumps(req_payload, ensure_ascii=False).encode("utf-8")
                    req = urllib.request.Request(
                        bridge_url,
                        data=body_bytes,
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=10) as resp:
                        resp_data = json.loads(resp.read().decode("utf-8") or "{}")
                        if not resp_data.get("ok"):
                            raise RuntimeError(resp_data.get("error") or "Error en Google Apps Script")
                else:
                    msg = EmailMessage()
                    msg["Subject"] = asunto
                    msg["From"] = f"{empresa_nombre} <{smtp_user}>"
                    msg["To"] = destinatario_email
                    msg.set_content(cuerpo)
                    msg.add_alternative(cuerpo_html, subtype="html")
                    if att_bytes and att_name:
                        msg.add_attachment(att_bytes, maintype="application", subtype="pdf", filename=att_name)
                    with smtplib.SMTP(smtp_host, smtp_port, timeout=6) as server:
                        server.starttls()
                        server.login(smtp_user, smtp_pass)
                        server.send_message(msg)
            except Exception as exc:
                new_estado = "error_smtp_respaldo"
                new_status = 500
                err_msg = str(exc)

            try:
                upd_conn = get_connection(db_path)
                try:
                    if err_msg:
                        payload_err = dict(payload_safe)
                        payload_err["error_smtp"] = err_msg
                        upd_conn.execute(
                            "UPDATE notificaciones SET estado_envio = ?, http_status = ?, payload_json = ? WHERE id_notificacion = ?",
                            (new_estado, new_status, json.dumps(payload_err, ensure_ascii=False), notif_id),
                        )
                    else:
                        upd_conn.execute(
                            "UPDATE notificaciones SET estado_envio = ?, http_status = ? WHERE id_notificacion = ?",
                            (new_estado, new_status, notif_id),
                        )
                    upd_conn.commit()
                finally:
                    upd_conn.close()
            except Exception:
                pass

        threading.Thread(target=_send_async, daemon=True).start()

    return {
        "id_notificacion": notif_id,
        "destinatario_email": destinatario_email,
        "canal": canal,
        "estado_envio": estado_envio,
        "http_status": http_status,
    }


def enrich_factura(row: sqlite3.Row | dict[str, Any], cfg: dict[str, Any]) -> dict[str, Any]:
    """Calcula clasificación automática, días de atraso y mora estimada."""
    f = dict(row)
    today = date.today()
    vence = date.fromisoformat(f["fecha_vencimiento"])
    dias_diff = (vence - today).days
    dias_alerta = int(cfg.get("dias_alerta_por_vencer", 5))
    mora_pct = float(cfg.get("mora_diaria_pct", 0.10))

    dias_atraso = max(0, -dias_diff) if f["estado"] in ("pendiente", "pagada_parcial") else 0
    mora_estimada = round(float(f["saldo_pendiente"]) * (mora_pct / 100.0) * dias_atraso, 2) if dias_atraso > 0 else 0.0

    if f["estado"] == "pagada":
        clasificacion = "Pagada"
    elif f["estado"] == "anulada":
        clasificacion = "Anulada"
    elif dias_diff < -30:
        clasificacion = "Crítica"
    elif dias_diff < 0:
        clasificacion = "Vencida"
    elif dias_diff <= dias_alerta:
        clasificacion = "Por vencer"
    else:
        clasificacion = "Vigente"

    f["dias_para_vencer"] = dias_diff
    f["dias_atraso"] = dias_atraso
    f["mora_estimada"] = mora_estimada
    f["clasificacion"] = clasificacion
    return f


# --- Autenticación y Usuarios ---

def authenticate_user(db_path, email: str, password: str) -> dict[str, Any]:
    email_clean = validate_email(email)
    if not password:
        raise ServiceError("Debe ingresar su contraseña.", 400)
    conn = get_connection(db_path)
    try:
        user = conn.execute("SELECT * FROM usuarios WHERE email = ?", (email_clean,)).fetchone()
        if not user or not verify_password(password, user["password_hash"]):
            raise ServiceError("Credenciales inválidas. Verifique correo y contraseña.", 401)
        if not user["activo"]:
            raise ServiceError("Su cuenta se encuentra desactivada. Contacte al administrador.", 403)
        user_dict = dict(user)
        cliente = conn.execute("SELECT * FROM clientes WHERE id_usuario = ?", (user_dict["id_usuario"],)).fetchone()
        token = create_token(user_dict)
        log_audit(conn, user_dict["id_usuario"], "LOGIN", "usuarios", user_dict["id_usuario"], f"Inicio de sesión ({user_dict['rol']})")
        conn.commit()
        return {
            "token": token,
            "usuario": {
                "id_usuario": user_dict["id_usuario"],
                "nombre_completo": user_dict["nombre_completo"],
                "email": user_dict["email"],
                "rol": user_dict["rol"],
                "id_cliente": cliente["id_cliente"] if cliente else None,
            },
        }
    finally:
        conn.close()


def register_cliente_public(db_path, data: dict[str, Any]) -> dict[str, Any]:
    nombre = (data.get("nombre_completo") or "").strip()
    tipo_doc = (data.get("tipo_documento") or "DNI").strip().upper()
    documento = validate_documento(tipo_doc, data.get("documento", ""))
    email = validate_email(data.get("email", ""))
    telefono = validate_telefono(data.get("telefono"), required=False)
    direccion = (data.get("direccion") or "").strip()
    password = data.get("password") or ""

    if len(nombre) < 3:
        raise ServiceError("Ingrese su nombre completo o razón social (mínimo 3 caracteres).", 400)
    if len(password) < 6:
        raise ServiceError("La contraseña debe tener al menos 6 caracteres.", 400)

    conn = get_connection(db_path)
    try:
        if conn.execute("SELECT 1 FROM usuarios WHERE email = ?", (email,)).fetchone():
            raise ServiceError("Ya existe una cuenta registrada con ese correo electrónico.", 409)
        existing_cli = conn.execute("SELECT * FROM clientes WHERE documento = ?", (documento,)).fetchone()
        if existing_cli and existing_cli["id_usuario"] is not None:
            raise ServiceError("Ya existe un cliente registrado con ese número de DNI/RUC.", 409)

        now = datetime.now().isoformat(timespec="seconds")
        cur_u = conn.execute(
            "INSERT INTO usuarios (nombre_completo, email, password_hash, rol, activo, creado_en) VALUES (?, ?, ?, 'cliente', 1, ?)",
            (nombre, email, hash_password(password), now),
        )
        id_usuario = cur_u.lastrowid

        if existing_cli:
            # Vincula usuario nuevo a cliente preexistente registrado por el área de cobranza
            conn.execute(
                "UPDATE clientes SET id_usuario = ?, email = ?, telefono = ?, direccion = COALESCE(NULLIF(?, ''), direccion) WHERE id_cliente = ?",
                (id_usuario, email, telefono, direccion, existing_cli["id_cliente"]),
            )
            id_cliente = existing_cli["id_cliente"]
        else:
            cur_c = conn.execute(
                """
                INSERT INTO clientes (id_usuario, tipo_documento, documento, razon_social_o_nombre, email, telefono, direccion, categoria_riesgo, activo, creado_en)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'Normal', 1, ?)
                """,
                (id_usuario, tipo_doc, documento, nombre, email, telefono, direccion, now),
            )
            id_cliente = cur_c.lastrowid

        log_audit(conn, id_usuario, "REGISTRO_CLIENTE", "clientes", id_cliente, f"Auto-registro web {tipo_doc} {documento}")
        conn.commit()
        user_row = dict(conn.execute("SELECT * FROM usuarios WHERE id_usuario = ?", (id_usuario,)).fetchone())
        return {
            "token": create_token(user_row),
            "usuario": {
                "id_usuario": id_usuario,
                "nombre_completo": nombre,
                "email": email,
                "rol": "cliente",
                "id_cliente": id_cliente,
            },
        }
    finally:
        conn.close()


def request_password_reset(db_path, email: str) -> dict[str, Any]:
    email_clean = validate_email(email)
    conn = get_connection(db_path)
    try:
        user = conn.execute("SELECT * FROM usuarios WHERE email = ?", (email_clean,)).fetchone()
        if not user:
            raise ServiceError("No existe una cuenta asociada a ese correo.", 404)
        code = f"{secrets.randbelow(900000) + 100000}"
        expira = (datetime.now() + timedelta(minutes=20)).isoformat(timespec="seconds")
        conn.execute(
            "UPDATE usuarios SET reset_token = ?, reset_expira = ? WHERE id_usuario = ?",
            (code, expira, user["id_usuario"]),
        )
        notif = enviar_notificacion_correo(
            conn,
            destinatario_email=email_clean,
            rol_destinatario=user["rol"],
            tipo="recuperacion_clave",
            asunto="Código de recuperación de contraseña - CobranzaPro",
            cuerpo=f"Hola {user['nombre_completo']}, tu código de verificación para restablecer contraseña es: {code}. Expira en 20 minutos.",
            payload={"evento": "recuperacion_clave", "usuario": email_clean, "codigo_generado": True},
        )
        log_audit(conn, user["id_usuario"], "SOLICITUD_RESET_CLAVE", "usuarios", user["id_usuario"], "Código de recuperación generado")
        conn.commit()
        return {
            "ok": True,
            "mensaje": "Se envió un código de verificación a tu correo (revisa también la Bandeja de Correos del sistema en modo demo).",
            "codigo_demo": code if notif["canal"] == "Bandeja_Simulada_API" else None,
        }
    finally:
        conn.close()


def reset_password(db_path, email: str, code: str, new_password: str) -> dict[str, Any]:
    email_clean = validate_email(email)
    if len(new_password or "") < 6:
        raise ServiceError("La nueva contraseña debe tener al menos 6 caracteres.", 400)
    conn = get_connection(db_path)
    try:
        user = conn.execute("SELECT * FROM usuarios WHERE email = ?", (email_clean,)).fetchone()
        if not user or not user["reset_token"] or user["reset_token"] != (code or "").strip():
            raise ServiceError("Código de recuperación inválido.", 400)
        if user["reset_expira"] and datetime.fromisoformat(user["reset_expira"]) < datetime.now():
            raise ServiceError("El código de recuperación ha expirado. Solicite uno nuevo.", 400)
        conn.execute(
            "UPDATE usuarios SET password_hash = ?, reset_token = NULL, reset_expira = NULL WHERE id_usuario = ?",
            (hash_password(new_password), user["id_usuario"]),
        )
        log_audit(conn, user["id_usuario"], "RESET_CLAVE", "usuarios", user["id_usuario"], "Contraseña restablecida correctamente")
        conn.commit()
        return {"ok": True, "mensaje": "Contraseña actualizada correctamente. Ya puede iniciar sesión."}
    finally:
        conn.close()


# --- Clientes y Usuarios ---

def recalcular_riesgo_cliente(conn: sqlite3.Connection, id_cliente: int) -> str:
    """Actualiza automáticamente la categoría de riesgo según las facturas pendientes del cliente."""
    hoy = today_pe()
    abiertas = conn.execute(
        "SELECT fecha_vencimiento FROM facturas WHERE id_cliente = ? AND estado IN ('pendiente','pagada_parcial')",
        (id_cliente,),
    ).fetchall()
    nuevo_riesgo = "Normal"
    for f in abiertas:
        vence = date.fromisoformat(f["fecha_vencimiento"])
        dias_atraso = (hoy - vence).days
        if dias_atraso > 30:
            nuevo_riesgo = "Critico"
            break
        if dias_atraso > 0:
            nuevo_riesgo = "Observado"
    conn.execute("UPDATE clientes SET categoria_riesgo = ? WHERE id_cliente = ?", (nuevo_riesgo, id_cliente))
    return nuevo_riesgo


def list_clientes(db_path, q: str = "", riesgo: str = "", orden: str = "recientes") -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        sql = """
            SELECT c.*,
                COALESCE(SUM(CASE WHEN f.estado IN ('pendiente','pagada_parcial') THEN f.saldo_pendiente ELSE 0 END), 0) AS deuda_total,
                COUNT(CASE WHEN f.estado IN ('pendiente','pagada_parcial') THEN 1 END) AS facturas_pendientes
            FROM clientes c
            LEFT JOIN facturas f ON f.id_cliente = c.id_cliente
            WHERE 1=1
        """
        params: list[Any] = []
        if q.strip():
            like = f"%{q.strip()}%"
            sql += " AND (c.documento LIKE ? OR c.razon_social_o_nombre LIKE ? OR c.email LIKE ?)"
            params.extend([like, like, like])
        if riesgo.strip():
            sql += " AND c.categoria_riesgo = ?"
            params.append(riesgo.strip())

        order_map = {
            "recientes": "c.id_cliente DESC",
            "deuda": "deuda_total DESC, c.razon_social_o_nombre ASC",
            "az": "LOWER(c.razon_social_o_nombre) ASC, c.id_cliente DESC",
        }
        order_clause = order_map.get(orden, order_map["recientes"])
        sql += f" GROUP BY c.id_cliente ORDER BY {order_clause}"
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def create_cliente(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    tipo_doc = (data.get("tipo_documento") or "DNI").strip().upper()
    documento = validate_documento(tipo_doc, data.get("documento", ""))
    nombre = (data.get("razon_social_o_nombre") or "").strip()
    email = validate_email(data.get("email", ""))
    telefono = validate_telefono(data.get("telefono"), required=False)
    direccion = (data.get("direccion") or "").strip()
    riesgo = (data.get("categoria_riesgo") or "Normal").strip()
    crear_acceso = bool(data.get("crear_acceso"))
    password = data.get("password") or "123456"

    if len(nombre) < 3:
        raise ServiceError("El nombre o razón social debe tener al menos 3 caracteres.", 400)
    if riesgo not in ("Normal", "Observado", "Critico"):
        raise ServiceError("Categoría de riesgo inválida.", 400)

    conn = get_connection(db_path)
    try:
        if conn.execute("SELECT 1 FROM clientes WHERE documento = ?", (documento,)).fetchone():
            raise ServiceError(f"Ya existe un cliente registrado con {tipo_doc} {documento}.", 409)

        now = datetime.now().isoformat(timespec="seconds")
        id_usuario = None
        if crear_acceso:
            if conn.execute("SELECT 1 FROM usuarios WHERE email = ?", (email,)).fetchone():
                raise ServiceError("El correo ya está en uso por otro usuario del sistema.", 409)
            cur_u = conn.execute(
                "INSERT INTO usuarios (nombre_completo, email, password_hash, rol, activo, creado_en) VALUES (?, ?, ?, 'cliente', 1, ?)",
                (nombre, email, hash_password(password), now),
            )
            id_usuario = cur_u.lastrowid

        cur = conn.execute(
            """
            INSERT INTO clientes (id_usuario, tipo_documento, documento, razon_social_o_nombre, email, telefono, direccion, categoria_riesgo, activo, creado_en)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (id_usuario, tipo_doc, documento, nombre, email, telefono, direccion, riesgo, now),
        )
        id_cliente = cur.lastrowid
        log_audit(conn, actor["sub"], "CREAR_CLIENTE", "clientes", id_cliente, f"Registrado {tipo_doc} {documento} - {nombre}")
        conn.commit()
        row = conn.execute("SELECT * FROM clientes WHERE id_cliente = ?", (id_cliente,)).fetchone()
        return dict(row)
    finally:
        conn.close()


def update_cliente(db_path, actor: dict[str, Any], id_cliente: int, data: dict[str, Any]) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        actual = conn.execute("SELECT * FROM clientes WHERE id_cliente = ?", (id_cliente,)).fetchone()
        if not actual:
            raise ServiceError("Cliente no encontrado.", 404)
        tipo_doc = (data.get("tipo_documento") or actual["tipo_documento"]).strip().upper()
        documento = validate_documento(tipo_doc, data.get("documento") or actual["documento"])
        nombre = (data.get("razon_social_o_nombre") or actual["razon_social_o_nombre"]).strip()
        if len(nombre) < 3:
            raise ServiceError("El nombre o razón social debe tener al menos 3 caracteres.", 400)
        email = validate_email(data.get("email") or actual["email"])
        tel_in = data.get("telefono") if "telefono" in data else actual["telefono"]
        telefono = validate_telefono(tel_in, required=False)
        direccion = (data.get("direccion") if data.get("direccion") is not None else actual["direccion"]) or ""
        riesgo = (data.get("categoria_riesgo") or actual["categoria_riesgo"]).strip()
        activo = int(data["activo"]) if "activo" in data else actual["activo"]

        dup = conn.execute("SELECT 1 FROM clientes WHERE documento = ? AND id_cliente != ?", (documento, id_cliente)).fetchone()
        if dup:
            raise ServiceError(f"Otro cliente ya tiene registrado el documento {documento}.", 409)

        conn.execute(
            """
            UPDATE clientes
            SET tipo_documento=?, documento=?, razon_social_o_nombre=?, email=?, telefono=?, direccion=?, categoria_riesgo=?, activo=?
            WHERE id_cliente=?
            """,
            (tipo_doc, documento, nombre, email, telefono, direccion, riesgo, activo, id_cliente),
        )
        if data.get("crear_acceso") and not actual["id_usuario"]:
            existing_u = conn.execute("SELECT id_usuario FROM usuarios WHERE LOWER(email) = ?", (email.lower(),)).fetchone()
            if existing_u:
                id_usuario = existing_u["id_usuario"]
            else:
                cur_u = conn.execute(
                    "INSERT INTO usuarios (nombre_completo, email, password_hash, rol, activo, creado_en) VALUES (?, ?, ?, 'cliente', 1, ?)",
                    (nombre, email, hash_password("123456"), datetime.now().isoformat(timespec="seconds")),
                )
                id_usuario = cur_u.lastrowid
            conn.execute("UPDATE clientes SET id_usuario = ? WHERE id_cliente = ?", (id_usuario, id_cliente))
        log_audit(conn, actor["sub"], "ACTUALIZAR_CLIENTE", "clientes", id_cliente, f"Actualizado {nombre}")
        conn.commit()
        return dict(conn.execute("SELECT * FROM clientes WHERE id_cliente = ?", (id_cliente,)).fetchone())
    finally:
        conn.close()


def delete_cliente(db_path, actor: dict[str, Any], id_cliente: int) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        actual = conn.execute("SELECT * FROM clientes WHERE id_cliente = ?", (id_cliente,)).fetchone()
        if not actual:
            raise ServiceError("Cliente no encontrado.", 404)
        fac_cnt = conn.execute("SELECT COUNT(*) FROM facturas WHERE id_cliente = ?", (id_cliente,)).fetchone()[0]
        if fac_cnt > 0:
            raise ServiceError("No se puede eliminar este cliente porque tiene facturas registradas.", 409)
        conn.execute("DELETE FROM clientes WHERE id_cliente = ?", (id_cliente,))
        log_audit(conn, actor["sub"], "ELIMINAR_CLIENTE", "clientes", id_cliente, f"Eliminado {actual['razon_social_o_nombre']}")
        conn.commit()
        return {"deleted": True, "id_cliente": id_cliente}
    finally:
        conn.close()


def get_cliente_detalle(db_path, id_cliente: int) -> dict[str, Any]:
    """Devuelve ficha 360° del cliente: datos, facturas enriquecidas, pagos y gestiones."""
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        cli = conn.execute("SELECT * FROM clientes WHERE id_cliente = ?", (id_cliente,)).fetchone()
        if not cli:
            raise ServiceError("Cliente no encontrado.", 404)

        facturas = [
            enrich_factura(r, cfg)
            for r in conn.execute(
                """
                SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.documento AS cliente_documento,
                       c.tipo_documento AS cliente_tipo_doc, c.email AS cliente_email, c.telefono AS cliente_telefono
                FROM facturas f JOIN clientes c ON c.id_cliente = f.id_cliente
                WHERE f.id_cliente = ?
                ORDER BY f.fecha_vencimiento ASC
                """,
                (id_cliente,),
            ).fetchall()
        ]
        pagos = [
            dict(r)
            for r in conn.execute(
                """
                SELECT p.*, f.numero_factura
                FROM pagos p JOIN facturas f ON f.id_factura = p.id_factura
                WHERE f.id_cliente = ?
                ORDER BY p.id_pago DESC
                """,
                (id_cliente,),
            ).fetchall()
        ]
        gestiones = [
            dict(r)
            for r in conn.execute(
                """
                SELECT g.*, f.numero_factura, u.nombre_completo AS cobrador_nombre
                FROM gestiones_cobranza g
                JOIN facturas f ON f.id_factura = g.id_factura
                JOIN usuarios u ON u.id_usuario = g.id_cobrador
                WHERE g.id_cliente = ?
                ORDER BY g.id_gestion DESC
                """,
                (id_cliente,),
            ).fetchall()
        ]
        deuda_total = round(sum(float(f["saldo_pendiente"]) for f in facturas if f["estado"] in ("pendiente", "pagada_parcial")), 2)
        total_pagado = round(sum(float(p["monto_pagado"]) for p in pagos), 2)
        return {
            "cliente": dict(cli),
            "resumen": {
                "deuda_total": deuda_total,
                "total_pagado": total_pagado,
                "total_facturas": len(facturas),
            },
            "facturas": facturas,
            "pagos": pagos,
            "gestiones": gestiones,
        }
    finally:
        conn.close()


def list_usuarios(db_path) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        rows = conn.execute(
            "SELECT id_usuario, nombre_completo, email, rol, activo, creado_en FROM usuarios ORDER BY id_usuario ASC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def create_usuario(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    nombre = (data.get("nombre_completo") or "").strip()
    email = validate_email(data.get("email", ""))
    rol = (data.get("rol") or "").strip()
    password = data.get("password") or ""

    if len(nombre) < 3:
        raise ServiceError("Nombre completo requerido (mínimo 3 caracteres).", 400)
    if rol not in ROLES_VALIDOS:
        raise ServiceError("Rol inválido.", 400)
    if len(password) < 6:
        raise ServiceError("La contraseña debe tener mínimo 6 caracteres.", 400)

    conn = get_connection(db_path)
    try:
        if conn.execute("SELECT 1 FROM usuarios WHERE email = ?", (email,)).fetchone():
            raise ServiceError("Ya existe un usuario con ese correo electrónico.", 409)
        now = datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO usuarios (nombre_completo, email, password_hash, rol, activo, creado_en) VALUES (?, ?, ?, ?, 1, ?)",
            (nombre, email, hash_password(password), rol, now),
        )
        uid = cur.lastrowid
        log_audit(conn, actor["sub"], "CREAR_USUARIO", "usuarios", uid, f"Creado usuario {email} con rol {rol}")
        conn.commit()
        return dict(conn.execute("SELECT id_usuario, nombre_completo, email, rol, activo, creado_en FROM usuarios WHERE id_usuario = ?", (uid,)).fetchone())
    finally:
        conn.close()


def toggle_usuario(db_path, actor: dict[str, Any], id_usuario: int, activo: int) -> dict[str, Any]:
    if int(actor["sub"]) == id_usuario and int(activo) == 0:
        raise ServiceError("No puede desactivar su propia cuenta activa.", 400)
    conn = get_connection(db_path)
    try:
        row = conn.execute("SELECT * FROM usuarios WHERE id_usuario = ?", (id_usuario,)).fetchone()
        if not row:
            raise ServiceError("Usuario no encontrado.", 404)
        conn.execute("UPDATE usuarios SET activo = ? WHERE id_usuario = ?", (1 if int(activo) else 0, id_usuario))
        log_audit(conn, actor["sub"], "ESTADO_USUARIO", "usuarios", id_usuario, f"Activo={activo}")
        conn.commit()
        return dict(conn.execute("SELECT id_usuario, nombre_completo, email, rol, activo, creado_en FROM usuarios WHERE id_usuario = ?", (id_usuario,)).fetchone())
    finally:
        conn.close()


def update_usuario(db_path, actor: dict[str, Any], id_usuario: int, data: dict[str, Any]) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        actual = conn.execute("SELECT * FROM usuarios WHERE id_usuario = ?", (id_usuario,)).fetchone()
        if not actual:
            raise ServiceError("Usuario no encontrado.", 404)
        nombre = (data.get("nombre_completo") or actual["nombre_completo"]).strip()
        if len(nombre) < 3:
            raise ServiceError("El nombre completo debe tener al menos 3 caracteres.", 400)
        email = validate_email(data.get("email") or actual["email"])
        rol = (data.get("rol") or actual["rol"]).strip()
        if rol not in ("admin", "jefe_cobranza", "cobrador", "cliente"):
            raise ServiceError("Rol de usuario inválido.", 400)
        dup = conn.execute("SELECT 1 FROM usuarios WHERE email = ? AND id_usuario != ?", (email, id_usuario)).fetchone()
        if dup:
            raise ServiceError("Ya existe otro usuario con ese correo.", 409)
        password = (data.get("password") or "").strip()
        if password:
            if len(password) < 6:
                raise ServiceError("La contraseña debe tener al menos 6 caracteres.", 400)
            conn.execute(
                "UPDATE usuarios SET nombre_completo=?, email=?, rol=?, password_hash=? WHERE id_usuario=?",
                (nombre, email, rol, hash_password(password), id_usuario),
            )
        else:
            conn.execute(
                "UPDATE usuarios SET nombre_completo=?, email=?, rol=? WHERE id_usuario=?",
                (nombre, email, rol, id_usuario),
            )
        log_audit(conn, actor["sub"], "ACTUALIZAR_USUARIO", "usuarios", id_usuario, f"Actualizado {nombre} ({rol})")
        conn.commit()
        return dict(conn.execute("SELECT id_usuario, nombre_completo, email, rol, activo, creado_en FROM usuarios WHERE id_usuario = ?", (id_usuario,)).fetchone())
    finally:
        conn.close()


# --- Facturas ---

def list_facturas(db_path, actor: dict[str, Any], estado: str = "", clasificacion: str = "", q: str = "") -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        sql = """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.documento AS cliente_documento,
                   c.tipo_documento AS cliente_tipo_doc, c.email AS cliente_email, c.telefono AS cliente_telefono,
                   c.id_usuario AS cliente_id_usuario
            FROM facturas f
            JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE 1=1
        """
        params: list[Any] = []
        if actor["rol"] == "cliente":
            sql += " AND c.id_usuario = ?"
            params.append(actor["sub"])
        if estado.strip():
            sql += " AND f.estado = ?"
            params.append(estado.strip())
        if q.strip():
            like = f"%{q.strip()}%"
            sql += " AND (f.numero_factura LIKE ? OR f.concepto LIKE ? OR c.documento LIKE ? OR c.razon_social_o_nombre LIKE ?)"
            params.extend([like, like, like, like])
        sql += " ORDER BY CASE WHEN f.estado IN ('pendiente','pagada_parcial') THEN 0 ELSE 1 END, f.fecha_vencimiento ASC"

        rows = [enrich_factura(r, cfg) for r in conn.execute(sql, params).fetchall()]
        if clasificacion.strip():
            rows = [r for r in rows if r["clasificacion"].lower() == clasificacion.strip().lower()]
        return rows
    finally:
        conn.close()


def create_factura(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    id_cliente = parse_positive_int(data.get("id_cliente"), "cliente")
    numero_factura = (data.get("numero_factura") or "").strip().upper()
    concepto = (data.get("concepto") or "").strip()
    categoria = (data.get("categoria") or "Servicios").strip()
    fecha_emision = (data.get("fecha_emision") or today_pe().isoformat()).strip()
    fecha_vencimiento = (data.get("fecha_vencimiento") or "").strip()
    observaciones = (data.get("observaciones") or "").strip()
    monto_total = parse_money(data.get("monto_total", 0), "monto_total")

    if len(concepto) < 3:
        raise ServiceError("Ingrese el concepto de la factura.", 400)
    if monto_total <= 0:
        raise ServiceError("El monto total de la factura debe ser mayor a 0.", 400)
    if monto_total > 1_000_000:
        raise ServiceError("El monto máximo permitido por factura es S/ 1,000,000.00.", 400)

    try:
        d_emi = date.fromisoformat(fecha_emision)
        d_ven = date.fromisoformat(fecha_vencimiento)
    except ValueError:
        raise ServiceError("Formato de fechas inválido (use YYYY-MM-DD).", 400)
    hoy = today_pe()
    if d_emi != hoy:
        raise ServiceError("La fecha de emisión debe corresponder a la fecha actual (hoy).", 400)
    if d_ven < d_emi:
        raise ServiceError("La fecha de vencimiento no puede ser anterior a la fecha de emisión.", 400)
    if (d_ven - d_emi).days > 180:
        raise ServiceError("La fecha de vencimiento no puede superar los 180 días desde la emisión.", 400)

    conn = get_connection(db_path)
    try:
        cli = conn.execute("SELECT * FROM clientes WHERE id_cliente = ? AND activo = 1", (id_cliente,)).fetchone()
        if not cli:
            raise ServiceError("El cliente seleccionado no existe o está inactivo.", 404)
        if cli["categoria_riesgo"] == "Critico":
            raise ServiceError(
                "No se puede emitir una nueva factura: el cliente tiene riesgo Crítico (mal historial). Regularice su situación primero.",
                409,
            )

        if not numero_factura:
            nxt = conn.execute("SELECT COALESCE(MAX(id_factura), 0) + 101 AS n FROM facturas").fetchone()["n"]
            numero_factura = f"F001-{nxt:05d}"

        if conn.execute("SELECT 1 FROM facturas WHERE numero_factura = ?", (numero_factura,)).fetchone():
            raise ServiceError(f"El número de factura {numero_factura} ya existe.", 409)

        now = datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            """
            INSERT INTO facturas (
                numero_factura, id_cliente, id_registrado_por, concepto, categoria,
                fecha_emision, fecha_vencimiento, monto_total, saldo_pendiente, estado, observaciones, creado_en
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?)
            """,
            (numero_factura, id_cliente, actor["sub"], concepto, categoria, fecha_emision, fecha_vencimiento, monto_total, monto_total, observaciones, now),
        )
        fid = cur.lastrowid
        log_audit(conn, actor["sub"], "CREAR_FACTURA", "facturas", fid, f"Factura {numero_factura} por S/ {monto_total:.2f}")
        conn.commit()
        cfg = get_empresa_config(conn)
        row = conn.execute(
            """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.documento AS cliente_documento,
                   c.tipo_documento AS cliente_tipo_doc, c.email AS cliente_email, c.telefono AS cliente_telefono
            FROM facturas f JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE f.id_factura = ?
            """,
            (fid,),
        ).fetchone()
        return enrich_factura(row, cfg)
    finally:
        conn.close()


def get_factura_detalle(db_path, actor: dict[str, Any], id_factura: int) -> dict[str, Any]:
    """Devuelve detalle completo de una factura, sus abonos y gestiones."""
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        row = conn.execute(
            """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.documento AS cliente_documento,
                   c.tipo_documento AS cliente_tipo_doc, c.email AS cliente_email, c.telefono AS cliente_telefono,
                   c.id_usuario AS cliente_id_usuario
            FROM facturas f JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE f.id_factura = ?
            """,
            (id_factura,),
        ).fetchone()
        if not row:
            raise ServiceError("Factura no encontrada.", 404)
        if actor["rol"] == "cliente" and row["cliente_id_usuario"] != actor["sub"]:
            raise ServiceError("No tiene permisos para ver esta factura.", 403)
        pagos = [
            dict(r)
            for r in conn.execute(
                """
                SELECT p.*, u.nombre_completo AS registrado_por
                FROM pagos p JOIN usuarios u ON u.id_usuario = p.id_usuario_registro
                WHERE p.id_factura = ? ORDER BY p.id_pago DESC
                """,
                (id_factura,),
            ).fetchall()
        ]
        gestiones = [
            dict(r)
            for r in conn.execute(
                """
                SELECT g.*, u.nombre_completo AS cobrador_nombre
                FROM gestiones_cobranza g JOIN usuarios u ON u.id_usuario = g.id_cobrador
                WHERE g.id_factura = ? ORDER BY g.id_gestion DESC
                """,
                (id_factura,),
            ).fetchall()
        ]
        return {"factura": enrich_factura(row, cfg), "pagos": pagos, "gestiones": gestiones}
    finally:
        conn.close()


def anular_factura(db_path, actor: dict[str, Any], id_factura: int) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        f = conn.execute("SELECT * FROM facturas WHERE id_factura = ?", (id_factura,)).fetchone()
        if not f:
            raise ServiceError("Factura no encontrada.", 404)
        pagos_cnt = conn.execute("SELECT COUNT(*) AS c FROM pagos WHERE id_factura = ?", (id_factura,)).fetchone()["c"]
        if pagos_cnt > 0:
            raise ServiceError("No se puede anular una factura que ya registra pagos confirmados.", 409)
        if f["estado"] == "anulada":
            raise ServiceError("La factura ya está anulada.", 409)
        conn.execute("UPDATE facturas SET estado = 'anulada', saldo_pendiente = 0 WHERE id_factura = ?", (id_factura,))
        recalcular_riesgo_cliente(conn, f["id_cliente"])
        log_audit(conn, actor["sub"], "ANULAR_FACTURA", "facturas", id_factura, f"Anulada {f['numero_factura']}")
        conn.commit()
        cfg = get_empresa_config(conn)
        row = conn.execute(
            """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.documento AS cliente_documento,
                   c.tipo_documento AS cliente_tipo_doc, c.email AS cliente_email, c.telefono AS cliente_telefono
            FROM facturas f JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE f.id_factura = ?
            """,
            (id_factura,),
        ).fetchone()
        return enrich_factura(row, cfg)
    finally:
        conn.close()


# --- Pagos y Confirmación por Correo (R-05, R-06) ---

def list_pagos(db_path, actor: dict[str, Any], q: str = "", metodo: str = "") -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        sql = """
            SELECT p.*, f.numero_factura, f.concepto, f.monto_total AS factura_total, f.saldo_pendiente AS factura_saldo,
                   c.razon_social_o_nombre AS cliente_nombre, c.documento AS cliente_documento,
                   u.nombre_completo AS registrado_por_nombre
            FROM pagos p
            JOIN facturas f ON f.id_factura = p.id_factura
            JOIN clientes c ON c.id_cliente = f.id_cliente
            JOIN usuarios u ON u.id_usuario = p.id_usuario_registro
            WHERE 1=1
        """
        params: list[Any] = []
        if actor["rol"] == "cliente":
            sql += " AND c.id_usuario = ?"
            params.append(actor["sub"])
        if metodo.strip():
            sql += " AND p.metodo_pago = ?"
            params.append(metodo.strip())
        if q.strip():
            like = f"%{q.strip()}%"
            sql += " AND (p.codigo_operacion LIKE ? OR f.numero_factura LIKE ? OR c.razon_social_o_nombre LIKE ? OR c.documento LIKE ?)"
            params.extend([like, like, like, like])
        sql += " ORDER BY p.id_pago DESC"
        return [dict(r) for r in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()


def registrar_pago(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    id_factura = parse_positive_int(data.get("id_factura"), "factura")
    metodo_pago = (data.get("metodo_pago") or "").strip()
    referencia = (data.get("referencia_externa") or "").strip()
    observacion = (data.get("observacion") or "").strip()
    monto = parse_money(data.get("monto_pagado", 0), "monto_pagado")

    if monto <= 0:
        raise ServiceError("El monto pagado debe ser mayor a S/ 0.00.", 400)
    if metodo_pago not in ("Transferencia", "Yape/Plin", "Tarjeta", "Efectivo"):
        raise ServiceError("Método de pago inválido.", 400)

    conn = get_connection(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        factura = conn.execute(
            """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.email AS cliente_email,
                   c.documento AS cliente_documento, c.id_usuario AS cliente_id_usuario
            FROM facturas f JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE f.id_factura = ?
            """,
            (id_factura,),
        ).fetchone()
        if not factura:
            raise ServiceError("Factura no encontrada.", 404)

        if actor["rol"] == "cliente" and factura["cliente_id_usuario"] != actor["sub"]:
            raise ServiceError("No tiene permisos para pagar facturas de otro cliente.", 403)

        if factura["estado"] in ("pagada", "anulada"):
            raise ServiceError(f"La factura {factura['numero_factura']} ya se encuentra en estado '{factura['estado']}'.", 409)

        saldo_actual = round(float(factura["saldo_pendiente"]), 2)
        if monto > saldo_actual:
            raise ServiceError(f"El monto (S/ {monto:.2f}) excede el saldo pendiente (S/ {saldo_actual:.2f}).", 400)

        nuevo_saldo = round(saldo_actual - monto, 2)
        nuevo_estado = "pagada" if nuevo_saldo <= 0 else "pagada_parcial"
        if nuevo_saldo < 0.01:
            nuevo_saldo = 0.0
            nuevo_estado = "pagada"

        seq = conn.execute("SELECT COALESCE(MAX(id_pago), 0) + 1 AS n FROM pagos").fetchone()["n"]
        codigo_op = f"PAG-{date.today().year}-{seq:04d}"
        now = datetime.now().isoformat(timespec="seconds")
        es_cliente = actor["rol"] == "cliente"
        estado_pago_inicial = "pendiente" if es_cliente else "confirmado"

        cur_p = conn.execute(
            """
            INSERT INTO pagos (
                codigo_operacion, id_factura, id_usuario_registro, monto_pagado,
                metodo_pago, referencia_externa, fecha_pago, estado, observacion
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (codigo_op, id_factura, actor["sub"], monto, metodo_pago, referencia or f"REF-{seq:05d}", now, estado_pago_inicial, observacion),
        )
        id_pago = cur_p.lastrowid
        cfg = get_empresa_config(conn)

        if es_cliente:
            jefe_email = cfg.get("email_jefe_cobranza") or "jefe@cobranzajaen.pe"
            payload_pend = {
                "evento": "pago_pendiente_validacion",
                "codigo_operacion": codigo_op,
                "numero_factura": factura["numero_factura"],
                "cliente": factura["cliente_nombre"],
                "monto_pagado": monto,
                "metodo_pago": metodo_pago,
            }
            n_jefe = enviar_notificacion_correo(
                conn,
                id_cliente=factura["id_cliente"],
                id_factura=id_factura,
                id_pago=id_pago,
                destinatario_email=jefe_email,
                rol_destinatario="jefe_cobranza",
                tipo="confirmacion_pago",
                asunto=f"[Por Validar] Pago {codigo_op} de {factura['cliente_nombre']}",
                cuerpo=(
                    f"El cliente {factura['cliente_nombre']} reportó un pago {codigo_op} por S/ {monto:.2f} ({metodo_pago}, Ref: {referencia or '-'}).\n"
                    f"Factura: {factura['numero_factura']}. Ingrese al panel administrativo para confirmarlo o rechazarlo."
                ),
                payload=payload_pend,
                db_path=db_path,
            )
            log_audit(
                conn,
                actor["sub"],
                "REPORTAR_PAGO_CLIENTE",
                "pagos",
                id_pago,
                f"Cliente reportó pago {codigo_op} por S/ {monto:.2f} (pendiente de validación)",
                valores_anteriores={"saldo_pendiente": saldo_actual},
                valores_nuevos={"estado_pago": "pendiente", "monto_reportado": monto},
            )
            conn.commit()
            return {
                "ok": True,
                "mensaje": "Pago registrado en estado PENDIENTE. El saldo se actualizará cuando el administrador valide el abono.",
                "pago": {
                    "id_pago": id_pago,
                    "codigo_operacion": codigo_op,
                    "id_factura": id_factura,
                    "numero_factura": factura["numero_factura"],
                    "monto_pagado": monto,
                    "metodo_pago": metodo_pago,
                    "nuevo_saldo": saldo_actual,
                    "estado_factura": factura["estado"],
                    "estado_pago": "pendiente",
                },
                "notificaciones": [n_jefe],
            }

        conn.execute(
            "UPDATE facturas SET saldo_pendiente = ?, estado = ? WHERE id_factura = ?",
            (nuevo_saldo, nuevo_estado, id_factura),
        )
        recalcular_riesgo_cliente(conn, factura["id_cliente"])
        payload = {
            "evento": "confirmacion_pago",
            "codigo_operacion": codigo_op,
            "numero_factura": factura["numero_factura"],
            "cliente": factura["cliente_nombre"],
            "documento": factura["cliente_documento"],
            "monto_pagado": monto,
            "metodo_pago": metodo_pago,
            "nuevo_saldo": nuevo_saldo,
            "estado_factura": nuevo_estado,
        }

        # Notificación al Cliente (R-06)
        n_cli = enviar_notificacion_correo(
            conn,
            id_cliente=factura["id_cliente"],
            id_factura=id_factura,
            id_pago=id_pago,
            destinatario_email=factura["cliente_email"],
            rol_destinatario="cliente",
            tipo="confirmacion_pago",
            asunto=f"Confirmación de pago {codigo_op} - Factura {factura['numero_factura']}",
            cuerpo=(
                f"Estimado(a) {factura['cliente_nombre']},\n\n"
                f"Confirmamos la recepción de su pago {codigo_op} por S/ {monto:.2f} mediante {metodo_pago}.\n"
                f"Factura: {factura['numero_factura']} | Nuevo saldo pendiente: S/ {nuevo_saldo:.2f} ({nuevo_estado}).\n"
                f"Adjuntamos su constancia oficial de pago en formato PDF.\n\n"
                f"Atentamente,\n{cfg.get('nombre_empresa', 'Área de Cobranzas')}"
            ),
            payload=payload,
            db_path=db_path,
            attach_pago_id=id_pago,
            actor_for_pdf=actor,
        )

        # Notificación al Jefe de Cobranzas (R-06)
        jefe_email = cfg.get("email_jefe_cobranza") or "jefe@cobranzajaen.pe"
        n_jefe = enviar_notificacion_correo(
            conn,
            id_cliente=factura["id_cliente"],
            id_factura=id_factura,
            id_pago=id_pago,
            destinatario_email=jefe_email,
            rol_destinatario="jefe_cobranza",
            tipo="confirmacion_pago",
            asunto=f"[Cobranza] Pago validado {codigo_op} ({factura['numero_factura']})",
            cuerpo=(
                f"Se validó el pago {codigo_op} del cliente {factura['cliente_nombre']} ({factura['cliente_documento']}).\n"
                f"Monto: S/ {monto:.2f} | Método: {metodo_pago} | Saldo restante: S/ {nuevo_saldo:.2f}."
            ),
            payload=payload,
            db_path=db_path,
        )

        log_audit(conn, actor["sub"], "REGISTRAR_PAGO", "pagos", id_pago, f"Pago {codigo_op} S/ {monto:.2f} a {factura['numero_factura']}")
        conn.commit()
        return {
            "ok": True,
            "mensaje": "Pago registrado y confirmaciones enviadas vía correo.",
            "pago": {
                "id_pago": id_pago,
                "codigo_operacion": codigo_op,
                "id_factura": id_factura,
                "numero_factura": factura["numero_factura"],
                "monto_pagado": monto,
                "metodo_pago": metodo_pago,
                "nuevo_saldo": nuevo_saldo,
                "estado_factura": nuevo_estado,
                "fecha_pago": now,
                "comprobante_url": f"/api/v1/pagos/{id_pago}/comprobante.pdf",
            },
            "notificaciones": [n_cli, n_jefe],
        }
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# --- Gestiones de Cobranza y Recordatorios (R-04) ---

def list_gestiones(db_path) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        rows = conn.execute(
            """
            SELECT g.*, f.numero_factura, f.saldo_pendiente, c.razon_social_o_nombre AS cliente_nombre,
                   c.documento AS cliente_documento, u.nombre_completo AS cobrador_nombre
            FROM gestiones_cobranza g
            JOIN facturas f ON f.id_factura = g.id_factura
            JOIN clientes c ON c.id_cliente = g.id_cliente
            JOIN usuarios u ON u.id_usuario = g.id_cobrador
            ORDER BY g.id_gestion DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def create_gestion(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    id_factura = parse_positive_int(data.get("id_factura"), "factura")
    canal = (data.get("canal") or "Llamada").strip()
    resultado = (data.get("resultado") or "").strip()
    fecha_compromiso = (data.get("fecha_compromiso") or "").strip() or None
    observaciones = (data.get("observaciones") or "").strip()

    if fecha_compromiso:
        try:
            d_comp = date.fromisoformat(fecha_compromiso)
        except ValueError:
            raise ServiceError("Formato de fecha de compromiso inválido (use YYYY-MM-DD).", 400)
        hoy = today_pe()
        if d_comp < hoy:
            raise ServiceError("La fecha de compromiso no puede ser anterior a hoy.", 400)
        if (d_comp - hoy).days > 30:
            raise ServiceError("La fecha de compromiso no puede superar los 30 días desde hoy.", 400)
    if canal not in ("Llamada", "WhatsApp", "Correo", "Visita"):
        raise ServiceError("Canal de contacto inválido.", 400)
    if len(resultado) < 3:
        raise ServiceError("Indique el resultado de la gestión.", 400)

    conn = get_connection(db_path)
    try:
        f = conn.execute("SELECT * FROM facturas WHERE id_factura = ?", (id_factura,)).fetchone()
        if not f:
            raise ServiceError("Factura no encontrada.", 404)
        now = datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            """
            INSERT INTO gestiones_cobranza (id_factura, id_cliente, id_cobrador, canal, resultado, fecha_compromiso, observaciones, fecha_gestion)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (id_factura, f["id_cliente"], actor["sub"], canal, resultado, fecha_compromiso, observaciones, now),
        )
        gid = cur.lastrowid
        log_audit(conn, actor["sub"], "REGISTRAR_GESTION", "gestiones_cobranza", gid, f"Contacto {canal} para {f['numero_factura']}")
        conn.commit()
        return dict(conn.execute("SELECT * FROM gestiones_cobranza WHERE id_gestion = ?", (gid,)).fetchone())
    finally:
        conn.close()


def enviar_recordatorio_factura(db_path, actor: dict[str, Any], id_factura: int) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        f = conn.execute(
            """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.email AS cliente_email, c.documento AS cliente_documento
            FROM facturas f JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE f.id_factura = ?
            """,
            (id_factura,),
        ).fetchone()
        if not f:
            raise ServiceError("Factura no encontrada.", 404)
        if f["estado"] in ("pagada", "anulada"):
            raise ServiceError("No se puede enviar recordatorio sobre una factura pagada o anulada.", 409)

        notif = enviar_notificacion_correo(
            conn,
            id_cliente=f["id_cliente"],
            id_factura=id_factura,
            destinatario_email=f["cliente_email"],
            rol_destinatario="cliente",
            tipo="recordatorio_cobro",
            asunto=f"Estado de cuenta - Comprobante {f['numero_factura']} ({f['cliente_nombre']})",
            cuerpo=(
                f"Hola {f['cliente_nombre']},\n\n"
                f"Te compartimos en el archivo PDF adjunto el detalle de tu comprobante {f['numero_factura']} ({f['concepto']}), "
                f"con fecha de vencimiento {f['fecha_vencimiento']} y saldo pendiente de S/ {float(f['saldo_pendiente']):.2f}.\n\n"
                f"Si ya realizaste tu pago o tienes alguna consulta, puedes responder a este correo o escribirnos al +51 948 307 099.\n\n"
                f"Saludos cordiales,\n{cfg.get('nombre_empresa')}"
            ),
            payload={
                "evento": "recordatorio_cobro",
                "numero_factura": f["numero_factura"],
                "saldo_pendiente": float(f["saldo_pendiente"]),
                "fecha_vencimiento": f["fecha_vencimiento"],
            },
            db_path=db_path,
            attach_factura_id=id_factura,
        )
        now = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            """
            INSERT INTO gestiones_cobranza (id_factura, id_cliente, id_cobrador, canal, resultado, observaciones, fecha_gestion)
            VALUES (?, ?, ?, 'Correo', 'Recordatorio enviado', ?, ?)
            """,
            (id_factura, f["id_cliente"], actor["sub"], f"Recordatorio enviado a {f['cliente_email']}", now),
        )
        log_audit(conn, actor["sub"], "ENVIAR_RECORDATORIO", "facturas", id_factura, f"Recordatorio enviado a {f['cliente_email']}")
        conn.commit()
        return {"ok": True, "notificacion": notif}
    finally:
        conn.close()


# --- Dashboard, Notificaciones, Auditoría y Configuración ---

def get_dashboard(db_path, actor: dict[str, Any]) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        facturas = list_facturas(db_path, actor)
        pagos = list_pagos(db_path, actor)

        total_emitido = round(sum(float(f["monto_total"]) for f in facturas if f["estado"] != "anulada"), 2)
        total_pendiente = round(sum(float(f["saldo_pendiente"]) for f in facturas if f["estado"] in ("pendiente", "pagada_parcial")), 2)
        total_recaudado = round(sum(float(p["monto_pagado"]) for p in pagos), 2)
        total_vencido = round(sum(float(f["saldo_pendiente"]) for f in facturas if f["clasificacion"] in ("Vencida", "Crítica")), 2)

        por_clasificacion = {"Vigente": 0, "Por vencer": 0, "Vencida": 0, "Crítica": 0, "Pagada": 0}
        montos_clasificacion = {"Vigente": 0.0, "Por vencer": 0.0, "Vencida": 0.0, "Crítica": 0.0, "Pagada": 0.0}
        for f in facturas:
            cl = f["clasificacion"]
            if cl in por_clasificacion:
                por_clasificacion[cl] += 1
                montos_clasificacion[cl] = round(
                    montos_clasificacion[cl] + (float(f["monto_total"]) if cl == "Pagada" else float(f["saldo_pendiente"])),
                    2,
                )

        por_metodo: dict[str, float] = {}
        for p in pagos:
            m = p["metodo_pago"]
            por_metodo[m] = round(por_metodo.get(m, 0.0) + float(p["monto_pagado"]), 2)

        tasa_recuperacion = round((total_recaudado / total_emitido) * 100, 1) if total_emitido > 0 else 0.0
        total_clientes = conn.execute("SELECT COUNT(*) AS c FROM clientes WHERE activo = 1").fetchone()["c"]
        if actor["rol"] == "cliente":
            notif_count = conn.execute(
                "SELECT COUNT(*) AS c FROM notificaciones WHERE destinatario_email = ?",
                (actor["email"],),
            ).fetchone()["c"]
        else:
            notif_count = conn.execute("SELECT COUNT(*) AS c FROM notificaciones").fetchone()["c"]

        return {
            "empresa": cfg.get("nombre_empresa"),
            "version": cfg.get("version_sistema", "1.2.0"),
            "kpis": {
                "total_emitido": total_emitido,
                "total_pendiente": total_pendiente,
                "total_recaudado": total_recaudado,
                "total_vencido": total_vencido,
                "tasa_recuperacion": tasa_recuperacion,
                "total_clientes": total_clientes,
                "facturas_activas": sum(1 for f in facturas if f["estado"] in ("pendiente", "pagada_parcial")),
                "facturas_criticas_o_vencidas": por_clasificacion["Vencida"] + por_clasificacion["Crítica"],
                "notificaciones_emitidas": notif_count,
            },
            "por_clasificacion": por_clasificacion,
            "montos_clasificacion": montos_clasificacion,
            "por_metodo": por_metodo,
            "proximas_vencer": [f for f in facturas if f["clasificacion"] in ("Crítica", "Vencida", "Por vencer")][:6],
            "ultimos_pagos": pagos[:5],
        }
    finally:
        conn.close()


_GMAIL_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}


def get_gmail_inbox(limit: int = 5, force: bool = False) -> dict[str, Any]:
    """Consulta la bandeja real de Gmail con caché de 60s para navegación instantánea."""
    bridge_url = (os.environ.get("GMAIL_BRIDGE_URL") or "").strip()
    if not bridge_url:
        return {"ok": True, "configured": False, "unread": 0, "items": []}
    now_ts = datetime.now().timestamp()
    if not force and _GMAIL_CACHE["data"] is not None and (now_ts - _GMAIL_CACHE["ts"]) < 60:
        return _GMAIL_CACHE["data"]
    bridge_secret = (os.environ.get("GMAIL_BRIDGE_SECRET") or "cobranzapro-jaen-2026").strip()
    sep = "&" if "?" in bridge_url else "?"
    url = f"{bridge_url}{sep}limit={int(limit)}&secret={urllib.parse.quote(bridge_secret)}"
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8") or "{}")
            if not data.get("ok"):
                return {"ok": False, "configured": True, "error": data.get("error") or "Error leyendo Gmail", "items": []}
            res = {
                "ok": True,
                "configured": True,
                "unread": int(data.get("unread") or 0),
                "items": data.get("items") or [],
            }
            _GMAIL_CACHE["ts"] = now_ts
            _GMAIL_CACHE["data"] = res
            return res
    except Exception as exc:
        if _GMAIL_CACHE["data"] is not None:
            return _GMAIL_CACHE["data"]
        return {"ok": False, "configured": True, "error": str(exc), "items": []}


def list_notificaciones(db_path, actor: dict[str, Any], tipo: str = "", q: str = "") -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        sql = "SELECT * FROM notificaciones WHERE 1=1"
        params: list[Any] = []
        if actor["rol"] == "cliente":
            cli_row = conn.execute("SELECT id_cliente FROM clientes WHERE id_usuario = ?", (actor["sub"],)).fetchone()
            if cli_row:
                sql += " AND (destinatario_email = ? OR id_cliente = ?)"
                params.extend([actor["email"], cli_row["id_cliente"]])
            else:
                sql += " AND destinatario_email = ?"
                params.append(actor["email"])
        if tipo.strip():
            sql += " AND tipo = ?"
            params.append(tipo.strip())
        if q.strip():
            like = f"%{q.strip()}%"
            sql += " AND (destinatario_email LIKE ? OR asunto LIKE ? OR cuerpo LIKE ?)"
            params.extend([like, like, like])
        sql += " ORDER BY id_notificacion DESC LIMIT 100"
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        for r in rows:
            if r.get("tipo") == "recuperacion_clave" and actor["rol"] != "cliente":
                r["cuerpo"] = "[Contenido confidencial oculto por seguridad: código de recuperación enviado al usuario]"
                r["payload_json"] = "{}"
        return rows
    finally:
        conn.close()


def list_audit_logs(db_path) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        rows = conn.execute(
            """
            SELECT a.*, COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre, COALESCE(u.rol, '-') AS usuario_rol
            FROM audit_logs a
            LEFT JOIN usuarios u ON u.id_usuario = a.id_usuario
            ORDER BY a.id_log DESC LIMIT 120
            """
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def update_empresa_config(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        actual = get_empresa_config(conn)
        nombre_sistema = (data.get("nombre_sistema") or actual.get("nombre_sistema") or "CobranzaPro").strip()
        titulo_hero = (data.get("titulo_hero") or actual.get("titulo_hero") or "Gestión de Cobranzas y Pagos").strip()
        descripcion_hero = (data.get("descripcion_hero") or actual.get("descripcion_hero") or "").strip()
        nombre = (data.get("nombre_empresa") or actual["nombre_empresa"]).strip()
        if len(nombre) < 3 or len(nombre_sistema) < 2:
            raise ServiceError("El nombre del sistema y de la empresa son obligatorios.", 400)
        ruc = validate_documento("RUC", data.get("ruc_empresa") or actual["ruc_empresa"])
        direccion = (data.get("direccion") or actual["direccion"]).strip()
        telefono = (data.get("telefono") or actual["telefono"]).strip()
        email_cob = validate_email(data.get("email_cobranza") or actual["email_cobranza"])
        email_jefe = validate_email(data.get("email_jefe_cobranza") or actual["email_jefe_cobranza"])

        mora = parse_money(data.get("mora_diaria_pct", actual["mora_diaria_pct"]), "mora_diaria_pct")
        if mora < 0 or mora > 10:
            raise ServiceError("La mora diaria debe estar entre 0% y 10%.", 400)

        try:
            dias_alerta = int(data.get("dias_alerta_por_vencer", actual["dias_alerta_por_vencer"]))
            smtp_port = int(data.get("smtp_port") or 587)
        except (TypeError, ValueError):
            raise ServiceError("Días de alerta y puerto SMTP deben ser números enteros.", 400)
        if dias_alerta < 0 or dias_alerta > 90:
            raise ServiceError("Los días de alerta deben estar entre 0 y 90.", 400)
        if smtp_port < 1 or smtp_port > 65535:
            raise ServiceError("Puerto SMTP inválido (1 - 65535).", 400)

        smtp_hab = 1 if data.get("smtp_habilitado") else 0
        smtp_host = (data.get("smtp_host") or "").strip()
        smtp_user = (data.get("smtp_user") or "").strip()
        smtp_pass = data.get("smtp_password") if data.get("smtp_password") else actual.get("smtp_password", "")

        whatsapp_numero = re.sub(r"\D", "", str(data.get("whatsapp_numero") if data.get("whatsapp_numero") is not None else actual.get("whatsapp_numero", "51948307099")))[:15]
        whatsapp_api_url = (data.get("whatsapp_api_url") if data.get("whatsapp_api_url") is not None else actual.get("whatsapp_api_url", "")).strip()
        whatsapp_api_token = data.get("whatsapp_api_token") if data.get("whatsapp_api_token") else actual.get("whatsapp_api_token", "")
        logo_url = str(data.get("logo_url") if data.get("logo_url") is not None else actual.get("logo_url", "")).strip()
        if len(logo_url) > 450_000:
            raise ServiceError("El logotipo es demasiado pesado (máximo 300 KB).", 400)

        now = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            """
            UPDATE configuracion_empresa
            SET nombre_sistema=?, titulo_hero=?, descripcion_hero=?, nombre_empresa=?, ruc_empresa=?,
                direccion=?, telefono=?, email_cobranza=?, email_jefe_cobranza=?, mora_diaria_pct=?,
                dias_alerta_por_vencer=?, smtp_habilitado=?, smtp_host=?, smtp_port=?, smtp_user=?,
                smtp_password=?, whatsapp_numero=?, whatsapp_api_url=?, whatsapp_api_token=?, logo_url=?, actualizado_en=?
            WHERE id_config = 1
            """,
            (
                nombre_sistema, titulo_hero, descripcion_hero, nombre, ruc,
                direccion, telefono, email_cob, email_jefe, mora,
                dias_alerta, smtp_hab, smtp_host, smtp_port, smtp_user,
                smtp_pass, whatsapp_numero, whatsapp_api_url, whatsapp_api_token, logo_url, now,
            ),
        )
        log_audit(
            conn,
            actor["sub"],
            "ACTUALIZAR_CONFIG",
            "configuracion_empresa",
            1,
            f"Actualizada configuración de {nombre}",
            valores_anteriores={"nombre_sistema": actual.get("nombre_sistema"), "whatsapp_numero": actual.get("whatsapp_numero")},
            valores_nuevos={"nombre_sistema": nombre_sistema, "whatsapp_numero": whatsapp_numero},
        )
        conn.commit()
        cfg = get_empresa_config(conn)
        cfg.pop("smtp_password", None)
        cfg.pop("whatsapp_api_token", None)
        return cfg
    finally:
        conn.close()


def formatear_base_datos(db_path, actor: dict[str, Any], modo: str) -> dict[str, Any]:
    """Limpia la BD dejando solo al admin actual ('vaciar') o restaura los datos semilla ('restaurar_demo')."""
    if modo not in ("vaciar", "restaurar_demo"):
        raise ServiceError("Modo de formateo inválido. Use 'vaciar' o 'restaurar_demo'.", 400)

    from .database import init_db

    conn = get_connection(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM notificaciones")
        conn.execute("DELETE FROM gestiones_cobranza")
        conn.execute("DELETE FROM pagos")
        conn.execute("DELETE FROM facturas")
        conn.execute("DELETE FROM clientes")
        conn.execute("DELETE FROM audit_logs")
        if modo == "vaciar":
            conn.execute("DELETE FROM usuarios WHERE id_usuario != ?", (actor["sub"],))
            log_audit(conn, actor["sub"], "FORMATEAR_BD", "sistema", 1, "Base de datos vaciada (solo administrador actual)")
            conn.commit()
            return {"ok": True, "mensaje": "Base de datos formateada en limpio. Solo se conservó tu cuenta de administrador."}
        else:
            conn.execute("DELETE FROM usuarios")
            conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    init_db(db_path)
    return {"ok": True, "mensaje": "Datos de demostración restaurados correctamente.", "relogin_sugerido": True}


def validar_pago_admin(db_path, actor: dict[str, Any], id_pago: int, accion: str) -> dict[str, Any]:
    """Confirma o rechaza un pago reportado por el cliente (solo Admin / Jefe de Cobranzas)."""
    if accion not in ("confirmar", "rechazar"):
        raise ServiceError("Acción inválida. Use 'confirmar' o 'rechazar'.", 400)
    conn = get_connection(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        pago = conn.execute(
            """
            SELECT p.*, f.numero_factura, f.saldo_pendiente, f.estado AS estado_factura,
                   f.id_cliente, c.razon_social_o_nombre AS cliente_nombre,
                   c.email AS cliente_email, c.documento AS cliente_documento
            FROM pagos p
            JOIN facturas f ON f.id_factura = p.id_factura
            JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE p.id_pago = ?
            """,
            (id_pago,),
        ).fetchone()
        if not pago:
            raise ServiceError("Pago no encontrado.", 404)
        if pago["estado"] != "pendiente":
            raise ServiceError(f"El pago {pago['codigo_operacion']} ya fue procesado (estado '{pago['estado']}').", 409)

        cfg = get_empresa_config(conn)
        if accion == "rechazar":
            conn.execute("UPDATE pagos SET estado = 'rechazado' WHERE id_pago = ?", (id_pago,))
            enviar_notificacion_correo(
                conn,
                id_cliente=pago["id_cliente"],
                id_factura=pago["id_factura"],
                id_pago=id_pago,
                destinatario_email=pago["cliente_email"],
                rol_destinatario="cliente",
                tipo="confirmacion_pago",
                asunto=f"Pago {pago['codigo_operacion']} observado/rechazado",
                cuerpo=(
                    f"Hola {pago['cliente_nombre']},\n\n"
                    f"Tu reporte de pago {pago['codigo_operacion']} por S/ {float(pago['monto_pagado']):.2f} "
                    f"no pudo ser validado. Comunícate al +{cfg.get('whatsapp_numero', '51948307099')} para revisar el comprobante.\n\n"
                    f"Atentamente,\n{cfg.get('nombre_empresa')}"
                ),
                payload={"evento": "pago_rechazado", "codigo_operacion": pago["codigo_operacion"]},
                db_path=db_path,
            )
            log_audit(
                conn,
                actor["sub"],
                "RECHAZAR_PAGO",
                "pagos",
                id_pago,
                f"Pago {pago['codigo_operacion']} rechazado",
                valores_anteriores={"estado": "pendiente"},
                valores_nuevos={"estado": "rechazado"},
            )
            conn.commit()
            return {"ok": True, "mensaje": f"Pago {pago['codigo_operacion']} rechazado.", "estado": "rechazado"}

        saldo_actual = round(float(pago["saldo_pendiente"]), 2)
        monto = round(float(pago["monto_pagado"]), 2)
        if pago["estado_factura"] in ("pagada", "anulada"):
            raise ServiceError("La factura asociada ya está pagada o anulada.", 409)
        if monto > saldo_actual:
            raise ServiceError(f"El monto (S/ {monto:.2f}) excede el saldo actual (S/ {saldo_actual:.2f}).", 400)

        nuevo_saldo = round(saldo_actual - monto, 2)
        nuevo_estado = "pagada" if nuevo_saldo < 0.01 else "pagada_parcial"
        if nuevo_saldo < 0.01:
            nuevo_saldo = 0.0

        conn.execute("UPDATE pagos SET estado = 'confirmado' WHERE id_pago = ?", (id_pago,))
        conn.execute(
            "UPDATE facturas SET saldo_pendiente = ?, estado = ? WHERE id_factura = ?",
            (nuevo_saldo, nuevo_estado, pago["id_factura"]),
        )
        recalcular_riesgo_cliente(conn, pago["id_cliente"])
        enviar_notificacion_correo(
            conn,
            id_cliente=pago["id_cliente"],
            id_factura=pago["id_factura"],
            id_pago=id_pago,
            destinatario_email=pago["cliente_email"],
            rol_destinatario="cliente",
            tipo="confirmacion_pago",
            asunto=f"Pago confirmado {pago['codigo_operacion']} - Factura {pago['numero_factura']}",
            cuerpo=(
                f"Estimado(a) {pago['cliente_nombre']},\n\n"
                f"Confirmamos la validación de su pago {pago['codigo_operacion']} por S/ {monto:.2f}.\n"
                f"Factura: {pago['numero_factura']} | Nuevo saldo pendiente: S/ {nuevo_saldo:.2f} ({nuevo_estado}).\n"
                f"Adjuntamos su constancia oficial de pago en PDF.\n\n"
                f"Atentamente,\n{cfg.get('nombre_empresa')}"
            ),
            payload={"evento": "pago_confirmado_admin", "codigo_operacion": pago["codigo_operacion"], "nuevo_saldo": nuevo_saldo},
            db_path=db_path,
            attach_pago_id=id_pago,
            actor_for_pdf=actor,
        )
        log_audit(
            conn,
            actor["sub"],
            "CONFIRMAR_PAGO",
            "pagos",
            id_pago,
            f"Pago {pago['codigo_operacion']} confirmado por S/ {monto:.2f}",
            valores_anteriores={"estado": "pendiente", "saldo_pendiente": saldo_actual},
            valores_nuevos={"estado": "confirmado", "saldo_pendiente": nuevo_saldo},
        )
        conn.commit()
        return {"ok": True, "mensaje": f"Pago {pago['codigo_operacion']} confirmado y saldo actualizado.", "estado": "confirmado", "nuevo_saldo": nuevo_saldo}
    finally:
        conn.close()


def enviar_mensaje_cliente(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    """Envía un mensaje personalizado por Correo (con PDF opcional) o WhatsApp y registra trazabilidad."""
    id_cliente = parse_positive_int(data.get("id_cliente"), "cliente")
    canal = (data.get("canal") or "correo").strip().lower()
    if canal not in ("correo", "whatsapp"):
        raise ServiceError("Canal inválido. Use 'correo' o 'whatsapp'.", 400)
    asunto = (data.get("asunto") or "Comunicación de Cobranzas").strip()
    mensaje = (data.get("mensaje") or "").strip()
    if len(mensaje) < 3:
        raise ServiceError("Ingrese el contenido del mensaje (mínimo 3 caracteres).", 400)
    id_factura_raw = data.get("id_factura")
    id_factura = int(id_factura_raw) if id_factura_raw else None

    conn = get_connection(db_path)
    try:
        cli = conn.execute("SELECT * FROM clientes WHERE id_cliente = ?", (id_cliente,)).fetchone()
        if not cli:
            raise ServiceError("Cliente no encontrado.", 404)
        cfg = get_empresa_config(conn)

        if canal == "correo":
            notif = enviar_notificacion_correo(
                conn,
                id_cliente=id_cliente,
                id_factura=id_factura,
                destinatario_email=cli["email"],
                rol_destinatario="cliente",
                tipo="recordatorio_cobro",
                asunto=asunto,
                cuerpo=mensaje,
                payload={"evento": "mensaje_personalizado_correo", "id_cliente": id_cliente, "id_factura": id_factura},
                db_path=db_path,
                attach_factura_id=id_factura,
            )
            if id_factura:
                conn.execute(
                    "INSERT INTO gestiones_cobranza (id_factura, id_cliente, id_cobrador, canal, resultado, observaciones, fecha_gestion) VALUES (?, ?, ?, 'Correo', 'Recordatorio enviado', ?, ?)",
                    (id_factura, id_cliente, actor["sub"], mensaje[:200], datetime.now().isoformat(timespec="seconds")),
                )
            log_audit(conn, actor["sub"], "ENVIAR_CORREO", "clientes", id_cliente, f"Correo enviado a {cli['email']}: {asunto}")
            conn.commit()
            return {"ok": True, "canal": "correo", "notificacion": notif}

        # Canal WhatsApp
        tel_dig = re.sub(r"\D", "", str(cli["telefono"] or ""))
        if len(tel_dig) < 9:
            raise ServiceError("El cliente no tiene un celular válido de 9 dígitos para WhatsApp.", 400)
        num_dest = tel_dig if tel_dig.startswith("51") else f"51{tel_dig}"
        wa_link = f"https://wa.me/{num_dest}?text={urllib.parse.quote(mensaje)}"

        wa_api_url = (cfg.get("whatsapp_api_url") or "").strip()
        wa_api_token = (cfg.get("whatsapp_api_token") or "").strip()
        estado_wa = "enlace_generado"
        if wa_api_url and wa_api_token:
            try:
                body_wa = json.dumps({
                    "messaging_product": "whatsapp",
                    "to": num_dest,
                    "type": "text",
                    "text": {"body": mensaje},
                }).encode("utf-8")
                req = urllib.request.Request(
                    wa_api_url,
                    data=body_wa,
                    headers={"Content-Type": "application/json", "Authorization": f"Bearer {wa_api_token}"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=8) as r:
                    if 200 <= r.status < 300:
                        estado_wa = "enviado"
            except Exception:
                estado_wa = "enlace_generado"

        now = datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            """
            INSERT INTO notificaciones (
                id_cliente, id_factura, id_pago, destinatario_email, rol_destinatario,
                tipo, asunto, cuerpo, canal, estado_envio, http_status, payload_json, creado_en
            ) VALUES (?, ?, NULL, ?, 'cliente', 'recordatorio_cobro', ?, ?, 'WhatsApp', ?, 200, ?, ?)
            """,
            (
                id_cliente,
                id_factura,
                f"+{num_dest}",
                f"WhatsApp a {cli['razon_social_o_nombre']}",
                mensaje,
                estado_wa,
                json.dumps({"evento": "mensaje_whatsapp", "remitente_empresa": cfg.get("whatsapp_numero", "51948307099"), "destino": num_dest}, ensure_ascii=False),
                now,
            ),
        )
        if id_factura:
            conn.execute(
                "INSERT INTO gestiones_cobranza (id_factura, id_cliente, id_cobrador, canal, resultado, observaciones, fecha_gestion) VALUES (?, ?, ?, 'WhatsApp', 'Recordatorio enviado', ?, ?)",
                (id_factura, id_cliente, actor["sub"], mensaje[:200], now),
            )
        log_audit(conn, actor["sub"], "ENVIAR_WHATSAPP", "clientes", id_cliente, f"Mensaje WhatsApp (+{num_dest})")
        conn.commit()
        return {"ok": True, "canal": "whatsapp", "id_notificacion": cur.lastrowid, "estado_envio": estado_wa, "wa_link": wa_link}
    finally:
        conn.close()


def get_mi_perfil(db_path, actor: dict[str, Any]) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        u = conn.execute("SELECT id_usuario, nombre_completo, email, rol, activo, creado_en FROM usuarios WHERE id_usuario = ?", (actor["sub"],)).fetchone()
        if not u:
            raise ServiceError("Usuario no encontrado.", 404)
        cli = conn.execute("SELECT * FROM clientes WHERE id_usuario = ?", (actor["sub"],)).fetchone()
        return {"usuario": dict(u), "cliente": dict(cli) if cli else None}
    finally:
        conn.close()


def update_mi_perfil(db_path, actor: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        u = conn.execute("SELECT * FROM usuarios WHERE id_usuario = ?", (actor["sub"],)).fetchone()
        if not u:
            raise ServiceError("Usuario no encontrado.", 404)
        password = (data.get("password") or "").strip()
        if password:
            if len(password) < 6:
                raise ServiceError("La nueva contraseña debe tener al menos 6 caracteres.", 400)
            conn.execute("UPDATE usuarios SET password_hash = ? WHERE id_usuario = ?", (hash_password(password), actor["sub"]))

        cli = conn.execute("SELECT * FROM clientes WHERE id_usuario = ?", (actor["sub"],)).fetchone()
        if cli:
            tel = validate_telefono(data.get("telefono") if data.get("telefono") is not None else cli["telefono"], required=False)
            dir_txt = (data.get("direccion") if data.get("direccion") is not None else (cli["direccion"] or "")).strip()
            conn.execute("UPDATE clientes SET telefono = ?, direccion = ? WHERE id_cliente = ?", (tel, dir_txt, cli["id_cliente"]))

        log_audit(conn, actor["sub"], "ACTUALIZAR_PERFIL", "usuarios", actor["sub"], "Usuario actualizó su perfil")
        conn.commit()
        return get_mi_perfil(db_path, actor)
    finally:
        conn.close()
