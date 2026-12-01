"""Generación real de constancias PDF (ReportLab) y reportes Excel (OpenPyXL)."""

import io
from datetime import datetime
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen import canvas
from reportlab.platypus import Table, TableStyle

from .database import get_connection
from .services import ServiceError, get_dashboard, get_empresa_config, list_facturas, list_pagos


def generar_comprobante_pago_pdf(db_path, actor: dict[str, Any], id_pago: int) -> tuple[bytes, str]:
    """Genera la constancia oficial de pago en PDF."""
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        row = conn.execute(
            """
            SELECT p.*, f.numero_factura, f.concepto, f.monto_total, f.saldo_pendiente, f.estado AS estado_factura,
                   c.razon_social_o_nombre AS cliente_nombre, c.tipo_documento, c.documento, c.email AS cliente_email,
                   c.direccion AS cliente_direccion, c.id_usuario AS cliente_id_usuario,
                   u.nombre_completo AS registrado_por
            FROM pagos p
            JOIN facturas f ON f.id_factura = p.id_factura
            JOIN clientes c ON c.id_cliente = f.id_cliente
            JOIN usuarios u ON u.id_usuario = p.id_usuario_registro
            WHERE p.id_pago = ?
            """,
            (id_pago,),
        ).fetchone()
        if not row:
            raise ServiceError("Comprobante de pago no encontrado.", 404)
        if actor["rol"] == "cliente" and row["cliente_id_usuario"] != actor["sub"]:
            raise ServiceError("No tiene permisos para descargar este comprobante.", 403)

        buf = io.BytesIO()
        c = canvas.Canvas(buf, pagesize=A4)
        width, height = A4

        # Encabezado corporativo (con ajuste automático para no chocar con la etiqueta verde)
        header_h = 38 * mm
        c.setFillColor(colors.HexColor("#0F172A"))
        c.rect(0, height - header_h, width, header_h, fill=1, stroke=0)

        max_title_w = width - 18 * mm - 72 * mm
        nombre_emp = cfg.get("nombre_empresa", "Sistema de Cobranzas")
        title_lines = simpleSplit(nombre_emp, "Helvetica-Bold", 14, max_title_w)[:2]

        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 14)
        ty = height - 13 * mm
        for line in title_lines:
            c.drawString(18 * mm, ty, line)
            ty -= 5.8 * mm

        c.setFont("Helvetica", 9)
        dir_txt = simpleSplit(f"RUC: {cfg.get('ruc_empresa', '-')}  |  {cfg.get('direccion', '')}", "Helvetica", 9, max_title_w)
        c.drawString(18 * mm, ty - 1 * mm, dir_txt[0] if dir_txt else "")
        c.drawString(18 * mm, ty - 6 * mm, f"Tel: {cfg.get('telefono', '')}  |  {cfg.get('email_cobranza', '')}")

        # Etiqueta comprobante (bien separada a la derecha)
        c.setFillColor(colors.HexColor("#10B981"))
        c.roundRect(width - 66 * mm, height - 27 * mm, 48 * mm, 16 * mm, 4, fill=1, stroke=0)
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 9.5)
        c.drawCentredString(width - 42 * mm, height - 17.5 * mm, "CONSTANCIA DE PAGO")
        c.setFont("Helvetica", 9)
        c.drawCentredString(width - 42 * mm, height - 23 * mm, row["codigo_operacion"])

        y = height - 50 * mm
        c.setFillColor(colors.HexColor("#0F172A"))
        c.setFont("Helvetica-Bold", 12)
        c.drawString(18 * mm, y, "Datos del Cliente y Operación")
        y -= 4 * mm
        c.setStrokeColor(colors.HexColor("#CBD5E1"))
        c.line(18 * mm, y, width - 18 * mm, y)
        y -= 8 * mm

        fecha_legible = str(row["fecha_pago"]).replace("T", " ")
        info_rows = [
            ("Cliente / Razón Social:", row["cliente_nombre"]),
            (f"{row['tipo_documento']}:", row["documento"]),
            ("Correo Electrónico:", row["cliente_email"]),
            ("Dirección:", row["cliente_direccion"] or "No registrada"),
            ("Factura Asociada:", f"{row['numero_factura']} — {row['concepto']}"),
            ("Fecha y Hora de Pago:", fecha_legible),
            ("Método de Pago:", row["metodo_pago"]),
            ("Referencia / Voucher:", row["referencia_externa"] or "-"),
            ("Registrado por:", row["registrado_por"]),
        ]
        max_val_w = width - 65 * mm - 18 * mm
        for label, val in info_rows:
            c.setFont("Helvetica-Bold", 9.5)
            c.setFillColor(colors.HexColor("#475569"))
            c.drawString(18 * mm, y, label)
            c.setFont("Helvetica", 9.5)
            c.setFillColor(colors.HexColor("#0F172A"))
            val_lines = simpleSplit(str(val), "Helvetica", 9.5, max_val_w)[:2]
            for idx_l, vl in enumerate(val_lines):
                c.drawString(65 * mm, y - (idx_l * 4.5 * mm), vl)
            y -= (7 * mm if len(val_lines) <= 1 else 11 * mm)

        y -= 4 * mm
        # Resumen financiero (con encabezados en 2 líneas y espacio cómodo)
        table_data = [
            ["Importe Factura", "Monto Pagado\n(Esta Operación)", "Saldo Restante", "Estado Actual"],
            [
                f"S/ {float(row['monto_total']):,.2f}",
                f"S/ {float(row['monto_pagado']):,.2f}",
                f"S/ {float(row['saldo_pendiente']):,.2f}",
                row["estado_factura"].upper().replace("_", " "),
            ],
        ]
        tbl = Table(table_data, colWidths=[40 * mm, 52 * mm, 44 * mm, 38 * mm])
        tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1E293B")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, -1), 9),
                    ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("BACKGROUND", (0, 1), (-1, 1), colors.HexColor("#F8FAFC")),
                    ("TEXTCOLOR", (1, 1), (1, 1), colors.HexColor("#059669")),
                    ("FONTNAME", (1, 1), (1, 1), "Helvetica-Bold"),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 7),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                ]
            )
        )
        _, tbl_h = tbl.wrapOn(c, width, height)
        tbl.drawOn(c, 18 * mm, y - tbl_h)

        # Pie de página
        c.setFont("Helvetica-Oblique", 8.5)
        c.setFillColor(colors.HexColor("#64748B"))
        obs_txt = simpleSplit(f"Observación: {row['observacion'] or 'Pago validado y notificado vía correo electrónico.'}", "Helvetica-Oblique", 8.5, width - 36 * mm)
        c.drawString(18 * mm, 22 * mm, obs_txt[0] if obs_txt else "")
        c.drawString(18 * mm, 16 * mm, f"Documento generado por {cfg.get('nombre_empresa')} (v{cfg.get('version_sistema', '1.5.0')}) el {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")

        c.showPage()
        c.save()
        return buf.getvalue(), f"{row['codigo_operacion']}.pdf"
    finally:
        conn.close()


