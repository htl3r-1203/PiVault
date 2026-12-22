"""KAN-39: Einträge (/api/vaults/{id}/entries, /api/entries)."""

import pytest

from app.core.config import settings
from tests.vault_helpers import (
    b64,
    db_rows,
    db_scalar,
    entry_payload,
    entry_update_payload,
    new_id,
    noncanonical,
    rnd,
    unb64,
)

ENTRY_SQL = (
    "SELECT HEX(PK_VaultEntry_ID), HEX(FK_vault_id), format_version, revision, encrypted_data, nonce, auth_tag, "
    "is_favorite, sort_order, last_accessed_at, deleted_at FROM vault_entries WHERE PK_VaultEntry_ID = UNHEX(:id)"
)


def hexid(value: str) -> str:
    return value.replace("-", "").upper()


@pytest.fixture
def vault(user_a):
    return user_a.make_vault()


def test_create_roundtrip_and_stored_bytes(user_a, vault, db):
    payload = entry_payload()
    r = user_a.post(f"/api/vaults/{vault['id']}/entries", payload)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["id"] == payload["id"] and body["vault_id"] == vault["id"]
    assert body["revision"] == 1 and body["format_version"] == 1
    assert (body["encrypted_data"], body["nonce"], body["auth_tag"]) == (
        payload["encrypted_data"], payload["nonce"], payload["auth_tag"])
    assert r.headers["cache-control"] == "no-store"

    row = db_rows(db, ENTRY_SQL, id=hexid(payload["id"]))[0]
    assert row[0] == hexid(payload["id"]) and row[1] == hexid(vault["id"])
    assert row[2:4] == (1, 1)
    assert row[4] == unb64(payload["encrypted_data"]) and row[5] == unb64(payload["nonce"])
    assert row[6] == unb64(payload["auth_tag"])
    # Favoriten und reservierte Spalten bleiben ungenutzt
    assert row[7:] == (None, None, None, None)


def test_get_single_entry(user_a, vault):
    entry = user_a.make_entry(vault["id"])
    r = user_a.get(f"/api/entries/{entry['id']}")
    assert r.status_code == 200 and r.json() == entry


def test_get_missing_entry_is_404(user_a):
    assert user_a.get(f"/api/entries/{new_id()}").status_code == 404


def test_create_in_missing_vault_is_404(user_a):
    r = user_a.post(f"/api/vaults/{new_id()}/entries", entry_payload())
    assert r.status_code == 404 and r.json()["code"] == "not_found"


def test_update_increments_revision(user_a, vault, db):
    entry = user_a.make_entry(vault["id"])
    update = entry_update_payload(entry)
    r = user_a.put(f"/api/entries/{entry['id']}", update)
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 2
    assert r.json()["encrypted_data"] == update["encrypted_data"]
    row = db_rows(db, ENTRY_SQL, id=hexid(entry["id"]))[0]
    assert row[3] == 2 and row[4] == unb64(update["encrypted_data"]) and row[7] is None
    assert user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(r.json())).json()["revision"] == 3


def test_stale_update_is_409(user_a, vault, db):
    entry = user_a.make_entry(vault["id"])
    assert user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(entry)).status_code == 200
    before = db_rows(db, ENTRY_SQL, id=hexid(entry["id"]))
    r = user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(entry))
    assert r.status_code == 409 and r.json()["code"] == "revision_conflict"
    assert db_rows(db, ENTRY_SQL, id=hexid(entry["id"])) == before


def test_update_missing_entry_is_404(user_a, vault):
    r = user_a.put(f"/api/entries/{new_id()}", entry_update_payload({"vault_id": vault["id"], "revision": 1}))
    assert r.status_code == 404


def test_update_into_a_missing_vault_is_404(user_a, vault):
    entry = user_a.make_entry(vault["id"])
    r = user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(entry, vault_id=new_id()))
    assert r.status_code == 404
    assert user_a.get(f"/api/entries/{entry['id']}").json() == entry


def test_move_between_own_vaults(user_a, vault, db):
    other = user_a.make_vault()
    entry = user_a.make_entry(vault["id"])
    update = entry_update_payload(entry, vault_id=other["id"])
    r = user_a.put(f"/api/entries/{entry['id']}", update)
    assert r.status_code == 200, r.text
    assert r.json()["vault_id"] == other["id"] and r.json()["revision"] == 2
    assert [e["id"] for e in user_a.get(f"/api/vaults/{vault['id']}/entries").json()["items"]] == []
    assert [e["id"] for e in user_a.get(f"/api/vaults/{other['id']}/entries").json()["items"]] == [entry["id"]]
    assert db_scalar(db, "SELECT HEX(FK_vault_id) FROM vault_entries") == hexid(other["id"])
    # Die Tresore selbst bleiben unverändert (Revision)
    assert user_a.get(f"/api/vaults/{vault['id']}").json()["revision"] == 1


