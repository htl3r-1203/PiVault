"""Tresore: /api/vaults. Name und Beschreibung sind clientseitig verschlüsselt (siehe DOKUMENTATION.md).

Fremde Tresore sind nicht von nicht vorhandenen zu unterscheiden (immer 404). Änderungen und das Löschen
verlangen die erwartete Revision (optimistische Sperre, veraltet -> 409). Das Löschen eines Tresors löscht
seine Einträge mit (Fremdschlüssel ON DELETE CASCADE, kein Papierkorb).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response
from fastapi.exceptions import RequestValidationError
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import AuthContext, get_auth
from app.api.errors import limit_reached, not_found, revision_conflict
from app.api.vault_common import begin_user_write, iso, raise_id_conflict_or_reraise
from app.core.config import settings
from app.db.models import Vault
from app.db.session import get_db
from app.schemas.vault import (
    MAX_REVISION,
    UuidStr,
    VaultCreate,
    VaultOut,
    VaultUpdate,
    bytes_to_uuid,
    encode_b64url,
    uuid_to_bytes,
)

router = APIRouter(tags=["vaults"])

VaultId = Annotated[UuidStr, Path()]


def revision_query(revision: Annotated[str, Query(pattern=r"^[1-9][0-9]{0,9}$")]) -> int:
    """?revision=N: nur kanonische positive Ganzzahl (keine Leerzeichen, kein '+', keine Nullen am Anfang)."""
    value = int(revision)
    if value > MAX_REVISION:
        # Wie ein Validierungsfehler behandeln (422, ohne den Wert zu wiederholen)
        raise RequestValidationError([{"type": "value_error", "loc": ("query", "revision"), "msg": "Value error, Ungültige Revision."}])
    return value


Revision = Annotated[int, Depends(revision_query)]


def _opt(value: bytes | None) -> str | None:
    return None if value is None else encode_b64url(value)


def vault_out(v: Vault) -> VaultOut:
    return VaultOut(
        id=bytes_to_uuid(v.id),
        format_version=v.format_version,
        revision=v.revision,
        encrypted_name=encode_b64url(v.encrypted_name),
        name_nonce=encode_b64url(v.name_nonce),
        name_tag=encode_b64url(v.name_tag),
        encrypted_description=_opt(v.encrypted_description),
        description_nonce=_opt(v.description_nonce),
        description_tag=_opt(v.description_tag),
        created_at=iso(v.created_at),
        updated_at=iso(v.updated_at),
    )


def _load(db: Session, user_id: int, vault_id: bytes) -> Vault | None:
    return db.scalar(
        select(Vault)
        .where(Vault.id == vault_id, Vault.user_id == user_id)
        .execution_options(populate_existing=True)
    )


def _fields(body: VaultCreate | VaultUpdate) -> dict:
    return {
        "format_version": body.format_version,
        "encrypted_name": body.encrypted_name,
        "name_nonce": body.name_nonce,
        "name_tag": body.name_tag,
        "encrypted_description": body.encrypted_description,
        "description_nonce": body.description_nonce,
        "description_tag": body.description_tag,
    }


@router.post("/vaults", status_code=201, response_model=VaultOut)
def create_vault(body: VaultCreate, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)) -> VaultOut:
    user_id = begin_user_write(db, ctx, require_key_bundle=True)
    count = db.scalar(select(func.count()).select_from(Vault).where(Vault.user_id == user_id))
    if count >= settings.max_vaults_per_user:
        db.rollback()
        raise limit_reached(f"Höchstzahl von {settings.max_vaults_per_user} Tresoren erreicht.")
    vault_id = uuid_to_bytes(body.id)
    try:
        db.execute(insert(Vault).values(id=vault_id, user_id=user_id, **_fields(body)))
    except IntegrityError as exc:
        raise_id_conflict_or_reraise(db, exc)
    out = vault_out(_load(db, user_id, vault_id))  # noch unter der Benutzersperre lesen, dann erst festschreiben
    db.commit()
    return out


@router.get("/vaults", response_model=list[VaultOut])
def list_vaults(ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)) -> list[VaultOut]:
    # Höchstens max_vaults_per_user Zeilen: keine Seitenaufteilung nötig. Feste Reihenfolge.
    rows = db.scalars(
        select(Vault)
        .where(Vault.user_id == ctx.user.id)
        .order_by(Vault.created_at, Vault.id)
        .execution_options(populate_existing=True)
    ).all()
    return [vault_out(v) for v in rows]


@router.get("/vaults/{vault_id}", response_model=VaultOut)
def get_vault(vault_id: VaultId, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)) -> VaultOut:
    vault = _load(db, ctx.user.id, uuid_to_bytes(vault_id))
    if vault is None:
        raise not_found()
    return vault_out(vault)


def _stale_or_missing(db: Session, user_id: int, vault_id: bytes):
    """Nach einer wirkungslosen Änderung: gibt es den eigenen Tresor noch (dann veraltet) oder nicht (404)?"""
    exists = db.scalar(select(Vault.id).where(Vault.id == vault_id, Vault.user_id == user_id).with_for_update())
    db.rollback()
    return revision_conflict() if exists is not None else not_found()


@router.put("/vaults/{vault_id}", response_model=VaultOut)
def update_vault(
    vault_id: VaultId, body: VaultUpdate, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)
) -> VaultOut:
    user_id = begin_user_write(db, ctx)
    vid = uuid_to_bytes(vault_id)
    result = db.execute(
        update(Vault)
        .where(Vault.id == vid, Vault.user_id == user_id, Vault.revision == body.revision)
        .values(revision=Vault.revision + 1, **_fields(body))
    )
    if result.rowcount != 1:
        raise _stale_or_missing(db, user_id, vid)
    out = vault_out(_load(db, user_id, vid))  # noch unter der Benutzersperre lesen, dann erst festschreiben
    db.commit()
    return out


@router.delete("/vaults/{vault_id}", status_code=204, response_class=Response)
def delete_vault(
    vault_id: VaultId, revision: Revision, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)
) -> Response:
    user_id = begin_user_write(db, ctx)
    vid = uuid_to_bytes(vault_id)
    result = db.execute(
        delete(Vault).where(Vault.id == vid, Vault.user_id == user_id, Vault.revision == revision)
    )
    if result.rowcount != 1:
        raise _stale_or_missing(db, user_id, vid)
    db.commit()  # die Einträge des Tresors werden vom Fremdschlüssel (ON DELETE CASCADE) mitgelöscht
    return Response(status_code=204)
