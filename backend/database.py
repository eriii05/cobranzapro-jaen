"""Capa de datos SQLite / PostgreSQL (Supabase): esquema relacional, índices y datos semilla."""

import json
import os
import re
import sqlite3
from datetime import date, datetime, timedelta
from pathlib import Path

import bcrypt

from .config import APP_VERSION, DEFAULT_DB_PATH


def _is_postgres() -> bool:
    return bool(os.environ.get("DATABASE_URL", "").strip())


def _translate_sql_pg(sql: str) -> str:
    """Convierte placeholders '?' de SQLite a '%s' de PostgreSQL fuera de comillas."""
    out = []
    in_single = False
    i = 0
    while i < len(sql):
        ch = sql[i]
        if ch == "'":
            if in_single and i + 1 < len(sql) and sql[i + 1] == "'":
                out.append("''")
                i += 2
                continue
            in_single = not in_single
            out.append(ch)
        elif ch == "?" and not in_single:
            out.append("%s")
        else:
            out.append(ch)
        i += 1
    res = "".join(out)
    res = re.sub(r"\bINSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT INTO", res, flags=re.IGNORECASE)
    if re.search(r"\bINSERT\s+INTO\b", res, flags=re.IGNORECASE) and "ON CONFLICT" not in res.upper():
        if "OR IGNORE" in sql.upper():
            res = res.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
    return res


class _PgCursorWrapper:
    def __init__(self, cur, lastrowid=None):
        self._cur = cur
        self.lastrowid = lastrowid

    def fetchone(self):
        return self._cur.fetchone()

    def fetchall(self):
        return self._cur.fetchall()

    @property
    def rowcount(self):
        return self._cur.rowcount


class _PgConnectionWrapper:
    """Envuelve una conexión psycopg para comportarse igual que sqlite3.Connection."""

    def __init__(self, conn):
        self._conn = conn

    def execute(self, sql: str, params=()):
        pg_sql = _translate_sql_pg(sql)
        is_insert = bool(re.match(r"^\s*INSERT\b", pg_sql, flags=re.IGNORECASE))
        has_returning = "RETURNING" in pg_sql.upper()
        lastrowid = None
        if is_insert and not has_returning and "ON CONFLICT" not in pg_sql.upper():
            pg_sql = pg_sql.rstrip().rstrip(";") + " RETURNING *"
            cur = self._conn.execute(pg_sql, params or ())
            row = cur.fetchone()
            if row:
                lastrowid = next(iter(row.values()))
            return _PgCursorWrapper(cur, lastrowid=lastrowid)
        cur = self._conn.execute(pg_sql, params or ())
        return _PgCursorWrapper(cur)

    def executemany(self, sql: str, seq_of_params):
        pg_sql = _translate_sql_pg(sql)
        with self._conn.cursor() as cur:
            cur.executemany(pg_sql, seq_of_params)
            return _PgCursorWrapper(cur)

    def executescript(self, script: str):
        pg_script = script.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "SERIAL PRIMARY KEY")
        pg_script = re.sub(r"\bREAL\b", "DOUBLE PRECISION", pg_script)
        for stmt in pg_script.split(";"):
            s = stmt.strip()
            if s:
                self._conn.execute(s)

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        self._conn.close()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        if exc_type is None:
            self._conn.commit()
        else:
            self._conn.rollback()


