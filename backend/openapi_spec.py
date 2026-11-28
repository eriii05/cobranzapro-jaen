"""Especificación OpenAPI 3.0 autogenerada para interoperabilidad (Sesión 06 y 09)."""

from .config import APP_NAME, APP_VERSION


def build_openapi_spec() -> dict:
    return {
        "openapi": "3.0.3",
        "info": {
            "title": f"{APP_NAME} API",
            "version": APP_VERSION,
            "description": "API REST para gestión de clientes, facturas por cobrar, gestiones de cobranza, pagos y confirmaciones interoperables por correo.",
        },
        "servers": [{"url": "/api/v1", "description": "Servidor Local"}],
        "components": {
            "securitySchemes": {
                "BearerAuth": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}
            }
        },
        "security": [{"BearerAuth": []}],
        "paths": {
            "/health": {"get": {"summary": "Estado del servicio", "security": [], "responses": {"200": {"description": "OK"}}}},
            "/auth/login": {"post": {"summary": "Iniciar sesión", "security": [], "responses": {"200": {"description": "Token JWT"}, "401": {"description": "Credenciales inválidas"}}}},
            "/auth/register": {"post": {"summary": "Registro público de cliente", "security": [], "responses": {"201": {"description": "Cliente creado"}, "409": {"description": "Duplicado"}}}},
            "/auth/forgot-password": {"post": {"summary": "Solicitar código de recuperación", "security": [], "responses": {"200": {"description": "Código enviado"}}}},
            "/auth/reset-password": {"post": {"summary": "Restablecer contraseña", "security": [], "responses": {"200": {"description": "Actualizado"}}}},
            "/clientes": {
                "get": {"summary": "Listar y buscar clientes por DNI/RUC", "responses": {"200": {"description": "Lista de clientes"}}},
                "post": {"summary": "Registrar cliente validando duplicados", "responses": {"201": {"description": "Creado"}, "409": {"description": "DNI/RUC duplicado"}}},
            },
            "/clientes/{id}": {
                "get": {"summary": "Ficha 360° del cliente (facturas, pagos y gestiones)", "responses": {"200": {"description": "Detalle"}, "404": {"description": "No encontrado"}}},
                "put": {"summary": "Actualizar datos del cliente", "responses": {"200": {"description": "Actualizado"}}},
            },
            "/facturas": {
                "get": {"summary": "Listar facturas clasificadas por vencimiento", "responses": {"200": {"description": "Lista de facturas"}}},
                "post": {"summary": "Registrar factura por cobrar", "responses": {"201": {"description": "Factura registrada"}}},
            },
            "/facturas/{id}": {
                "get": {"summary": "Detalle de factura con abonos y gestiones", "responses": {"200": {"description": "Detalle"}, "404": {"description": "No encontrada"}}},
            },
            "/facturas/{id}/recordatorio": {"post": {"summary": "Enviar recordatorio de pago por correo", "responses": {"201": {"description": "Notificación emitida"}}}},
            "/pagos": {
                "get": {"summary": "Listar historial de pagos", "responses": {"200": {"description": "Lista de pagos"}}},
                "post": {"summary": "Registrar pago total o abono parcial y enviar confirmación por correo", "responses": {"201": {"description": "Pago confirmado"}}},
            },
            "/pagos/{id}/comprobante.pdf": {"get": {"summary": "Descargar constancia PDF del pago", "responses": {"200": {"description": "Archivo PDF"}}}},
            "/gestiones": {
                "get": {"summary": "Listar gestiones de cobranza", "responses": {"200": {"description": "Lista"}}},
                "post": {"summary": "Registrar gestión de contacto", "responses": {"201": {"description": "Creada"}}},
            },
            "/dashboard": {"get": {"summary": "Indicadores KPI de cobranza", "responses": {"200": {"description": "Resumen"}}}},
            "/reportes/excel": {"get": {"summary": "Exportar cartera y pagos a Excel (.xlsx)", "responses": {"200": {"description": "Archivo Excel"}}}},
            "/reportes/pdf": {"get": {"summary": "Exportar reporte ejecutivo PDF", "responses": {"200": {"description": "Archivo PDF"}}}},
            "/notificaciones": {"get": {"summary": "Bitácora interoperable de correos", "responses": {"200": {"description": "Historial"}}}},
            "/configuracion": {
                "get": {"summary": "Obtener parámetros de empresa", "responses": {"200": {"description": "Configuración"}}},
                "put": {"summary": "Actualizar parámetros de empresa, marca y SMTP", "responses": {"200": {"description": "Actualizado"}}},
            },
            "/empresa-publica": {"get": {"summary": "Obtener marca y versión pública del sistema", "security": [], "responses": {"200": {"description": "OK"}}}},
            "/sistema/formatear": {"post": {"summary": "Formatear o restaurar datos demo de la BD (solo admin)", "responses": {"200": {"description": "Operación completada"}, "400": {"description": "Modo inválido"}, "403": {"description": "Solo admin"}}}},
        },
    }
