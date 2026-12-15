"""KAN-39: Tresore (/api/vaults)."""

import pytest

from app.core.config import settings
from tests.vault_helpers import (
    b64,
    db_rows,
    db_scalar,
    entry_payload,
    new_id,
    noncanonical,
    rnd,
    unb64,
    vault_payload,
    vault_update_payload,
)

VAULT_SQL = (
    "SELECT HEX(PK_Vault_ID), FK_user_id, format_version, revision, encrypted_name, name_nonce, name_tag, "
    "encrypted_description, description_nonce, description_tag FROM vaults WHERE PK_Vault_ID = UNHEX(:id)"
)


def uid_hex(value: str) -> str:
    return value.replace("-", "").upper()


def test_create_roundtrip_and_stored_bytes(user_a, db):
    payload = vault_payload()
    r = user_a.post("/api/vaults", payload)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["id"] == payload["id"]
    assert body["revision"] == 1
    assert body["format_version"] == 1
    assert body["encrypted_name"] == payload["encrypted_name"]
    assert body["name_nonce"] == payload["name_nonce"]
    assert body["name_tag"] == payload["name_tag"]
    assert body["encrypted_description"] is None
    assert body["created_at"].endswith("Z") and body["updated_at"].endswith("Z")
    assert r.headers["cache-control"] == "no-store"

    row = db_rows(db, VAULT_SQL, id=uid_hex(payload["id"]))[0]
    assert row[0] == uid_hex(payload["id"])
    assert row[1] == user_a.user_id
    assert row[2:4] == (1, 1)
    assert row[4] == unb64(payload["encrypted_name"])
    assert row[5] == unb64(payload["name_nonce"])
    assert row[6] == unb64(payload["name_tag"])
    assert row[7:] == (None, None, None)


def test_create_with_description_roundtrip(user_a, db):
    payload = vault_payload(
        encrypted_description=b64(rnd(300)), description_nonce=b64(rnd(12)), description_tag=b64(rnd(16))
    )
    body = user_a.post("/api/vaults", payload).json()
    for field in ("encrypted_description", "description_nonce", "description_tag"):
        assert body[field] == payload[field]
    row = db_rows(db, VAULT_SQL, id=uid_hex(payload["id"]))[0]
    assert row[7] == unb64(payload["encrypted_description"])


def test_get_and_list(user_a):
    first = user_a.make_vault()
    second = user_a.make_vault()
    assert user_a.get(f"/api/vaults/{first['id']}").json() == first
    listed = user_a.get("/api/vaults")
    assert listed.status_code == 200
    assert listed.headers["cache-control"] == "no-store"
    assert {v["id"] for v in listed.json()} == {first["id"], second["id"]}
    # Reihenfolge ist fest und wiederholbar
    assert [v["id"] for v in listed.json()] == [v["id"] for v in user_a.get("/api/vaults").json()]


def test_list_is_empty_without_vaults(user_a):
    assert user_a.get("/api/vaults").json() == []


def test_update_increments_revision(user_a, db):
    vault = user_a.make_vault(encrypted_description=b64(rnd(10)), description_nonce=b64(rnd(12)), description_tag=b64(rnd(16)))
    update = vault_update_payload(vault)  # ohne Beschreibung: sie wird entfernt
    r = user_a.put(f"/api/vaults/{vault['id']}", update)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["revision"] == 2
    assert body["id"] == vault["id"]
    assert body["encrypted_name"] == update["encrypted_name"]
    assert body["encrypted_description"] is None
    row = db_rows(db, VAULT_SQL, id=uid_hex(vault["id"]))[0]
    assert row[3] == 2 and row[4] == unb64(update["encrypted_name"]) and row[7:] == (None, None, None)

    third = user_a.put(f"/api/vaults/{vault['id']}", vault_update_payload(body))
    assert third.json()["revision"] == 3


def test_update_with_stale_revision_is_409_and_changes_nothing(user_a, db):
    vault = user_a.make_vault()
    ok = user_a.put(f"/api/vaults/{vault['id']}", vault_update_payload(vault))
    assert ok.status_code == 200
    before = db_rows(db, VAULT_SQL, id=uid_hex(vault["id"]))
    stale = user_a.put(f"/api/vaults/{vault['id']}", vault_update_payload(vault))  # Revision 1 ist veraltet
    assert stale.status_code == 409
    assert stale.json()["code"] == "revision_conflict"
    assert stale.headers["cache-control"] == "no-store"
    assert db_rows(db, VAULT_SQL, id=uid_hex(vault["id"])) == before


def test_update_missing_vault_is_404(user_a):
    r = user_a.put(f"/api/vaults/{new_id()}", vault_update_payload({"revision": 1}))
    assert r.status_code == 404
    assert r.json()["code"] == "not_found"


def test_delete_with_revision(user_a, db):
    vault = user_a.make_vault()
    assert user_a.delete(f"/api/vaults/{vault['id']}?revision=1").status_code == 204
    assert user_a.get(f"/api/vaults/{vault['id']}").status_code == 404
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 0