def get_connection(db_path: Path | None = None):
    """Abre una conexión PostgreSQL (si existe DATABASE_URL) o SQLite local."""
    db_url = os.environ.get("DATABASE_URL", "").strip()
    if db_url:
        import psycopg
        from psycopg.rows import dict_row

        conn = psycopg.connect(db_url, row_factory=dict_row)
        return _PgConnectionWrapper(conn)
    path = Path(db_path) if db_path else DEFAULT_DB_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def hash_password(plain_password: str) -> str:
    """Genera un hash bcrypt seguro para contraseñas."""
    return bcrypt.hashpw(plain_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS usuarios (
    id_usuario INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre_completo TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    rol TEXT NOT NULL CHECK (rol IN ('admin', 'jefe_cobranza', 'cobrador', 'cliente')),
    activo INTEGER NOT NULL DEFAULT 1,
    reset_token TEXT,
    reset_expira TEXT,
    creado_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clientes (
    id_cliente INTEGER PRIMARY KEY AUTOINCREMENT,
    id_usuario INTEGER UNIQUE,
    tipo_documento TEXT NOT NULL CHECK (tipo_documento IN ('DNI', 'RUC')),
    documento TEXT NOT NULL UNIQUE,
    razon_social_o_nombre TEXT NOT NULL,
    email TEXT NOT NULL,
    telefono TEXT NOT NULL,
    direccion TEXT,
    categoria_riesgo TEXT NOT NULL DEFAULT 'Normal' CHECK (categoria_riesgo IN ('Normal', 'Observado', 'Critico')),
    activo INTEGER NOT NULL DEFAULT 1,
    creado_en TEXT NOT NULL,
    FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS facturas (
    id_factura INTEGER PRIMARY KEY AUTOINCREMENT,
    numero_factura TEXT NOT NULL UNIQUE,
    id_cliente INTEGER NOT NULL,
    id_registrado_por INTEGER NOT NULL,
    concepto TEXT NOT NULL,
    categoria TEXT NOT NULL DEFAULT 'Servicios',
    fecha_emision TEXT NOT NULL,
    fecha_vencimiento TEXT NOT NULL,
    monto_total REAL NOT NULL CHECK (monto_total > 0),
    saldo_pendiente REAL NOT NULL CHECK (saldo_pendiente >= 0),
    estado TEXT NOT NULL CHECK (estado IN ('pendiente', 'pagada_parcial', 'pagada', 'anulada')),
    observaciones TEXT,
    creado_en TEXT NOT NULL,
    FOREIGN KEY (id_cliente) REFERENCES clientes(id_cliente) ON DELETE RESTRICT,
    FOREIGN KEY (id_registrado_por) REFERENCES usuarios(id_usuario) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS pagos (
    id_pago INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo_operacion TEXT NOT NULL UNIQUE,
    id_factura INTEGER NOT NULL,
    id_usuario_registro INTEGER NOT NULL,
    monto_pagado REAL NOT NULL CHECK (monto_pagado > 0),
    metodo_pago TEXT NOT NULL CHECK (metodo_pago IN ('Transferencia', 'Yape/Plin', 'Tarjeta', 'Efectivo')),
    referencia_externa TEXT,
    fecha_pago TEXT NOT NULL,
    estado TEXT NOT NULL DEFAULT 'confirmado',
    observacion TEXT,
    FOREIGN KEY (id_factura) REFERENCES facturas(id_factura) ON DELETE RESTRICT,
    FOREIGN KEY (id_usuario_registro) REFERENCES usuarios(id_usuario) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS gestiones_cobranza (
    id_gestion INTEGER PRIMARY KEY AUTOINCREMENT,
    id_factura INTEGER NOT NULL,
    id_cliente INTEGER NOT NULL,
    id_cobrador INTEGER NOT NULL,
    canal TEXT NOT NULL CHECK (canal IN ('Llamada', 'WhatsApp', 'Correo', 'Visita')),
    resultado TEXT NOT NULL,
    fecha_compromiso TEXT,
    observaciones TEXT,
    fecha_gestion TEXT NOT NULL,
    FOREIGN KEY (id_factura) REFERENCES facturas(id_factura) ON DELETE CASCADE,
    FOREIGN KEY (id_cliente) REFERENCES clientes(id_cliente) ON DELETE CASCADE,
    FOREIGN KEY (id_cobrador) REFERENCES usuarios(id_usuario) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS notificaciones (
    id_notificacion INTEGER PRIMARY KEY AUTOINCREMENT,
    id_cliente INTEGER,
    id_factura INTEGER,
    id_pago INTEGER,
    destinatario_email TEXT NOT NULL,
    rol_destinatario TEXT NOT NULL,
    tipo TEXT NOT NULL,
    asunto TEXT NOT NULL,
    cuerpo TEXT NOT NULL,
    canal TEXT NOT NULL,
    estado_envio TEXT NOT NULL,
    http_status INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    creado_en TEXT NOT NULL,
    FOREIGN KEY (id_cliente) REFERENCES clientes(id_cliente) ON DELETE SET NULL,
    FOREIGN KEY (id_factura) REFERENCES facturas(id_factura) ON DELETE SET NULL,
    FOREIGN KEY (id_pago) REFERENCES pagos(id_pago) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS configuracion_empresa (
    id_config INTEGER PRIMARY KEY CHECK (id_config = 1),
    nombre_sistema TEXT NOT NULL DEFAULT 'Sistema de Cobranzas',
    titulo_hero TEXT NOT NULL DEFAULT 'Gestión de Cobranzas y Pagos',
    descripcion_hero TEXT NOT NULL DEFAULT 'Control de clientes, facturas por cobrar, seguimiento y pagos en línea.',
    nombre_empresa TEXT NOT NULL,
    ruc_empresa TEXT NOT NULL,
    direccion TEXT NOT NULL,
    telefono TEXT NOT NULL,
    email_cobranza TEXT NOT NULL,
    email_jefe_cobranza TEXT NOT NULL,
    mora_diaria_pct REAL NOT NULL DEFAULT 0.10,
    dias_alerta_por_vencer INTEGER NOT NULL DEFAULT 5,
    smtp_habilitado INTEGER NOT NULL DEFAULT 0,
    smtp_host TEXT DEFAULT '',
    smtp_port INTEGER DEFAULT 587,
    smtp_user TEXT DEFAULT '',
    smtp_password TEXT DEFAULT '',
    version_sistema TEXT NOT NULL DEFAULT '1.5.0',
    actualizado_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id_log INTEGER PRIMARY KEY AUTOINCREMENT,
    id_usuario INTEGER,
    accion TEXT NOT NULL,
    entidad TEXT NOT NULL,
    id_entidad INTEGER,
    detalle TEXT NOT NULL,
    fecha TEXT NOT NULL,
    FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_clientes_documento ON clientes(documento);
CREATE INDEX IF NOT EXISTS idx_facturas_cliente ON facturas(id_cliente);
CREATE INDEX IF NOT EXISTS idx_facturas_estado ON facturas(estado);
CREATE INDEX IF NOT EXISTS idx_facturas_vencimiento ON facturas(fecha_vencimiento);
CREATE INDEX IF NOT EXISTS idx_pagos_factura ON pagos(id_factura);
CREATE INDEX IF NOT EXISTS idx_notif_fecha ON notificaciones(creado_en);
"""


def init_db(db_path: Path | None = None) -> None:
    """Inicializa tablas, índices y carga datos semilla si la BD está vacía."""
    conn = get_connection(db_path)
    try:
        conn.executescript(SCHEMA_SQL)
        # Migración ligera para BD existentes sin columnas de personalización
        if _is_postgres():
            for ddl in (
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS nombre_sistema TEXT NOT NULL DEFAULT 'Sistema de Cobranzas'",
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS titulo_hero TEXT NOT NULL DEFAULT 'Gestión de Cobranzas y Pagos'",
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS descripcion_hero TEXT NOT NULL DEFAULT 'Control de clientes, facturas por cobrar, seguimiento y pagos en línea.'",
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS whatsapp_numero TEXT NOT NULL DEFAULT '51948307099'",
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS whatsapp_api_url TEXT DEFAULT ''",
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS whatsapp_api_token TEXT DEFAULT ''",
                "ALTER TABLE configuracion_empresa ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT ''",
                "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS valores_anteriores TEXT DEFAULT ''",
                "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS valores_nuevos TEXT DEFAULT ''",
            ):
                conn.execute(ddl)
        else:
            cols_cfg = {r["name"] for r in conn.execute("PRAGMA table_info(configuracion_empresa)").fetchall()}
            if "nombre_sistema" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN nombre_sistema TEXT NOT NULL DEFAULT 'Sistema de Cobranzas'")
            if "titulo_hero" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN titulo_hero TEXT NOT NULL DEFAULT 'Gestión de Cobranzas y Pagos'")
            if "descripcion_hero" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN descripcion_hero TEXT NOT NULL DEFAULT 'Control de clientes, facturas por cobrar, seguimiento y pagos en línea.'")
            if "whatsapp_numero" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN whatsapp_numero TEXT NOT NULL DEFAULT '51948307099'")
            if "whatsapp_api_url" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN whatsapp_api_url TEXT DEFAULT ''")
            if "whatsapp_api_token" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN whatsapp_api_token TEXT DEFAULT ''")
            if "logo_url" not in cols_cfg:
                conn.execute("ALTER TABLE configuracion_empresa ADD COLUMN logo_url TEXT DEFAULT ''")

            cols_audit = {r["name"] for r in conn.execute("PRAGMA table_info(audit_logs)").fetchall()}
            if "valores_anteriores" not in cols_audit:
                conn.execute("ALTER TABLE audit_logs ADD COLUMN valores_anteriores TEXT DEFAULT ''")
            if "valores_nuevos" not in cols_audit:
                conn.execute("ALTER TABLE audit_logs ADD COLUMN valores_nuevos TEXT DEFAULT ''")

        now = datetime.now().isoformat(timespec="seconds")
        today = date.today()

        # Configuración de empresa por defecto
        existing_cfg = conn.execute("SELECT id_config FROM configuracion_empresa WHERE id_config = 1").fetchone()
        if not existing_cfg:
            conn.execute(
                """
                INSERT INTO configuracion_empresa (
                    id_config, nombre_sistema, titulo_hero, descripcion_hero,
                    nombre_empresa, ruc_empresa, direccion, telefono,
                    email_cobranza, email_jefe_cobranza, mora_diaria_pct,
                    dias_alerta_por_vencer, smtp_habilitado, version_sistema, actualizado_en
                ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    "CobranzaPro",
                    "Gestión de Cobranzas y Pagos",
                    "Control ordenado de clientes, facturas por cobrar, cobradores y confirmación de pagos.",
                    "Corporación Financiera & Comercial Jaén S.A.C.",
                    "20604589123",
                    "Av. Pakamuros N.° 450, Jaén - Cajamarca",
                    "(076) 431-890 / 976543210",
                    "cobranzas@corporacionjaen.pe",
                    "jefe@cobranzajaen.pe",
                    0.10,
                    5,
                    APP_VERSION,
                    now,
                ),
            )
        else:
            conn.execute("UPDATE configuracion_empresa SET version_sistema = ? WHERE id_config = 1", (APP_VERSION,))

        # Semilla inicial solo si no existen usuarios
        count_users = conn.execute("SELECT COUNT(*) AS c FROM usuarios").fetchone()["c"]
        if count_users == 0:
            demo_hash = hash_password("123456")
            usuarios_seed = [
                ("Carlos Mendoza Ruiz", "admin@cobranzajaen.pe", demo_hash, "admin", 1, now),
                ("Elena Torres Paredes", "jefe@cobranzajaen.pe", demo_hash, "jefe_cobranza", 1, now),
                ("Luis Vásquez Aguilar", "cobrador@cobranzajaen.pe", demo_hash, "cobrador", 1, now),
                ("Jorge Pérez Saldaña", "cliente@cobranzajaen.pe", demo_hash, "cliente", 1, now),
                ("María Quispe Huamán", "maria.quispe@correo.pe", demo_hash, "cliente", 1, now),
            ]
            conn.executemany(
                """
                INSERT INTO usuarios (nombre_completo, email, password_hash, rol, activo, creado_en)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                usuarios_seed,
            )

            u_cliente1 = conn.execute("SELECT id_usuario FROM usuarios WHERE email='cliente@cobranzajaen.pe'").fetchone()["id_usuario"]
            u_cliente2 = conn.execute("SELECT id_usuario FROM usuarios WHERE email='maria.quispe@correo.pe'").fetchone()["id_usuario"]
            u_jefe = conn.execute("SELECT id_usuario FROM usuarios WHERE email='jefe@cobranzajaen.pe'").fetchone()["id_usuario"]
            u_cobrador = conn.execute("SELECT id_usuario FROM usuarios WHERE email='cobrador@cobranzajaen.pe'").fetchone()["id_usuario"]

            clientes_seed = [
                (u_cliente1, "DNI", "45871234", "Jorge Pérez Saldaña", "cliente@cobranzajaen.pe", "945112233", "Jr. Bolívar 312, Jaén", "Normal", 1, now),
                (u_cliente2, "DNI", "71239845", "María Quispe Huamán", "maria.quispe@correo.pe", "976223344", "Av. Mesones Muro 140, Jaén", "Observado", 1, now),
                (None, "RUC", "20541236987", "Agroindustrial Marañón E.I.R.L.", "pagos@agromaranon.pe", "954887766", "Carretera Fernando Belaunde Km 4, Jaén", "Critico", 1, now),
                (None, "DNI", "42109876", "Rosa Delgado Guevara", "rosa.delgado@correo.pe", "981334455", "Jr. Mariscal Ureta 508, Jaén", "Normal", 1, now),
                (None, "RUC", "20601987451", "Ferretería El Constructor Jaén S.A.C.", "contabilidad@elconstructor.pe", "962445566", "Calle Villanueva Pinillos 220, Jaén", "Observado", 1, now),
            ]
            conn.executemany(
                """
                INSERT INTO clientes (
                    id_usuario, tipo_documento, documento, razon_social_o_nombre,
                    email, telefono, direccion, categoria_riesgo, activo, creado_en
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                clientes_seed,
            )

            c_ids = [r["id_cliente"] for r in conn.execute("SELECT id_cliente FROM clientes ORDER BY id_cliente").fetchall()]

            def d_offset(days: int) -> str:
                return (today + timedelta(days=days)).isoformat()

            facturas_seed = [
                ("F001-00101", c_ids[0], u_jefe, "Servicio de consultoría financiera - Cuota 1", "Servicios", d_offset(-20), d_offset(12), 450.00, 450.00, "pendiente", "Facturación mensual vigente", now),
                ("F001-00102", c_ids[0], u_jefe, "Mantenimiento y soporte de equipamiento", "Mantenimiento", d_offset(-25), d_offset(3), 320.00, 320.00, "pendiente", "Próxima a vencer en 3 días", now),
                ("F001-00103", c_ids[0], u_jefe, "Licencia anual de software administrativo", "Servicios", d_offset(-40), d_offset(-10), 600.00, 250.00, "pagada_parcial", "Abono inicial recibido", now),
                ("F001-00104", c_ids[1], u_jefe, "Lote de mercadería comercial N.° 44", "Mercadería", d_offset(-35), d_offset(-7), 850.00, 850.00, "pendiente", "Cliente solicita reprogramación", now),
                ("F001-00105", c_ids[2], u_jefe, "Suministro de insumos agrícolas al crédito", "Mercadería", d_offset(-70), d_offset(-40), 1850.00, 1850.00, "pendiente", "Mora crítica +30 días", now),
                ("F001-00106", c_ids[3], u_jefe, "Cuota N.° 03 - Línea de crédito comercial", "Cuota", d_offset(-30), d_offset(0), 280.00, 0.00, "pagada", "Cancelada oportunamente", now),
                ("F001-00107", c_ids[4], u_jefe, "Materiales de construcción - Guía 089", "Mercadería", d_offset(-15), d_offset(4), 1240.00, 1240.00, "pendiente", "Enviar recordatorio preventivo", now),
                ("F001-00108", c_ids[4], u_jefe, "Servicio de despacho y logística regional", "Servicios", d_offset(-50), d_offset(-20), 540.00, 340.00, "pagada_parcial", "Pago parcial validado", now),
            ]
            conn.executemany(
                """
                INSERT INTO facturas (
                    numero_factura, id_cliente, id_registrado_por, concepto, categoria,
                    fecha_emision, fecha_vencimiento, monto_total, saldo_pendiente,
                    estado, observaciones, creado_en
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                facturas_seed,
            )

            f_103 = conn.execute("SELECT id_factura FROM facturas WHERE numero_factura='F001-00103'").fetchone()["id_factura"]
            f_106 = conn.execute("SELECT id_factura FROM facturas WHERE numero_factura='F001-00106'").fetchone()["id_factura"]
            f_108 = conn.execute("SELECT id_factura FROM facturas WHERE numero_factura='F001-00108'").fetchone()["id_factura"]

            pagos_seed = [
                ("PAG-2026-0001", f_103, u_cliente1, 350.00, "Yape/Plin", "YP-884120", (datetime.now() - timedelta(days=5)).isoformat(timespec="seconds"), "confirmado", "Primer abono de licencia"),
                ("PAG-2026-0002", f_106, u_cobrador, 280.00, "Transferencia", "BCP-449012", (datetime.now() - timedelta(days=2)).isoformat(timespec="seconds"), "confirmado", "Cancelación total en ventanilla"),
                ("PAG-2026-0003", f_108, u_jefe, 200.00, "Efectivo", "REC-00192", (datetime.now() - timedelta(days=1)).isoformat(timespec="seconds"), "confirmado", "Abono a cuenta"),
            ]
            conn.executemany(
                """
                INSERT INTO pagos (
                    codigo_operacion, id_factura, id_usuario_registro, monto_pagado,
                    metodo_pago, referencia_externa, fecha_pago, estado, observacion
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                pagos_seed,
            )

            f_104 = conn.execute("SELECT id_factura FROM facturas WHERE numero_factura='F001-00104'").fetchone()["id_factura"]
            f_105 = conn.execute("SELECT id_factura FROM facturas WHERE numero_factura='F001-00105'").fetchone()["id_factura"]

            gestiones_seed = [
                (f_104, c_ids[1], u_cobrador, "WhatsApp", "Compromiso de pago", d_offset(2), "Cliente confirmó pago vía transferencia para el fin de semana.", (datetime.now() - timedelta(days=1)).isoformat(timespec="seconds")),
                (f_105, c_ids[2], u_cobrador, "Llamada", "Reprogramado", d_offset(5), "Gerencia solicitó estado de cuenta detallado.", (datetime.now() - timedelta(days=2)).isoformat(timespec="seconds")),
            ]
            conn.executemany(
                """
                INSERT INTO gestiones_cobranza (
                    id_factura, id_cliente, id_cobrador, canal, resultado,
                    fecha_compromiso, observaciones, fecha_gestion
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                gestiones_seed,
            )

            p_1 = conn.execute("SELECT id_pago FROM pagos WHERE codigo_operacion='PAG-2026-0001'").fetchone()["id_pago"]
            payload_demo = json.dumps({
                "evento": "confirmacion_pago",
                "codigo_operacion": "PAG-2026-0001",
                "factura": "F001-00103",
                "monto": 350.00,
                "saldo_restante": 250.00,
            }, ensure_ascii=False)
            conn.execute(
                """
                INSERT INTO notificaciones (
                    id_cliente, id_factura, id_pago, destinatario_email, rol_destinatario,
                    tipo, asunto, cuerpo, canal, estado_envio, http_status, payload_json, creado_en
                ) VALUES (?, ?, ?, ?, 'cliente', 'confirmacion_pago', ?, ?, 'Bandeja_Simulada_API', 'simulado', 200, ?, ?)
                """,
                (
                    c_ids[0], f_103, p_1, "cliente@cobranzajaen.pe",
                    "Confirmación de abono PAG-2026-0001 - Factura F001-00103",
                    "Estimado(a) Jorge Pérez Saldaña, confirmamos su abono de S/ 350.00 a la factura F001-00103. Saldo pendiente: S/ 250.00.",
                    payload_demo,
                    now,
                ),
            )
            conn.execute(
                """
                INSERT INTO audit_logs (id_usuario, accion, entidad, id_entidad, detalle, fecha)
                VALUES (?, 'INICIALIZACION', 'sistema', 1, 'Base de datos inicializada con datos de demostración v1.2.0', ?)
                """,
                (u_jefe, now),
            )

        conn.commit()
    finally:
        conn.close()