def test_delete(user_a, vault, db):
    entry = user_a.make_entry(vault["id"])
    assert user_a.delete(f"/api/entries/{entry['id']}?revision=1").status_code == 204
    assert user_a.get(f"/api/entries/{entry['id']}").status_code == 404
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 0  # hartes Löschen, kein Papierkorb
    assert user_a.delete(f"/api/entries/{entry['id']}?revision=1").status_code == 404


def test_delete_with_stale_revision(user_a, vault):
    entry = user_a.make_entry(vault["id"])
    user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(entry))
    r = user_a.delete(f"/api/entries/{entry['id']}?revision=1")
    assert r.status_code == 409 and r.json()["code"] == "revision_conflict"
    assert user_a.get(f"/api/entries/{entry['id']}").status_code == 200
    assert user_a.delete(f"/api/entries/{entry['id']}?revision=2").status_code == 204


@pytest.mark.parametrize("query", ["", "?revision=0", "?revision=x", "?revision=1.5", "?revision=-1"])
def test_delete_needs_a_valid_revision(user_a, vault, query):
    entry = user_a.make_entry(vault["id"])
    assert user_a.delete(f"/api/entries/{entry['id']}{query}").status_code == 422
    assert user_a.get(f"/api/entries/{entry['id']}").status_code == 200


def test_duplicate_entry_id_is_409(user_a, user_b, vault):
    entry = user_a.make_entry(vault["id"])
    other_vault = user_a.make_vault()
    own = user_a.post(f"/api/vaults/{other_vault['id']}/entries", entry_payload(id=entry["id"]))
    b_vault = user_b.make_vault()
    foreign = user_b.post(f"/api/vaults/{b_vault['id']}/entries", entry_payload(id=entry["id"]))
    assert own.status_code == foreign.status_code == 409
    assert own.json() == foreign.json() == {"detail": "Diese ID ist bereits vergeben.", "code": "id_conflict"}
    assert user_a.get(f"/api/entries/{entry['id']}").json() == entry


def test_entry_limit_counts_over_all_vaults(user_a, vault, monkeypatch):
    monkeypatch.setattr(settings, "max_entries_per_user", 3)
    second = user_a.make_vault()
    user_a.make_entry(vault["id"])
    user_a.make_entry(second["id"])
    last = user_a.make_entry(second["id"])
    r = user_a.post(f"/api/vaults/{vault['id']}/entries", entry_payload())
    assert r.status_code == 409 and r.json()["code"] == "limit_reached"
    assert user_a.delete(f"/api/entries/{last['id']}?revision=1").status_code == 204
    assert user_a.post(f"/api/vaults/{vault['id']}/entries", entry_payload()).status_code == 201


def test_entry_limit_is_per_user(user_a, user_b, vault, monkeypatch):
    monkeypatch.setattr(settings, "max_entries_per_user", 1)
    user_a.make_entry(vault["id"])
    b_vault = user_b.make_vault()
    assert user_b.post(f"/api/vaults/{b_vault['id']}/entries", entry_payload()).status_code == 201


def test_no_entry_without_key_bundle(user_no_bundle):
    r = user_no_bundle.post(f"/api/vaults/{new_id()}/entries", entry_payload())
    assert r.status_code == 409 and r.json()["code"] == "no_key_bundle"


@pytest.mark.parametrize("field,value", [
    ("format_version", 0), ("format_version", 2), ("format_version", True), ("format_version", "1"),
    ("format_version", 1.0), ("format_version", None),
    ("encrypted_data", ""), ("encrypted_data", b64(rnd(262145))), ("encrypted_data", 7),
    ("encrypted_data", b64(rnd(10)) + "=="), ("encrypted_data", "a+b/"),
    ("nonce", b64(rnd(11))), ("nonce", b64(rnd(13))), ("auth_tag", b64(rnd(15))), ("auth_tag", b64(rnd(17))),
    ("id", "ABCDEF12-1111-4111-8111-111111111111"), ("id", "11111111-1111-1111-8111-111111111111"),
    ("id", "00000000-0000-0000-0000-000000000000"), ("id", 5), ("id", None),
])
def test_invalid_entry_fields(user_a, vault, db, field, value):
    r = user_a.post(f"/api/vaults/{vault['id']}/entries", entry_payload(**{field: value}))
    assert r.status_code == 422, r.text
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 0