def test_delete_with_stale_revision_keeps_vault(user_a):
    vault = user_a.make_vault()
    user_a.put(f"/api/vaults/{vault['id']}", vault_update_payload(vault))
    r = user_a.delete(f"/api/vaults/{vault['id']}?revision=1")
    assert r.status_code == 409 and r.json()["code"] == "revision_conflict"
    assert user_a.get(f"/api/vaults/{vault['id']}").status_code == 200
    assert user_a.delete(f"/api/vaults/{vault['id']}?revision=2").status_code == 204


def test_delete_missing_is_404_and_second_delete_too(user_a):
    assert user_a.delete(f"/api/vaults/{new_id()}?revision=1").status_code == 404
    vault = user_a.make_vault()
    assert user_a.delete(f"/api/vaults/{vault['id']}?revision=1").status_code == 204
    assert user_a.delete(f"/api/vaults/{vault['id']}?revision=1").status_code == 404


@pytest.mark.parametrize("query", ["", "?revision=", "?revision=0", "?revision=01", "?revision=-1", "?revision=abc",
                                   "?revision=1.0", "?revision=%201", "?revision=%2B1", "?revision=true",
                                   "?revision=4294967296", "?revision=99999999999", "?revision=1&revision=2x"])
def test_delete_requires_a_canonical_revision(user_a, query):
    vault = user_a.make_vault()
    r = user_a.delete(f"/api/vaults/{vault['id']}{query}")
    assert r.status_code == 422, (query, r.status_code)
    assert "4294967296" not in r.text and "abc" not in r.text
    assert user_a.get(f"/api/vaults/{vault['id']}").status_code == 200


def test_duplicate_id_is_409_without_owner_information(user_a, user_b):
    vault = user_a.make_vault()
    own = user_a.post("/api/vaults", vault_payload(id=vault["id"]))
    foreign = user_b.post("/api/vaults", vault_payload(id=vault["id"]))
    assert own.status_code == foreign.status_code == 409
    assert own.json() == foreign.json() == {"detail": "Diese ID ist bereits vergeben.", "code": "id_conflict"}
    # Der fremde Tresor blieb unverändert, und User B hat nichts angelegt
    assert user_a.get(f"/api/vaults/{vault['id']}").json() == vault
    assert user_b.get("/api/vaults").json() == []


def test_vault_limit(user_a, monkeypatch):
    monkeypatch.setattr(settings, "max_vaults_per_user", 2)
    first = user_a.make_vault()
    user_a.make_vault()
    r = user_a.post("/api/vaults", vault_payload())
    assert r.status_code == 409 and r.json()["code"] == "limit_reached"
    assert len(user_a.get("/api/vaults").json()) == 2
    # Nach dem Löschen ist wieder Platz
    assert user_a.delete(f"/api/vaults/{first['id']}?revision=1").status_code == 204
    assert user_a.post("/api/vaults", vault_payload()).status_code == 201


def test_vault_limit_counts_per_user(user_a, user_b, monkeypatch):
    monkeypatch.setattr(settings, "max_vaults_per_user", 1)
    user_a.make_vault()
    assert user_b.post("/api/vaults", vault_payload()).status_code == 201


def test_default_limits_match_the_agreed_values():
    assert settings.max_vaults_per_user == 100
    assert settings.max_entries_per_user == 10_000


def test_no_vault_without_key_bundle(user_no_bundle, db):
    r = user_no_bundle.post("/api/vaults", vault_payload())
    assert r.status_code == 409 and r.json()["code"] == "no_key_bundle"
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 0


@pytest.mark.parametrize("bad_id", [
    "11111111-1111-4111-8111-11111111111A",  # Großbuchstabe
    "11111111-1111-1111-8111-111111111111",  # Version 1
    "11111111-1111-4111-c111-111111111111",  # falsche Variante
    "00000000-0000-0000-0000-000000000000",  # Nil
    "11111111111141118111111111111111",  # ohne Bindestriche
    " 11111111-1111-4111-8111-111111111111",
    "11111111-1111-4111-8111-111111111111\n",
    "{11111111-1111-4111-8111-111111111111}",
    "11111111-1111-4111-8111-1111111111111",
    "",
    1,
    None,
    True,
    ["11111111-1111-4111-8111-111111111111"],
])
def test_invalid_vault_ids(user_a, db, bad_id):
    r = user_a.post("/api/vaults", vault_payload(id=bad_id))
    assert r.status_code == 422, r.text
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 0


@pytest.mark.parametrize("field,value", [
    ("format_version", 0), ("format_version", 2), ("format_version", -1), ("format_version", True),
    ("format_version", "1"), ("format_version", 1.0), ("format_version", None), ("format_version", 256),
    ("encrypted_name", ""), ("encrypted_name", b64(rnd(1025))), ("encrypted_name", 5),
    ("encrypted_name", b64(rnd(10)) + "="), ("encrypted_name", "ab+/"),
    ("name_nonce", b64(rnd(11))), ("name_nonce", b64(rnd(13))),
    ("name_tag", b64(rnd(15))), ("name_tag", b64(rnd(17))),
])
def test_invalid_vault_fields(user_a, db, field, value):
    r = user_a.post("/api/vaults", vault_payload(**{field: value}))
    assert r.status_code == 422, r.text
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 0


