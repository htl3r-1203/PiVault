"""Pydantic-Schemas für Schlüsselpaket, Tresore und Einträge (KAN-39).

Das Backend sieht ausschließlich Chiffretext. Alle Binärfelder kommen als base64url ohne Padding (RFC 4648 §5),
IDs als UUIDv4 in kanonischer Kleinschreibung. Es wird streng geprüft (keine stillschweigende Umwandlung von
Text in Zahlen, keine Bool-als-Zahl, keine zweite Schreibweise derselben Daten), und Fehlermeldungen
enthalten nie die übermittelten Werte.
"""

import base64
import binascii
import re
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictInt,
    model_validator,
)

# Unterstützte Formatversionen der verschlüsselten Blöcke (entspricht SUPPORTED_FORMAT_VERSIONS im Frontend)
SUPPORTED_FORMAT_VERSIONS = frozenset({1})

# Größenlimits (Bytes des Chiffretexts nach dem Dekodieren)
MAX_VAULT_NAME_BYTES = 1024  # VARBINARY(1024)
MAX_VAULT_DESCRIPTION_BYTES = 4096  # VARBINARY(4096)
MAX_ENTRY_BYTES = 256 * 1024  # = MAX_PLAINTEXT_BYTES im Frontend; der GCM-Chiffretext ist so lang wie der Klartext
NONCE_BYTES = 12
TAG_BYTES = 16
VAULT_KEY_BYTES = 32
KDF_SALT_MIN_BYTES = 16
KDF_SALT_MAX_BYTES = 32

MAX_REVISION = 2**32 - 1  # INT UNSIGNED

_B64URL_CHARS = re.compile(r"^[A-Za-z0-9_-]*$")
_UUID_V4 = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")


# ---------------------------------------------------------------- base64url
def decode_b64url(value: Any, min_bytes: int, max_bytes: int) -> bytes:
    """Dekodiert kanonisches base64url ohne Padding. Wirft ValueError (ohne den Wert in der Meldung)."""
    if not isinstance(value, str):
        raise ValueError("Erwartet wird ein base64url-Text.")
    # Längenvorprüfung vor dem Dekodieren: kein Speicheraufwand für überlange Eingaben
    if len(value) > (max_bytes * 4 + 2) // 3 + 1:
        raise ValueError("Der Wert ist zu lang.")
    if not _B64URL_CHARS.fullmatch(value) or len(value) % 4 == 1:
        raise ValueError("Ungültiges base64url (ohne Padding, nur A-Z a-z 0-9 - _).")
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (binascii.Error, ValueError):
        raise ValueError("Ungültiges base64url.") from None
    # Kanonisch: genau eine Schreibweise je Bytefolge (verwirft z. B. gesetzte Restbits im letzten Zeichen)
    if base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") != value:
        raise ValueError("Ungültiges base64url (nicht kanonisch).")
    if not min_bytes <= len(raw) <= max_bytes:
        if min_bytes == max_bytes:
            raise ValueError(f"Der Wert muss genau {min_bytes} Byte lang sein.")
        raise ValueError(f"Der Wert muss zwischen {min_bytes} und {max_bytes} Byte lang sein.")
    return raw


def encode_b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(bytes(raw)).rstrip(b"=").decode("ascii")


def _b64(min_bytes: int, max_bytes: int | None = None):
    max_bytes = min_bytes if max_bytes is None else max_bytes
    return Annotated[bytes, BeforeValidator(lambda v: decode_b64url(v, min_bytes, max_bytes))]


# ---------------------------------------------------------------- UUID
def check_uuid(value: Any) -> str:
    """Nur UUIDv4 in kanonischer Textform (kleingeschrieben, mit Bindestrichen, Variante 10xx)."""
    if not isinstance(value, str) or not _UUID_V4.fullmatch(value):
        raise ValueError("Ungültige ID (erwartet: UUIDv4 in Kleinschreibung).")
    return value


UuidStr = Annotated[str, AfterValidator(check_uuid)]


def uuid_to_bytes(value: str) -> bytes:
    return bytes.fromhex(value.replace("-", ""))


def bytes_to_uuid(raw: bytes) -> str:
    h = bytes(raw).hex()
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"


# ---------------------------------------------------------------- gemeinsame Typen
def _check_format_version(value: int) -> int:
    if value not in SUPPORTED_FORMAT_VERSIONS:
        raise ValueError("Nicht unterstützte Formatversion.")
    return value


FormatVersion = Annotated[StrictInt, AfterValidator(_check_format_version)]
Revision = Annotated[StrictInt, Field(ge=1, le=MAX_REVISION)]


