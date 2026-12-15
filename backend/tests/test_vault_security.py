"""KAN-39: Zugriffsschutz, Mandantentrennung, Header, Fehlermeldungen und Logs der Tresor-API."""

import logging
import re

import pytest
from fastapi.testclient import TestClient

from app.main import app
from tests.vault_helpers import (
    b64,
    bundle_payload,
    db_rows,
    db_scalar,
    entry_payload,
    entry_update_payload,
    new_id,
    rnd,
    vault_payload,
    vault_update_payload,
)

V = "11111111-1111-4111-8111-111111111111"
E = "22222222-2222-4222-8222-222222222222"

# (Methode, Pfad, Nutzlast): jede Route der Tresor-API
ROUTES = [
    ("GET", "/api/key-bundle", None),
    ("POST", "/api/key-bundle", bundle_payload()),
    ("GET", "/api/vaults", None),
    ("POST", "/api/vaults", vault_payload()),
    ("GET", f"/api/vaults/{V}", None),
    ("PUT", f"/api/vaults/{V}", vault_update_payload({"revision": 1})),
    ("DELETE", f"/api/vaults/{V}?revision=1", None),
    ("POST", f"/api/vaults/{V}/entries", entry_payload()),
    ("GET", f"/api/vaults/{V}/entries", None),
    ("GET", "/api/entries", None),
    ("GET", f"/api/entries/{E}", None),
    ("PUT", f"/api/entries/{E}", entry_update_payload({"vault_id": V, "revision": 1})),
    ("DELETE", f"/api/entries/{E}?revision=1", None),
]
MUTATING = [r for r in ROUTES if r[0] != "GET"]


def ids(routes):
    return [f"{m} {p.split('?')[0]}" for m, p, _ in routes]


def snapshot(db):
    return (
        db_rows(db, "SELECT * FROM vaults ORDER BY PK_Vault_ID"),
        db_rows(db, "SELECT * FROM vault_entries ORDER BY PK_VaultEntry_ID"),
    )


@pytest.mark.parametrize("method,path,body", ROUTES, ids=ids(ROUTES))
def test_anonymous_access_is_401(client, method, path, body):
    r = client.request(method, path, json=body)
    assert r.status_code == 401
    assert r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("method,path,body", MUTATING, ids=ids(MUTATING))
def test_missing_or_wrong_csrf_token_is_403(user_a, db, method, path, body):
    vault = user_a.make_vault()
    before = snapshot(db)
    for headers in ({}, {"X-CSRF-Token": "falsch"}, {"X-CSRF-Token": user_a.csrf[:-1] + "x"}):
        r = user_a.client.request(method, path, json=body, headers=headers)
        assert r.status_code == 403, (headers, r.text)
        assert r.headers["cache-control"] == "no-store"
    assert snapshot(db) == before
    assert user_a.get(f"/api/vaults/{vault['id']}").status_code == 200


@pytest.mark.parametrize("method,path,body", MUTATING, ids=ids(MUTATING))
def test_foreign_origin_is_403(user_a, db, method, path, body):
    user_a.make_vault()
    before = snapshot(db)
    r = user_a.client.request(method, path, json=body, headers={**user_a.headers, "Origin": "https://evil.example"})
    assert r.status_code == 403
    assert r.headers["cache-control"] == "no-store"
    assert snapshot(db) == before


def test_csrf_token_of_another_user_is_rejected(user_a, user_b):
    r = user_a.client.post("/api/vaults", json=vault_payload(), headers={"X-CSRF-Token": user_b.csrf})
    assert r.status_code == 403


def test_every_vault_route_is_covered_by_the_authentication_tests():
    """Wächter: Kommt eine neue Route unter /api/ hinzu, muss sie in ROUTES stehen (und damit den 401-/CSRF-Tests unterliegen)."""

    def normalize(path):
        return re.sub(r"\{[a-z_]+\}", "{id}", path)

    declared = {(m, normalize(p.split("?")[0]).replace(V, "{id}").replace(E, "{id}")) for m, p, _ in ROUTES}
    found = set()
    for path, operations in app.openapi()["paths"].items():
        if not path.startswith("/api/") or path.startswith(("/api/auth/", "/api/health", "/api/_test/")):
            continue
        for method in operations:
            found.add((method.upper(), normalize(path)))
    assert found == declared, (found - declared, declared - found)