def test_non_canonical_base64url(user_a, vault):
    assert user_a.post(f"/api/vaults/{vault['id']}/entries",
                       entry_payload(encrypted_data=noncanonical(b64(rnd(10))))).status_code == 422
    assert user_a.post(f"/api/vaults/{vault['id']}/entries",
                       entry_payload(auth_tag=noncanonical(b64(rnd(16))))).status_code == 422


def test_size_limits(user_a, vault):
    base = f"/api/vaults/{vault['id']}/entries"
    assert user_a.post(base, entry_payload(encrypted_data=b64(rnd(1)))).status_code == 201
    assert user_a.post(base, entry_payload(encrypted_data=b64(rnd(262144)))).status_code == 201
    assert user_a.post(base, entry_payload(encrypted_data=b64(rnd(262145)))).status_code == 422
    # Über dem Grenzwert für den ganzen Request (1 MiB): 413
    r = user_a.post(base, entry_payload(encrypted_data="A" * (1_048_576 + 10)))
    assert r.status_code == 413 and r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("extra", ["is_favorite", "favorite", "revision", "user_id", "vault_id", "sort_order", "deleted_at"])
def test_create_rejects_unknown_fields(user_a, vault, extra):
    # Favoriten gehören in den verschlüsselten Block, nie in ein Klartextfeld
    r = user_a.post(f"/api/vaults/{vault['id']}/entries", {**entry_payload(), extra: True})
    assert r.status_code == 422


def test_update_rejects_favorite_field(user_a, vault):
    entry = user_a.make_entry(vault["id"])
    r = user_a.put(f"/api/entries/{entry['id']}", {**entry_update_payload(entry), "is_favorite": True})
    assert r.status_code == 422


@pytest.mark.parametrize("revision", [0, -1, True, "1", 1.0, None, 4294967296])
def test_invalid_revision_in_update(user_a, vault, revision):
    entry = user_a.make_entry(vault["id"])
    r = user_a.put(f"/api/entries/{entry['id']}", entry_update_payload(entry, revision=revision))
    assert r.status_code == 422


def test_update_requires_all_fields(user_a, vault):
    entry = user_a.make_entry(vault["id"])
    for field in entry_update_payload(entry):
        body = entry_update_payload(entry)
        del body[field]
        assert user_a.put(f"/api/entries/{entry['id']}", body).status_code == 422, field


@pytest.mark.parametrize("path", ["/api/entries/x", "/api/entries/11111111-1111-4111-8111-11111111111A",
                                  "/api/vaults/x/entries", "/api/vaults/00000000-0000-0000-0000-000000000000/entries"])
def test_malformed_path_ids_are_422(user_a, path):
    assert user_a.get(path).status_code == 422


# ------------------------------------------------------------------ Listen und Paginierung
def test_list_is_empty(user_a, vault):
    assert user_a.get(f"/api/vaults/{vault['id']}/entries").json() == {"items": [], "next_cursor": None}
    assert user_a.get("/api/entries").json() == {"items": [], "next_cursor": None}


def test_global_list_and_vault_filter(user_a, vault):
    other = user_a.make_vault()
    a = user_a.make_entry(vault["id"])
    b = user_a.make_entry(other["id"])
    everything = user_a.get("/api/entries").json()["items"]
    assert {e["id"] for e in everything} == {a["id"], b["id"]}
    only_other = user_a.get(f"/api/entries?vault_id={other['id']}").json()["items"]
    assert [e["id"] for e in only_other] == [b["id"]]
    assert user_a.get(f"/api/entries?vault_id={new_id()}").status_code == 404
    assert user_a.get("/api/entries?vault_id=nope").status_code == 422


def collect(api, url, limit):
    """Alle Seiten einsammeln; liefert (Einträge, Anzahl Seiten)."""
    items, pages, cursor = [], 0, None
    while True:
        query = f"limit={limit}" + (f"&after={cursor}" if cursor else "")
        sep = "&" if "?" in url else "?"
        r = api.get(f"{url}{sep}{query}")
        assert r.status_code == 200, r.text
        body = r.json()
        items += body["items"]
        pages += 1
        cursor = body["next_cursor"]
        assert pages < 100
        if cursor is None:
            return items, pages


