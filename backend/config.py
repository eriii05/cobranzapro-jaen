"""Configuración central del Sistema de Gestión de Cobranzas."""

import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
FRONTEND_DIR = BASE_DIR / "frontend"
DOCS_DIR = BASE_DIR / "docs"

DEFAULT_DB_PATH = Path(os.environ.get("COBRANZA_DB_PATH", str(DATA_DIR / "cobranzas.db")))
SECRET_KEY_PATH = DATA_DIR / ".secret_key"

APP_NAME = "CobranzaPro"
APP_VERSION = "1.5.0"
DEFAULT_PORT = int(os.environ.get("PORT") or os.environ.get("COBRANZA_PORT", "8000"))
TOKEN_TTL_SECONDS = 60 * 60 * 12  # 12 horas


def get_secret_key() -> bytes:
    """Obtiene o genera la clave secreta persistente para firmar tokens."""
    env_key = os.environ.get("COBRANZA_SECRET_KEY")
    if env_key:
        return env_key.encode("utf-8")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if SECRET_KEY_PATH.exists():
        return SECRET_KEY_PATH.read_bytes().strip()
    key = secrets.token_hex(32).encode("utf-8")
    SECRET_KEY_PATH.write_bytes(key)
    return key
