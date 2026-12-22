"""Einträge: /api/vaults/{id}/entries und /api/entries. Der ganze Eintrag ist ein clientseitig verschlüsselter Block.

Zugriffsprüfung: Ein Eintrag gehört dem Benutzer, dem sein Tresor gehört. Jede Abfrage und jede Änderung
verknüpft deshalb über vaults.FK_user_id; fremde Einträge sind nicht von fehlenden zu unterscheiden (404).
Verschieben (PUT mit anderer vault_id) prüft Quelle (Eintrag gehört dem Benutzer) UND Ziel (Tresor gehört ihm).

Eintragslisten sind seitenweise (Keyset-Paginierung nach ID, aufsteigend nach den 16 ID-Bytes), dazu mit einem
Byte-Budget je Seite, damit eine Seite nie unbegrenzt Chiffretext enthält.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import AuthContext, get_auth
from app.api.errors import limit_reached, not_found, revision_conflict
from app.api.vault_common import begin_user_write, iso, raise_id_conflict_or_reraise
from app.api.vaults import Revision
from app.core.config import settings
from app.db.models import Vault, VaultEntry
from app.schemas.vault import (
    EntryCreate,
    EntryOut,
    EntryPage,
    EntryUpdate,
    UuidStr,
    bytes_to_uuid,
    encode_b64url,
    uuid_to_bytes,
)
from app.db.session import get_db

router = APIRouter(tags=["entries"])

ENTRIES_PAGE_MAX = 200  # fester Höchstwert für ?limit

VaultPath = Annotated[UuidStr, Path()]
EntryPath = Annotated[UuidStr, Path()]
After = Annotated[UuidStr | None, Query()]
Limit = Annotated[int | None, Query(ge=1, le=ENTRIES_PAGE_MAX)]


def entry_out(e: VaultEntry) -> EntryOut:
    return EntryOut(
        id=bytes_to_uuid(e.id),
        vault_id=bytes_to_uuid(e.vault_id),
        format_version=e.format_version,
        revision=e.revision,
        encrypted_data=encode_b64url(e.encrypted_data),
        nonce=encode_b64url(e.nonce),
        auth_tag=encode_b64url(e.auth_tag),
        created_at=iso(e.created_at),
        updated_at=iso(e.updated_at),
    )


def _owned_vault(db: Session, user_id: int, vault_id: bytes) -> bool:
    return db.scalar(select(Vault.id).where(Vault.id == vault_id, Vault.user_id == user_id)) is not None


def _own_vault_ids(user_id: int):
    return select(Vault.id).where(Vault.user_id == user_id)


def _load(db: Session, user_id: int, entry_id: bytes) -> VaultEntry | None:
    return db.scalar(
        select(VaultEntry)
        .join(Vault, Vault.id == VaultEntry.vault_id)
        .where(VaultEntry.id == entry_id, Vault.user_id == user_id)
        .execution_options(populate_existing=True)
    )


def _stale_or_missing(db: Session, user_id: int, entry_id: bytes):
    exists = db.scalar(
        select(VaultEntry.id)
        .join(Vault, Vault.id == VaultEntry.vault_id)
        .where(VaultEntry.id == entry_id, Vault.user_id == user_id)
        .with_for_update(of=VaultEntry)
    )
    db.rollback()
    return revision_conflict() if exists is not None else not_found()


# ------------------------------------------------------------------ Anlegen
@router.post("/vaults/{vault_id}/entries", status_code=201, response_model=EntryOut)
def create_entry(
    vault_id: VaultPath, body: EntryCreate, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)
) -> EntryOut:
    user_id = begin_user_write(db, ctx, require_key_bundle=True)
    vid = uuid_to_bytes(vault_id)
    if not _owned_vault(db, user_id, vid):
        db.rollback()
        raise not_found()
    count = db.scalar(
        select(func.count())
        .select_from(VaultEntry)
        .join(Vault, Vault.id == VaultEntry.vault_id)
        .where(Vault.user_id == user_id)
    )
    if count >= settings.max_entries_per_user:
        db.rollback()
        raise limit_reached(f"Höchstzahl von {settings.max_entries_per_user} Einträgen erreicht.")
    entry_id = uuid_to_bytes(body.id)
    try:
        db.execute(
            insert(VaultEntry).values(
                id=entry_id,
                vault_id=vid,
                format_version=body.format_version,
                encrypted_data=body.encrypted_data,
                nonce=body.nonce,
                auth_tag=body.auth_tag,
            )
        )
    except IntegrityError as exc:
        raise_id_conflict_or_reraise(db, exc)
    out = entry_out(_load(db, user_id, entry_id))  # noch unter der Benutzersperre lesen, dann erst festschreiben
    db.commit()
    return out


# ------------------------------------------------------------------ Listen
def _page(db: Session, user_id: int, vault_id: bytes | None, limit: int | None, after: str | None) -> EntryPage:
    limit = settings.entries_page_default if limit is None else limit
    query = (
        select(VaultEntry.id, func.length(VaultEntry.encrypted_data))
        .join(Vault, Vault.id == VaultEntry.vault_id)
        .where(Vault.user_id == user_id)
    )
    if vault_id is not None:
        query = query.where(VaultEntry.vault_id == vault_id)
    if after is not None:
        query = query.where(VaultEntry.id > uuid_to_bytes(after))
    # Ein Eintrag mehr als verlangt: so weiß man, ob es weitergeht
    rows = db.execute(query.order_by(VaultEntry.id).limit(limit + 1)).all()

    chosen: list[bytes] = []
    total = 0
    for entry_id, size in rows[:limit]:
        if chosen and total + size > settings.entries_page_max_bytes:
            break  # Byte-Budget erreicht (mindestens ein Eintrag wird immer geliefert)
        chosen.append(entry_id)
        total += size
    has_more = len(rows) > len(chosen)

    items: list[EntryOut] = []
    if chosen:
        full = db.scalars(
            select(VaultEntry)
            .where(VaultEntry.id.in_(chosen))
            .order_by(VaultEntry.id)
            .execution_options(populate_existing=True)
        ).all()
        items = [entry_out(e) for e in full]
    return EntryPage(items=items, next_cursor=bytes_to_uuid(chosen[-1]) if has_more and chosen else None)


@router.get("/vaults/{vault_id}/entries", response_model=EntryPage)
def list_vault_entries(
    vault_id: VaultPath,
    limit: Limit = None,
    after: After = None,
    ctx: AuthContext = Depends(get_auth),
    db: Session = Depends(get_db),
) -> EntryPage:
    vid = uuid_to_bytes(vault_id)
    if not _owned_vault(db, ctx.user.id, vid):
        raise not_found()
    return _page(db, ctx.user.id, vid, limit, after)


@router.get("/entries", response_model=EntryPage)
def list_entries(
    vault_id: Annotated[UuidStr | None, Query()] = None,
    limit: Limit = None,
    after: After = None,
    ctx: AuthContext = Depends(get_auth),
    db: Session = Depends(get_db),
) -> EntryPage:
    vid = None
    if vault_id is not None:
        vid = uuid_to_bytes(vault_id)
        if not _owned_vault(db, ctx.user.id, vid):
            raise not_found()
    return _page(db, ctx.user.id, vid, limit, after)


# ------------------------------------------------------------------ Einzelner Eintrag
@router.get("/entries/{entry_id}", response_model=EntryOut)
def get_entry(entry_id: EntryPath, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)) -> EntryOut:
    entry = _load(db, ctx.user.id, uuid_to_bytes(entry_id))
    if entry is None:
        raise not_found()
    return entry_out(entry)


@router.put("/entries/{entry_id}", response_model=EntryOut)
def update_entry(
    entry_id: EntryPath, body: EntryUpdate, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)
) -> EntryOut:
    user_id = begin_user_write(db, ctx)
    eid = uuid_to_bytes(entry_id)
    target = uuid_to_bytes(body.vault_id)
    # Ziel: muss dem Benutzer gehören (auch wenn der Eintrag im selben Tresor bleibt)
    if not _owned_vault(db, user_id, target):
        db.rollback()
        raise not_found()
    # Quelle: der Eintrag muss in einem Tresor des Benutzers liegen (Unterabfrage in der Bedingung der Änderung)
    result = db.execute(
        update(VaultEntry)
        .where(
            VaultEntry.id == eid,
            VaultEntry.revision == body.revision,
            VaultEntry.vault_id.in_(_own_vault_ids(user_id)),
        )
        .values(
            vault_id=target,
            format_version=body.format_version,
            encrypted_data=body.encrypted_data,
            nonce=body.nonce,
            auth_tag=body.auth_tag,
            revision=VaultEntry.revision + 1,
        )
    )
    if result.rowcount != 1:
        raise _stale_or_missing(db, user_id, eid)
    out = entry_out(_load(db, user_id, eid))  # noch unter der Benutzersperre lesen, dann erst festschreiben
    db.commit()
    return out


@router.delete("/entries/{entry_id}", status_code=204, response_class=Response)
def delete_entry(
    entry_id: EntryPath, revision: Revision, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)
) -> Response:
    user_id = begin_user_write(db, ctx)
    eid = uuid_to_bytes(entry_id)
    result = db.execute(
        delete(VaultEntry).where(
            VaultEntry.id == eid,
            VaultEntry.revision == revision,
            VaultEntry.vault_id.in_(_own_vault_ids(user_id)),
        )
    )
    if result.rowcount != 1:
        raise _stale_or_missing(db, user_id, eid)
    db.commit()
    return Response(status_code=204)
