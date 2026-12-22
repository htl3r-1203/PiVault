"""Schlüsselpaket des Benutzers (Key-Wrapping): GET/POST /api/key-bundle.

Das Backend speichert nur Salt, KDF-Parameter und den verpackten Tresorschlüssel. Das Master-Passwort und der
entpackte Tresorschlüssel verlassen den Browser nie. Das Schlüsselpaket wird genau EINMAL angelegt und nie
überschrieben (ein Wechsel des Master-Passworts ist ein späteres, eigenes Feature).
"""

import json

from fastapi import APIRouter, Depends
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.api.deps import AuthContext, get_auth
from app.api.errors import key_bundle_exists, not_found
from app.api.vault_common import begin_user_write
from app.db.models import User
from app.db.session import get_db
from app.schemas.vault import KdfParams, KeyBundleIn, KeyBundleOut, encode_b64url

router = APIRouter(tags=["key-bundle"])


def _bundle_out(*, salt: bytes, params: dict | str, key: bytes, nonce: bytes, tag: bytes) -> KeyBundleOut:
    raw = json.loads(params) if isinstance(params, str) else params
    return KeyBundleOut(
        kdf_salt=encode_b64url(salt),
        kdf_params=KdfParams.model_validate(raw),
        encrypted_vault_key=encode_b64url(key),
        vault_key_nonce=encode_b64url(nonce),
        vault_key_tag=encode_b64url(tag),
    )


@router.get("/key-bundle", response_model=KeyBundleOut)
def get_key_bundle(ctx: AuthContext = Depends(get_auth)) -> KeyBundleOut:
    u = ctx.user
    if u.master_kdf_salt is None:
        raise not_found()
    return _bundle_out(
        salt=u.master_kdf_salt,
        params=u.master_kdf_params,
        key=u.encrypted_vault_key,
        nonce=u.vault_key_nonce,
        tag=u.vault_key_tag,
    )


@router.post("/key-bundle", status_code=201, response_model=KeyBundleOut)
def create_key_bundle(
    body: KeyBundleIn, ctx: AuthContext = Depends(get_auth), db: Session = Depends(get_db)
) -> KeyBundleOut:
    user_id = begin_user_write(db, ctx)
    # Atomar: nur wenn noch kein Schlüsselpaket existiert. Bei gleichzeitigen Anfragen gewinnt genau eine.
    result = db.execute(
        update(User)
        .where(User.id == user_id, User.master_kdf_salt.is_(None))
        .values(
            master_kdf_salt=body.kdf_salt,
            master_kdf_params=body.kdf_params.model_dump(),  # geprüft und in fester Schlüsselreihenfolge
            encrypted_vault_key=body.encrypted_vault_key,
            vault_key_nonce=body.vault_key_nonce,
            vault_key_tag=body.vault_key_tag,
        )
    )
    if result.rowcount != 1:
        db.rollback()
        raise key_bundle_exists()
    db.commit()
    return _bundle_out(
        salt=body.kdf_salt,
        params=body.kdf_params.model_dump(),
        key=body.encrypted_vault_key,
        nonce=body.vault_key_nonce,
        tag=body.vault_key_tag,
    )