# ------------------------------------------------------------------ Mandantentrennung
def test_cross_user_access_on_every_endpoint_is_404_and_changes_nothing(user_a, user_b, db):
    va = user_a.make_vault()
    ea = user_a.make_entry(va["id"])
    vb = user_b.make_vault()
    eb = user_b.make_entry(vb["id"])
    before = snapshot(db)

    attempts = [
        ("GET", f"/api/vaults/{va['id']}", None),
        ("PUT", f"/api/vaults/{va['id']}", vault_update_payload(va)),
        ("PUT", f"/api/vaults/{va['id']}", vault_update_payload(va, revision=99)),  # falsche Revision: trotzdem 404, nicht 409
        ("DELETE", f"/api/vaults/{va['id']}?revision=1", None),
        ("DELETE", f"/api/vaults/{va['id']}?revision=99", None),
        ("GET", f"/api/vaults/{va['id']}/entries", None),
        ("POST", f"/api/vaults/{va['id']}/entries", entry_payload()),
        ("GET", f"/api/entries?vault_id={va['id']}", None),
        ("GET", f"/api/entries/{ea['id']}", None),
        ("PUT", f"/api/entries/{ea['id']}", entry_update_payload(ea)),  # Quelle fremd, Ziel fremd
        ("PUT", f"/api/entries/{ea['id']}", entry_update_payload(ea, vault_id=vb["id"])),  # Quelle fremd, Ziel eigen
        ("PUT", f"/api/entries/{eb['id']}", entry_update_payload(eb, vault_id=va["id"])),  # Quelle eigen, Ziel fremd
        ("DELETE", f"/api/entries/{ea['id']}?revision=1", None),
        ("DELETE", f"/api/entries/{ea['id']}?revision=99", None),
    ]
    for method, path, body in attempts:
        r = user_b.client.request(method, path, json=body, headers=user_b.headers)
        assert r.status_code == 404, (method, path, r.status_code, r.text)
        assert r.json() == {"detail": "Nicht gefunden.", "code": "not_found"}, (method, path)
        assert r.headers["cache-control"] == "no-store"
    assert snapshot(db) == before


def test_foreign_and_missing_resources_look_identical(user_a, user_b):
    va = user_a.make_vault()
    ea = user_a.make_entry(va["id"])
    for foreign, missing in [(f"/api/vaults/{va['id']}", f"/api/vaults/{new_id()}"),
                             (f"/api/entries/{ea['id']}", f"/api/entries/{new_id()}"),
                             (f"/api/vaults/{va['id']}/entries", f"/api/vaults/{new_id()}/entries")]:
        a, b = user_b.get(foreign), user_b.get(missing)
        assert (a.status_code, a.json()) == (b.status_code, b.json()) == (404, {"detail": "Nicht gefunden.", "code": "not_found"})


def test_lists_never_leak_other_users_data(user_a, user_b):
    va = user_a.make_vault()
    user_a.make_entry(va["id"])
    assert user_b.get("/api/vaults").json() == []
    assert user_b.get("/api/entries").json() == {"items": [], "next_cursor": None}
    vb = user_b.make_vault()
    assert [v["id"] for v in user_b.get("/api/vaults").json()] == [vb["id"]]
    assert user_b.get("/api/entries").json()["items"] == []
    assert user_a.get("/api/key-bundle").json() != user_b.get("/api/key-bundle").json()


def test_moves_need_source_and_target_ownership(user_a, user_b):
    va, vb = user_a.make_vault(), user_b.make_vault()
    own_a2 = user_a.make_vault()
    ea = user_a.make_entry(va["id"])
    # in einen fremden Tresor
    assert user_a.put(f"/api/entries/{ea['id']}", entry_update_payload(ea, vault_id=vb["id"])).status_code == 404
    # in einen eigenen Tresor klappt
    assert user_a.put(f"/api/entries/{ea['id']}", entry_update_payload(ea, vault_id=own_a2["id"])).status_code == 200
    assert user_b.get("/api/entries").json()["items"] == []
    assert user_a.get(f"/api/entries/{ea['id']}").json()["vault_id"] == own_a2["id"]


def test_user_separation_when_deleting_a_vault(user_a, user_b, db):
    va, vb = user_a.make_vault(), user_b.make_vault()
    user_a.make_entry(va["id"])
    eb = user_b.make_entry(vb["id"])
    assert user_a.delete(f"/api/vaults/{va['id']}?revision=1").status_code == 204
    assert user_b.get(f"/api/entries/{eb['id']}").json() == eb
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 1
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 1


def test_deleting_a_user_removes_vaults_and_entries(user_a, user_b, db):
    va, vb = user_a.make_vault(), user_b.make_vault()
    user_a.make_entry(va["id"])
    user_b.make_entry(vb["id"])
    from sqlalchemy import text

    db.execute(text("DELETE FROM users WHERE PK_User_ID = :u"), {"u": user_a.user_id})
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 1
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 1


# ------------------------------------------------------------------ Antwortheader
def test_no_store_on_every_kind_of_response(user_a, user_b, client):
    v = user_a.make_vault()
    e = user_a.make_entry(v["id"])
    responses = {
        200: user_a.get("/api/vaults"),
        201: user_a.post("/api/vaults", vault_payload()),
        204: user_a.delete(f"/api/entries/{e['id']}?revision=1"),
        401: client.get("/api/vaults"),
        403: user_a.client.post("/api/vaults", json=vault_payload()),
        404: user_b.get(f"/api/vaults/{v['id']}"),
        409: user_a.post("/api/vaults", vault_payload(id=v["id"])),
        413: user_a.post("/api/vaults", vault_payload(encrypted_name="A" * 1_100_000)),
        422: user_a.post("/api/vaults", {"id": "x"}),
    }
    for status, r in responses.items():
        assert r.status_code == status, status
        assert r.headers["cache-control"] == "no-store", status
        assert r.headers["x-content-type-options"] == "nosniff", status
    assert client.get("/api/gibt-es-nicht").headers["cache-control"] == "no-store"