def generar_reporte_excel(db_path, actor: dict[str, Any]) -> bytes:
    """Genera libro Excel (.xlsx) con KPIs, facturas por cobrar e historial de pagos."""
    dash = get_dashboard(db_path, actor)
    facturas = list_facturas(db_path, actor)
    pagos = list_pagos(db_path, actor)

    wb = Workbook()
    header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)
    title_font = Font(bold=True, size=13, color="0F172A")

    # Hoja 1: Resumen
    ws1 = wb.active
    ws1.title = "Resumen KPIs"
    ws1["A1"] = f"Reporte de Cobranzas - {dash['empresa']}"
    ws1["A1"].font = title_font
    ws1["A2"] = f"Generado: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')} | Versión {dash['version']}"

    kpis = dash["kpis"]
    rows_kpi = [
        ("Indicador", "Valor"),
        ("Total Emitido (S/)", kpis["total_emitido"]),
        ("Total Recaudado (S/)", kpis["total_recaudado"]),
        ("Saldo Pendiente por Cobrar (S/)", kpis["total_pendiente"]),
        ("Monto Vencido / Crítico (S/)", kpis["total_vencido"]),
        ("Tasa de Recuperación (%)", kpis["tasa_recuperacion"]),
        ("Facturas Activas", kpis["facturas_activas"]),
        ("Facturas Vencidas o Críticas", kpis["facturas_criticas_o_vencidas"]),
        ("Clientes Activos", kpis["total_clientes"]),
    ]
    for idx, (k, v) in enumerate(rows_kpi, start=4):
        ws1.cell(row=idx, column=1, value=k)
        ws1.cell(row=idx, column=2, value=v)
        if idx == 4:
            ws1.cell(row=idx, column=1).fill = header_fill
            ws1.cell(row=idx, column=1).font = header_font
            ws1.cell(row=idx, column=2).fill = header_fill
            ws1.cell(row=idx, column=2).font = header_font
    ws1.column_dimensions["A"].width = 36
    ws1.column_dimensions["B"].width = 20

    # Hoja 2: Facturas por Cobrar
    ws2 = wb.create_sheet("Facturas por Cobrar")
    headers_f = [
        "N° Factura", "Documento", "Cliente", "Concepto", "Categoría",
        "Emisión", "Vencimiento", "Monto Total", "Saldo Pendiente", "Mora Est.", "Estado", "Clasificación",
    ]
    ws2.append(headers_f)
    for col in range(1, len(headers_f) + 1):
        cell = ws2.cell(row=1, column=col)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center")

    for f in facturas:
        ws2.append([
            f["numero_factura"],
            f["cliente_documento"],
            f["cliente_nombre"],
            f["concepto"],
            f["categoria"],
            f["fecha_emision"],
            f["fecha_vencimiento"],
            round(float(f["monto_total"]), 2),
            round(float(f["saldo_pendiente"]), 2),
            round(float(f["mora_estimada"]), 2),
            f["estado"],
            f["clasificacion"],
        ])
    widths_f = [14, 14, 30, 34, 14, 12, 12, 13, 15, 11, 14, 13]
    for idx, w in enumerate(widths_f, start=1):
        ws2.column_dimensions[chr(64 + idx)].width = w

    # Hoja 3: Pagos
    ws3 = wb.create_sheet("Historial de Pagos")
    headers_p = ["Operación", "N° Factura", "Documento", "Cliente", "Fecha Pago", "Método", "Referencia", "Monto Pagado", "Estado"]
    ws3.append(headers_p)
    for col in range(1, len(headers_p) + 1):
        cell = ws3.cell(row=1, column=col)
        cell.fill = header_fill
        cell.font = header_font
    for p in pagos:
        ws3.append([
            p["codigo_operacion"],
            p["numero_factura"],
            p["cliente_documento"],
            p["cliente_nombre"],
            p["fecha_pago"],
            p["metodo_pago"],
            p["referencia_externa"] or "-",
            round(float(p["monto_pagado"]), 2),
            p["estado"],
        ])
    widths_p = [16, 14, 14, 30, 20, 15, 16, 14, 13]
    for idx, w in enumerate(widths_p, start=1):
        ws3.column_dimensions[chr(64 + idx)].width = w

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def generar_reporte_pdf(db_path, actor: dict[str, Any]) -> bytes:
    """Genera reporte ejecutivo de cartera y cobranzas en PDF."""
    dash = get_dashboard(db_path, actor)
    facturas = list_facturas(db_path, actor)
    kpis = dash["kpis"]

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    width, height = A4

    c.setFillColor(colors.HexColor("#0F172A"))
    c.rect(0, height - 32 * mm, width, 32 * mm, fill=1, stroke=0)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 14)
    c.drawString(16 * mm, height - 12 * mm, "Reporte Ejecutivo de Cobranzas")
    c.setFont("Helvetica", 10)
    emp_lines = simpleSplit(str(dash["empresa"] or ""), "Helvetica", 10, width - 32 * mm)
    c.drawString(16 * mm, height - 18.5 * mm, emp_lines[0] if emp_lines else "")
    c.setFont("Helvetica", 8.5)
    c.setFillColor(colors.HexColor("#CBD5E1"))
    c.drawString(16 * mm, height - 25.5 * mm, f"Generado: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}  |  Tasa de recuperación: {kpis['tasa_recuperacion']}%")

    y = height - 40 * mm
    kpi_table = Table(
        [
            ["Total Emitido", "Total Recaudado", "Por Cobrar", "Vencido / Crítico"],
            [
                f"S/ {kpis['total_emitido']:,.2f}",
                f"S/ {kpis['total_recaudado']:,.2f}",
                f"S/ {kpis['total_pendiente']:,.2f}",
                f"S/ {kpis['total_vencido']:,.2f}",
            ],
        ],
        colWidths=[44 * mm, 44 * mm, 44 * mm, 44 * mm],
    )
    kpi_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1E293B")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                ("FONTSIZE", (0, 0), (-1, -1), 9),
                ("BACKGROUND", (0, 1), (-1, 1), colors.HexColor("#F1F5F9")),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    _, kh = kpi_table.wrapOn(c, width, height)
    kpi_top = height - 40 * mm
    kpi_table.drawOn(c, 16 * mm, kpi_top - kh)

    y = kpi_top - kh - 12 * mm
    c.setFillColor(colors.HexColor("#0F172A"))
    c.setFont("Helvetica-Bold", 11)
    c.drawString(16 * mm, y, f"Detalle de Cartera de Facturas ({len(facturas)} registros)")
    y -= 6 * mm

    chunk_size = 24
    table_style = TableStyle(
        [
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#334155")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("ALIGN", (2, 0), (2, -1), "CENTER"),
            ("ALIGN", (3, 0), (4, -1), "RIGHT"),
            ("ALIGN", (5, 0), (5, -1), "CENTER"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]
    )

    chunks = [facturas[i : i + chunk_size] for i in range(0, len(facturas), chunk_size)] or [[]]
    total_pages = len(chunks)
    for page_idx, chunk in enumerate(chunks):
        if page_idx > 0:
            c.showPage()
            c.setFillColor(colors.HexColor("#0F172A"))
            c.setFont("Helvetica-Bold", 10)
            c.drawString(16 * mm, height - 16 * mm, f"Detalle de Cartera de Facturas (Continuación — Pág. {page_idx + 1})")
            y = height - 24 * mm

        rows = [["Factura", "Cliente", "Vencimiento", "Total", "Saldo", "Clasificación"]]
        for f in chunk:
            rows.append([
                f["numero_factura"],
                str(f["cliente_nombre"])[:28],
                f["fecha_vencimiento"],
                f"S/ {float(f['monto_total']):,.2f}",
                f"S/ {float(f['saldo_pendiente']):,.2f}",
                f["clasificacion"],
            ])
        t = Table(rows, colWidths=[24 * mm, 58 * mm, 24 * mm, 24 * mm, 24 * mm, 24 * mm])
        t.setStyle(table_style)
        _, th = t.wrapOn(c, width, height)
        t.drawOn(c, 16 * mm, max(20 * mm, y - th))

        c.setFont("Helvetica", 8)
        c.setFillColor(colors.HexColor("#64748B"))
        c.drawRightString(width - 16 * mm, 12 * mm, f"Página {page_idx + 1} de {total_pages}")

    c.showPage()
    c.save()
    return buf.getvalue()


def generar_estado_cuenta_factura_pdf(db_path, id_factura: int) -> tuple[bytes, str]:
    """Genera el estado de deuda / aviso de cobro en PDF para adjuntar en recordatorios."""
    conn = get_connection(db_path)
    try:
        cfg = get_empresa_config(conn)
        row = conn.execute(
            """
            SELECT f.*, c.razon_social_o_nombre AS cliente_nombre, c.tipo_documento, c.documento,
                   c.email AS cliente_email, c.direccion AS cliente_direccion
            FROM facturas f
            JOIN clientes c ON c.id_cliente = f.id_cliente
            WHERE f.id_factura = ?
            """,
            (id_factura,),
        ).fetchone()
        if not row:
            raise ServiceError("Factura no encontrada.", 404)

        from .services import enrich_factura
        fac = enrich_factura(row, cfg)

        buf = io.BytesIO()
        c = canvas.Canvas(buf, pagesize=A4)
        width, height = A4

        header_h = 38 * mm
        c.setFillColor(colors.HexColor("#1A3C6B"))
        c.rect(0, height - header_h, width, header_h, fill=1, stroke=0)

        max_title_w = width - 18 * mm - 72 * mm
        nombre_emp = cfg.get("nombre_empresa", "Sistema de Cobranzas")
        title_lines = simpleSplit(nombre_emp, "Helvetica-Bold", 14, max_title_w)[:2]

        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 14)
        ty = height - 13 * mm
        for line in title_lines:
            c.drawString(18 * mm, ty, line)
            ty -= 5.8 * mm

        c.setFont("Helvetica", 9)
        dir_txt = simpleSplit(f"RUC: {cfg.get('ruc_empresa', '-')}  |  {cfg.get('direccion', '')}", "Helvetica", 9, max_title_w)
        c.drawString(18 * mm, ty - 1 * mm, dir_txt[0] if dir_txt else "")
        c.drawString(18 * mm, ty - 6 * mm, f"Tel: {cfg.get('telefono', '')}  |  {cfg.get('email_cobranza', '')}")

        badge_color = "#E11D48" if fac["dias_atraso"] > 0 else "#2563EB"
        c.setFillColor(colors.HexColor(badge_color))
        c.roundRect(width - 66 * mm, height - 27 * mm, 48 * mm, 16 * mm, 4, fill=1, stroke=0)
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 9.5)
        c.drawCentredString(width - 42 * mm, height - 17.5 * mm, "ESTADO DE DEUDA")
        c.setFont("Helvetica", 9)
        c.drawCentredString(width - 42 * mm, height - 23 * mm, fac["numero_factura"])

        y = height - 50 * mm
        c.setFillColor(colors.HexColor("#0F172A"))
        c.setFont("Helvetica-Bold", 12)
        c.drawString(18 * mm, y, "Detalle de Comprobante Pendiente")
        y -= 4 * mm
        c.setStrokeColor(colors.HexColor("#CBD5E1"))
        c.line(18 * mm, y, width - 18 * mm, y)
        y -= 8 * mm

        abonado = max(0.0, float(fac["monto_total"]) - float(fac["saldo_pendiente"]))
        info_rows = [
            ("Cliente / Razón Social:", fac["cliente_nombre"]),
            (f"{fac['tipo_documento']}:", fac["documento"]),
            ("Correo Electrónico:", fac["cliente_email"]),
            ("Dirección:", fac["cliente_direccion"] or "No registrada"),
            ("Concepto:", f"{fac['concepto']} ({fac['categoria']})"),
            ("Fecha de Emisión:", fac["fecha_emision"]),
            ("Fecha de Vencimiento:", fac["fecha_vencimiento"]),
            ("Estado Actual:", fac["clasificacion"]),
            ("Monto Total Original:", f"S/ {float(fac['monto_total']):,.2f}"),
            ("Abonado a la Fecha:", f"S/ {abonado:,.2f}"),
            ("SALDO PENDIENTE:", f"S/ {float(fac['saldo_pendiente']):,.2f}"),
        ]
        if fac["dias_atraso"] > 0:
            info_rows.append(("Días de Atraso / Mora Est.:", f"{fac['dias_atraso']} día(s) · S/ {float(fac['mora_estimada']):,.2f}"))

        for label, val in info_rows:
            c.setFont("Helvetica-Bold", 9.5)
            c.setFillColor(colors.HexColor("#475569"))
            c.drawString(18 * mm, y, label)
            c.setFont("Helvetica-Bold" if "SALDO" in label else "Helvetica", 9.8)
            c.setFillColor(colors.HexColor("#E11D48") if "SALDO" in label else colors.HexColor("#0F172A"))
            c.drawString(72 * mm, y, str(val)[:68])
            y -= 7 * mm

        y -= 6 * mm
        c.setFillColor(colors.HexColor("#F8FAFC"))
        c.roundRect(18 * mm, y - 18 * mm, width - 36 * mm, 20 * mm, 4, fill=1, stroke=1)
        c.setFillColor(colors.HexColor("#334155"))
        c.setFont("Helvetica", 8.8)
        c.drawString(22 * mm, y - 7 * mm, "Para regularizar su saldo o enviar su constancia de pago, contáctenos al WhatsApp +51 948 307 099.")
        c.drawString(22 * mm, y - 13 * mm, f"Documento emitido el {datetime.now().strftime('%d/%m/%Y %H:%M')} — {nombre_emp}.")

        c.showPage()
        c.save()
        return buf.getvalue(), f"Estado_Cuenta_{fac['numero_factura']}.pdf"
    finally:
        conn.close()