def test_pagination_walks_all_entries_in_a_stable_order(user_a, vault):
    created = {user_a.make_entry(vault["id"])["id"] for _ in range(7)}
    items, pages = collect(user_a, f"/api/vaults/{vault['id']}/entries", 3)
    ids = [e["id"] for e in items]
    assert pages == 3
    assert set(ids) == created and len(ids) == 7  # nichts doppelt, nichts fehlt
    assert ids == sorted(ids)  # aufsteigend nach ID (kanonische Kleinschreibung = Bytereihenfolge)
    # deterministisch: zweiter Durchlauf liefert dasselbe, auch mit anderer Seitengröße
    assert [e["id"] for e in collect(user_a, f"/api/vaults/{vault['id']}/entries", 3)[0]] == ids
    assert [e["id"] for e in collect(user_a, "/api/entries", 2)[0]] == ids
    assert [e["id"] for e in collect(user_a, "/api/entries", 200)[0]] == ids


def test_exact_page_boundary_has_no_extra_cursor(user_a, vault):
    for _ in range(4):
        user_a.make_entry(vault["id"])
    page = user_a.get("/api/entries?limit=4").json()
    assert len(page["items"]) == 4 and page["next_cursor"] is None
    page = user_a.get("/api/entries?limit=3").json()
    assert len(page["items"]) == 3 and page["next_cursor"] == page["items"][-1]["id"]


def test_default_page_size_is_applied(user_a, vault, monkeypatch):
    monkeypatch.setattr(settings, "entries_page_default", 2)
    for _ in range(3):
        user_a.make_entry(vault["id"])
    page = user_a.get("/api/entries").json()
    assert len(page["items"]) == 2 and page["next_cursor"] is not None


def test_cursor_for_an_unknown_id_still_works(user_a, vault):
    entries = [user_a.make_entry(vault["id"]) for _ in range(3)]
    ids = sorted(e["id"] for e in entries)
    page = user_a.get("/api/entries?after=00000000-0000-4000-8000-000000000000").json()
    assert [e["id"] for e in page["items"]] == ids
    page = user_a.get("/api/entries?after=ffffffff-ffff-4fff-bfff-ffffffffffff").json()
    assert page == {"items": [], "next_cursor": None}


def test_pagination_survives_deleting_the_cursor_entry(user_a, vault):
    for _ in range(5):
        user_a.make_entry(vault["id"])
    first = user_a.get("/api/entries?limit=2").json()
    last = first["items"][-1]
    assert user_a.delete(f"/api/entries/{last['id']}?revision=1").status_code == 204
    rest = user_a.get(f"/api/entries?limit=10&after={first['next_cursor']}").json()["items"]
    assert len(rest) == 3 and all(e["id"] > first["next_cursor"] for e in rest)


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "limit=-1", "limit=abc", "limit=1.5", "limit=",
                                   "after=abc", "after=11111111-1111-4111-8111-11111111111A", "after=",
                                   "after=00000000-0000-0000-0000-000000000000"])
def test_invalid_pagination_parameters(user_a, vault, query):
    assert user_a.get(f"/api/entries?{query}").status_code == 422
    assert user_a.get(f"/api/vaults/{vault['id']}/entries?{query}").status_code == 422


def test_limit_200_is_allowed(user_a, vault):
    assert user_a.get("/api/entries?limit=200").status_code == 200


def test_byte_budget_shortens_pages_but_never_empties_them(user_a, vault, monkeypatch):
    monkeypatch.setattr(settings, "entries_page_max_bytes", 1000)
    created = {user_a.make_entry(vault["id"], encrypted_data=b64(rnd(600)))["id"] for _ in range(4)}
    first = user_a.get("/api/entries?limit=200").json()
    assert len(first["items"]) == 1 and first["next_cursor"] == first["items"][0]["id"]  # 2 x 600 > 1000
    items, pages = collect(user_a, "/api/entries", 200)
    assert {e["id"] for e in items} == created and pages == 4

    # Ein einzelner Eintrag über dem Budget wird trotzdem geliefert (sonst käme man nie weiter)
    monkeypatch.setattr(settings, "entries_page_max_bytes", 10)
    items, pages = collect(user_a, "/api/entries", 200)
    assert len(items) == 4 and pages == 4


def test_small_entries_share_a_page_within_the_budget(user_a, vault, monkeypatch):
    monkeypatch.setattr(settings, "entries_page_max_bytes", 1000)
    for _ in range(5):
        user_a.make_entry(vault["id"], encrypted_data=b64(rnd(300)))
    page = user_a.get("/api/entries").json()
    assert len(page["items"]) == 3 and page["next_cursor"] is not None  # 3 x 300 <= 1000 < 4 x 300


def test_vault_list_of_foreign_vault_is_404(user_a, user_b, vault):
    assert user_b.get(f"/api/vaults/{vault['id']}/entries").status_code == 404