class _Strict(BaseModel):
    # Unbekannte Felder abweisen; keine stillschweigende Typumwandlung
    model_config = ConfigDict(extra="forbid", strict=True)


# ---------------------------------------------------------------- Schlüsselpaket
class KdfParams(_Strict):
    """Argon2id-Parameter. Grenzen wie im Frontend (kdfParams.ts); alle Felder Pflicht, nur echte Ganzzahlen."""

    v: Annotated[StrictInt, Field(ge=1, le=1)]
    alg: Literal["argon2id"]
    m: Annotated[StrictInt, Field(ge=19456, le=262144)]  # Speicher in KiB
    t: Annotated[StrictInt, Field(ge=2, le=6)]  # Durchläufe
    p: Annotated[StrictInt, Field(ge=1, le=4)]  # Parallelität
    len: Annotated[StrictInt, Field(ge=32, le=32)]  # Länge des abgeleiteten Schlüssels in Byte

    @model_validator(mode="before")
    @classmethod
    def _only_plain_ints(cls, data: Any) -> Any:
        # bool ist in Python eine int-Unterklasse: True/False dürfen nie als Zahl durchgehen
        if isinstance(data, dict):
            for key in ("v", "m", "t", "p", "len"):
                if key in data and type(data[key]) is not int:
                    raise ValueError("Die KDF-Parameter müssen Ganzzahlen sein.")
        return data


class KeyBundleIn(_Strict):
    kdf_salt: _b64(KDF_SALT_MIN_BYTES, KDF_SALT_MAX_BYTES)
    kdf_params: KdfParams
    encrypted_vault_key: _b64(VAULT_KEY_BYTES)
    vault_key_nonce: _b64(NONCE_BYTES)
    vault_key_tag: _b64(TAG_BYTES)


class KeyBundleOut(BaseModel):
    kdf_salt: str
    kdf_params: KdfParams
    encrypted_vault_key: str
    vault_key_nonce: str
    vault_key_tag: str


# ---------------------------------------------------------------- Tresore
class _VaultBody(_Strict):
    format_version: FormatVersion
    encrypted_name: _b64(1, MAX_VAULT_NAME_BYTES)
    name_nonce: _b64(NONCE_BYTES)
    name_tag: _b64(TAG_BYTES)
    encrypted_description: _b64(1, MAX_VAULT_DESCRIPTION_BYTES) | None = None
    description_nonce: _b64(NONCE_BYTES) | None = None
    description_tag: _b64(TAG_BYTES) | None = None

    @model_validator(mode="after")
    def _description_complete(self):
        parts = (self.encrypted_description, self.description_nonce, self.description_tag)
        if any(p is not None for p in parts) and any(p is None for p in parts):
            raise ValueError("Beschreibung, Nonce und Tag müssen zusammen angegeben werden.")
        return self


class VaultCreate(_VaultBody):
    id: UuidStr


class VaultUpdate(_VaultBody):
    revision: Revision


class VaultOut(BaseModel):
    id: str
    format_version: int
    revision: int
    encrypted_name: str
    name_nonce: str
    name_tag: str
    encrypted_description: str | None
    description_nonce: str | None
    description_tag: str | None
    created_at: str
    updated_at: str


# ---------------------------------------------------------------- Einträge
class _EntryBody(_Strict):
    format_version: FormatVersion
    encrypted_data: _b64(1, MAX_ENTRY_BYTES)
    nonce: _b64(NONCE_BYTES)
    auth_tag: _b64(TAG_BYTES)


class EntryCreate(_EntryBody):
    id: UuidStr


class EntryUpdate(_EntryBody):
    # Zieltresor: derselbe Tresor wie bisher oder ein anderer (Verschieben; der Client verschlüsselt dann neu,
    # weil die Tresor-ID Teil des AAD ist)
    vault_id: UuidStr
    revision: Revision


class EntryOut(BaseModel):
    id: str
    vault_id: str
    format_version: int
    revision: int
    encrypted_data: str
    nonce: str
    auth_tag: str
    created_at: str
    updated_at: str


class EntryPage(BaseModel):
    items: list[EntryOut]
    next_cursor: str | None


__all__ = [
    "SUPPORTED_FORMAT_VERSIONS",
    "KdfParams",
    "KeyBundleIn",
    "KeyBundleOut",
    "VaultCreate",
    "VaultUpdate",
    "VaultOut",
    "EntryCreate",
    "EntryUpdate",
    "EntryOut",
    "EntryPage",
    "UuidStr",
    "Revision",
    "check_uuid",
    "uuid_to_bytes",
    "bytes_to_uuid",
    "encode_b64url",
    "decode_b64url",
]
