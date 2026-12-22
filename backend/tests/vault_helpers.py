"""Hilfen für die Tests der Tresor-API (KAN-39): Nutzlasten, angemeldete Clients, Datenbankprüfungen."""

import base64
import os
import uuid

from fastapi.testclient import TestClient

from app.core.rate_limit import rate_limiter
from app.main import app
from tests.conftest import PASSWORD, user_payload

KDF = {"v": 1, "alg": "argon2id", "m": 32768, "t": 3, "p": 1, "len": 32}
B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def rnd(n: int) -> bytes:
    return os.urandom(n)


def new_id() -> str:
    return str(uuid.uuid4())


def noncanonical(text: str) -> str:
    """Gleiche Bytes, aber andere Schreibweise (gesetzte Restbits im letzten Zeichen), falls das möglich ist."""
    raw = unb64(text)
    for ch in B64URL_ALPHABET:
        candidate = text[:-1] + ch
        if candidate != text and unb64(candidate) == raw:
            return candidate
    raise AssertionError("keine nicht-kanonische Schreibweise möglich")


def bundle_payload(**overrides) -> dict:
    data = {
        "kdf_salt": b64(rnd(16)),
        "kdf_params": dict(KDF),
        "encrypted_vault_key": b64(rnd(32)),
        "vault_key_nonce": b64(rnd(12)),
        "vault_key_tag": b64(rnd(16)),
    }
    data.update(overrides)
    return data


def vault_payload(**overrides) -> dict:
    data = {
        "id": new_id(),
        "format_version": 1,
        "encrypted_name": b64(rnd(40)),
        "name_nonce": b64(rnd(12)),
        "name_tag": b64(rnd(16)),
    }
    data.update(overrides)
    return data


def vault_update_payload(vault: dict, **overrides) -> dict:
    """PUT-Nutzlast mit neuem Chiffretext und der Revision des bekannten Standes."""
    data = {
        "format_version": 1,
        "revision": vault["revision"],
        "encrypted_name": b64(rnd(33)),
        "name_nonce": b64(rnd(12)),
        "name_tag": b64(rnd(16)),
    }
    data.update(overrides)
    return data


def entry_payload(**overrides) -> dict:
    data = {
        "id": new_id(),
        "format_version": 1,
        "encrypted_data": b64(rnd(120)),
        "nonce": b64(rnd(12)),
        "auth_tag": b64(rnd(16)),
    }
    data.update(overrides)
    return data


def entry_update_payload(entry: dict, **overrides) -> dict:
    data = {
        "vault_id": entry["vault_id"],
        "format_version": 1,
        "revision": entry["revision"],
        "encrypted_data": b64(rnd(77)),
        "nonce": b64(rnd(12)),
        "auth_tag": b64(rnd(16)),
    }
    data.update(overrides)
    return data


class Api:
    """Angemeldeter Benutzer mit CSRF-Token; `clone()` liefert einen zweiten Client derselben Sitzung (Threads)."""

    def __init__(self, client: TestClient, csrf: str, user_id: int | None = None):
        self.client = client
        self.csrf = csrf
        self.user_id = user_id

    @property
    def headers(self) -> dict:
        return {"X-CSRF-Token": self.csrf}

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def post(self, path, json=None, **kw):
        return self.client.post(path, json=json, headers=self.headers, **kw)

    def put(self, path, json=None, **kw):
        return self.client.put(path, json=json, headers=self.headers, **kw)

    def delete(self, path, **kw):
        return self.client.delete(path, headers=self.headers, **kw)

    def clone(self) -> "Api":
        other = TestClient(app)
        other.cookies.set("pivault_session", self.client.cookies.get("pivault_session"))
        return Api(other, self.csrf, self.user_id)

    # --- Kurzformen, die den Erfolg gleich prüfen
    def make_vault(self, **overrides) -> dict:
        r = self.post("/api/vaults", vault_payload(**overrides))
        assert r.status_code == 201, r.text
        return r.json()

    def make_entry(self, vault_id: str, **overrides) -> dict:
        r = self.post(f"/api/vaults/{vault_id}/entries", entry_payload(**overrides))
        assert r.status_code == 201, r.text
        return r.json()


def make_user(index: int, *, bundle: bool = True) -> Api:
    """Registriert und meldet einen Benutzer an (Rate-Limits werden dafür zurückgesetzt)."""
    rate_limiter.reset()
    client = TestClient(app)
    payload = user_payload(username=f"tester{index}", email=f"tester{index}@example.org")
    r = client.post("/api/auth/register", json=payload)
    assert r.status_code == 201, r.text
    rate_limiter.reset()
    r = client.post("/api/auth/login", json={"identifier": payload["email"], "password": PASSWORD})
    assert r.status_code == 200, r.text
    api = Api(client, r.json()["csrf_token"], r.json()["user"]["id"] if "user" in r.json() else None)
    if api.user_id is None:
        api.user_id = client.get("/api/auth/me").json()["user"]["id"]
    if bundle:
        assert api.post("/api/key-bundle", bundle_payload()).status_code == 201
    rate_limiter.reset()
    return api


def db_rows(db, sql: str, **params):
    from sqlalchemy import text

    return db.execute(text(sql), params).all()


def db_scalar(db, sql: str, **params):
    from sqlalchemy import text

    return db.execute(text(sql), params).scalar()