def test_name_limit_is_1024_bytes(user_a):
    assert user_a.post("/api/vaults", vault_payload(encrypted_name=b64(rnd(1024)))).status_code == 201
    assert user_a.post("/api/vaults", vault_payload(encrypted_name=b64(rnd(1))) ).status_code == 201


def test_description_limit_and_completeness(user_a):
    full = {"description_nonce": b64(rnd(12)), "description_tag": b64(rnd(16))}
    assert user_a.post("/api/vaults", vault_payload(encrypted_description=b64(rnd(4096)), **full)).status_code == 201
    assert user_a.post("/api/vaults", vault_payload(encrypted_description=b64(rnd(4097)), **full)).status_code == 422
    assert user_a.post("/api/vaults", vault_payload(encrypted_description="", **full)).status_code == 422
    # Teilweise Beschreibung: jede Kombination ohne alle drei Felder wird abgelehnt
    parts = {"encrypted_description": b64(rnd(5)), "description_nonce": b64(rnd(12)), "description_tag": b64(rnd(16))}
    for omit in parts:
        partial = {k: v for k, v in parts.items() if k != omit}
        assert user_a.post("/api/vaults", vault_payload(**partial)).status_code == 422, omit
    for only in parts:
        assert user_a.post("/api/vaults", vault_payload(**{only: parts[only]})).status_code == 422, only
    # Explizites null ist wie "nicht vorhanden"
    nulls = {k: None for k in parts}
    assert user_a.post("/api/vaults", vault_payload(**nulls)).status_code == 201


def test_non_canonical_base64url_in_vault(user_a):
    assert user_a.post("/api/vaults", vault_payload(name_tag=noncanonical(b64(rnd(16))))).status_code == 422


def test_unknown_and_missing_fields(user_a):
    for extra in ("is_favorite", "user_id", "revision", "created_at", "FK_user_id"):
        r = user_a.post("/api/vaults", {**vault_payload(), extra: 1})
        assert r.status_code == 422, extra
    for field in ("id", "format_version", "encrypted_name", "name_nonce", "name_tag"):
        body = vault_payload()
        del body[field]
        assert user_a.post("/api/vaults", body).status_code == 422, field


@pytest.mark.parametrize("revision", [0, -1, True, "1", 1.0, None, 4294967296])
def test_invalid_revision_in_update(user_a, revision):
    vault = user_a.make_vault()
    r = user_a.put(f"/api/vaults/{vault['id']}", vault_update_payload(vault, revision=revision))
    assert r.status_code == 422
    assert user_a.get(f"/api/vaults/{vault['id']}").json()["revision"] == 1


def test_update_cannot_change_the_id_or_owner(user_a):
    vault = user_a.make_vault()
    for extra in ({"id": new_id()}, {"user_id": 99}):
        assert user_a.put(f"/api/vaults/{vault['id']}", {**vault_update_payload(vault), **extra}).status_code == 422


@pytest.mark.parametrize("path", ["/api/vaults/not-a-uuid", "/api/vaults/11111111-1111-4111-8111-11111111111A",
                                  "/api/vaults/00000000-0000-0000-0000-000000000000", "/api/vaults/1"])
def test_malformed_path_ids_are_422(user_a, path):
    assert user_a.get(path).status_code == 422
    assert user_a.put(path, vault_update_payload({"revision": 1})).status_code == 422
    assert user_a.delete(path + "?revision=1").status_code == 422


def test_deleting_a_vault_cascades_to_its_entries_only(user_a, user_b, db):
    vault_a1 = user_a.make_vault()
    vault_a2 = user_a.make_vault()
    vault_b = user_b.make_vault()
    for _ in range(3):
        user_a.make_entry(vault_a1["id"])
    keep_a = user_a.make_entry(vault_a2["id"])
    keep_b = user_b.make_entry(vault_b["id"])
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 5

    assert user_a.delete(f"/api/vaults/{vault_a1['id']}?revision=1").status_code == 204
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 2
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries WHERE FK_vault_id = UNHEX(:v)", v=uid_hex(vault_a1["id"])) == 0
    assert user_a.get(f"/api/entries/{keep_a['id']}").status_code == 200
    assert user_b.get(f"/api/entries/{keep_b['id']}").status_code == 200
    assert user_b.get(f"/api/vaults/{vault_b['id']}").status_code == 200
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 2


def test_stale_vault_delete_keeps_entries(user_a, db):
    vault = user_a.make_vault()
    user_a.make_entry(vault["id"])
    assert user_a.delete(f"/api/vaults/{vault['id']}?revision=9").status_code == 409
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 1


def test_entry_changes_do_not_bump_the_vault_revision(user_a):
    vault = user_a.make_vault()
    entry = user_a.make_entry(vault["id"])
    user_a.delete(f"/api/entries/{entry['id']}?revision=1")
    assert user_a.get(f"/api/vaults/{vault['id']}").json()["revision"] == 1


def test_entry_payload_is_not_a_vault_payload(user_a):
    assert user_a.post("/api/vaults", entry_payload()).status_code == 422
