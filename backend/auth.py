"""Autenticación con bcrypt, tokens firmados HMAC-SHA256 y control RBAC."""

import base64
import hashlib
import hmac
import json
import time
from typing import Any

import bcrypt

from .config import TOKEN_TTL_SECONDS, get_secret_key

ROLES_VALIDOS = ("admin", "jefe_cobranza", "cobrador", "cliente")
ROLES_STAFF = ("admin", "jefe_cobranza", "cobrador")
ROLES_GESTION = ("admin", "jefe_cobranza")


def verify_password(plain_password: str, password_hash: str) -> bool:
    """Verifica una contraseña en texto plano contra su hash bcrypt."""
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def create_token(user_row: dict[str, Any]) -> str:
    """Crea un token firmado estilo JWT usando HMAC-SHA256."""
    header = base64.urlsafe_b64encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()).rstrip(b"=")
    now = int(time.time())
    payload_dict = {
        "sub": user_row["id_usuario"],
        "email": user_row["email"],
        "nombre": user_row["nombre_completo"],
        "rol": user_row["rol"],
        "iat": now,
        "exp": now + TOKEN_TTL_SECONDS,
    }
    payload = base64.urlsafe_b64encode(json.dumps(payload_dict, ensure_ascii=False).encode()).rstrip(b"=")
    signing_input = header + b"." + payload
    sig = hmac.new(get_secret_key(), signing_input, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=")
    return (signing_input + b"." + sig_b64).decode("ascii")


def decode_token(token: str) -> dict[str, Any] | None:
    """Decodifica y valida firma y expiración de un token."""
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        header_b64, payload_b64, sig_b64 = parts
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = hmac.new(get_secret_key(), signing_input, hashlib.sha256).digest()
        padded_sig = sig_b64 + "=" * (-len(sig_b64) % 4)
        actual_sig = base64.urlsafe_b64decode(padded_sig.encode("ascii"))
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        padded_payload = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded_payload.encode("ascii")).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def sign_factura_pdf_token(fid: int) -> str:
    """Firma HMAC corta para enlace público de descarga de estado de cuenta PDF."""
    return hmac.new(get_secret_key(), f"factura-pdf:{int(fid)}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]


def verify_factura_pdf_token(fid: int, sig: str) -> bool:
    """Verifica la firma HMAC del enlace público de PDF de factura."""
    if not sig:
        return False
    return hmac.compare_digest(sign_factura_pdf_token(fid), str(sig))