def test_server_errors_are_generic_and_not_cached(user_a, monkeypatch):
    from app.api import vaults

    def boom(*args, **kwargs):
        raise RuntimeError("interne Details")

    monkeypatch.setattr(vaults, "vault_out", boom)
    crash_client = TestClient(app, raise_server_exceptions=False)
    crash_client.cookies.set("pivault_session", user_a.client.cookies.get("pivault_session"))
    r = crash_client.get("/api/vaults/" + new_id())
    assert r.status_code == 404  # vault_out wird für fehlende Tresore nicht aufgerufen
    r = crash_client.post("/api/vaults", json=vault_payload(), headers=user_a.headers)
    assert r.status_code == 500
    assert r.json() == {"detail": "Interner Serverfehler."}
    assert r.headers["cache-control"] == "no-store"
    assert "interne Details" not in r.text


# ------------------------------------------------------------------ Keine sensiblen Daten in Antworten und Logs
CANARY = "GEHEIM-CANARY-4711"


def test_errors_do_not_echo_submitted_values(user_a, db):
    attacks = [
        ("POST", "/api/vaults", vault_payload(id=CANARY)),
        ("POST", "/api/vaults", vault_payload(encrypted_name=CANARY)),
        ("POST", "/api/vaults", vault_payload(name_nonce=CANARY + "=")),
        ("POST", "/api/vaults", {**vault_payload(), CANARY: CANARY}),
        ("POST", "/api/vaults", vault_payload(format_version=CANARY)),
        ("POST", "/api/key-bundle", bundle_payload(kdf_salt=CANARY)),
        ("POST", "/api/key-bundle", bundle_payload(kdf_params={"v": 1, "alg": CANARY, "m": CANARY, "t": 3, "p": 1, "len": 32})),
        ("POST", "/api/key-bundle", bundle_payload(kdf_params={"v": 1, "alg": "argon2id", "m": True, "t": 3, "p": 1, "len": 32})),
        ("PUT", f"/api/vaults/{CANARY}", vault_update_payload({"revision": 1})),
        ("GET", f"/api/entries?after={CANARY}", None),
        ("GET", f"/api/entries?limit={CANARY}", None),
        ("DELETE", f"/api/vaults/{new_id()}?revision={CANARY}", None),
    ]
    for method, path, body in attacks:
        r = user_a.client.request(method, path, json=body, headers=user_a.headers)
        assert r.status_code == 422, (method, path, r.status_code)
        assert CANARY not in r.text, (method, path)
        # jeder Eintrag besteht nur aus Feldname und fester Meldung (der Feldname stammt aus dem Schema, nicht aus der Eingabe)
        for item in r.json()["detail"]:
            assert set(item) == {"field", "message"}


def test_malformed_json_is_rejected_without_echo(user_a):
    r = user_a.client.post("/api/vaults", content=f'{{"id": "{CANARY}", ', headers={**user_a.headers, "content-type": "application/json"})
    assert r.status_code == 422
    assert CANARY not in r.text


def test_sql_injection_strings_are_just_invalid(user_a, db):
    evil = "'; DROP TABLE vaults; --"
    assert user_a.post("/api/vaults", vault_payload(id=evil)).status_code == 422
    assert user_a.get(f"/api/vaults/{evil}").status_code == 422
    assert user_a.get(f"/api/entries?after={evil}").status_code == 422
    assert user_a.delete(f"/api/vaults/{new_id()}?revision=1 OR 1=1").status_code == 422
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 0


def test_logs_contain_no_ciphertext_ids_or_payload(user_a, user_b, caplog):
    caplog.set_level(logging.DEBUG)
    secret_name = b64(rnd(40))
    vault = user_a.make_vault(encrypted_name=secret_name)
    entry_data = b64(rnd(64))
    entry = user_a.make_entry(vault["id"], encrypted_data=entry_data)
    # Erfolge, Konflikte, Fehler, fremde Zugriffe
    user_a.post("/api/vaults", vault_payload(id=vault["id"], encrypted_name=secret_name))
    user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(entry, revision=9))
    user_a.post("/api/vaults", vault_payload(encrypted_name=CANARY))
    user_b.get(f"/api/entries/{entry['id']}")
    user_b.put(f"/api/entries/{entry['id']}", entry_update_payload(entry))
    # Nur Logs des Servers: der Test-Client (httpx) protokolliert die angefragten URLs selbst
    logged = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith(("httpx", "httpcore", "asyncio")))
    for secret in (secret_name, entry_data, CANARY, vault["id"], entry["id"], entry["nonce"], entry["auth_tag"]):
        assert secret not in logged, secret[:8]


def test_the_vault_key_never_appears_in_responses(user_a):
    """Das Backend kennt nur den verpackten Schlüssel und liefert ihn nur an den Besitzer."""
    bundle = user_a.get("/api/key-bundle").json()
    assert set(bundle) == {"kdf_salt", "kdf_params", "encrypted_vault_key", "vault_key_nonce", "vault_key_tag"}
