# CobranzaPro v1.2.0 — Sistema Web de Gestión de Cobranzas y Pagos

Sistema de información web completo desarrollado para agilizar y optimizar los procesos de cobranza (clientes con deuda, facturas por cobrar, gestión de cobradores, pagos totales/abonos parciales, constancias PDF, reportes Excel y confirmación interoperable por correo).

## Cómo ejecutar el sistema

1. Abrir la carpeta `C:\Users\Eric\Downloads\chupi\SISTEMA PARA CHUPI`.
2. Hacer doble clic en **`iniciar.bat`** (o ejecutar en terminal `python -m backend.server`).
3. Ingresar en el navegador a **`http://localhost:8000`**.

## Cuentas de demostración (Contraseña: `123456`)

- **Administrador:** `admin@cobranzajaen.pe`
- **Jefe de Cobranza:** `jefe@cobranzajaen.pe`
- **Cobrador (Empleado):** `cobrador@cobranzajaen.pe`
- **Cliente:** `cliente@cobranzajaen.pe`

## Estructura del proyecto

- `backend/`: Capa de lógica de negocio, API REST `/api/v1/*`, autenticación `bcrypt`, capa de datos SQLite (`data/cobranzas.db`) y exportaciones PDF (`reportlab`) y Excel (`openpyxl`).
- `frontend/`: Capa de presentación web responsiva (escritorio y móvil) sin dependencias externas.
- `docs/`: Documentación completa alineada a las Sesiones 01–13 del curso *Documentación de Proyectos de Software* (IESTP "4 de Junio de 1821"), incluyendo `database_mysql.sql`.
- `tests/`: Suite de pruebas automatizadas (`python -m unittest discover -s tests -v`).
