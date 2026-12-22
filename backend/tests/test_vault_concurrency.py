"""KAN-39: gleichzeitige Anfragen (Threads, eigene Clients derselben Sitzung, Barriere für gleichzeitigen Start).

Geprüft werden Anlegen am Limit, doppelte IDs, Änderungen mit derselben Revision, Löschen gegen Ändern,
Verschieben gegen Änderungen und das Einrichten des Schlüsselpakets. Nie darf ein Serverfehler (5xx) auftreten.
"""

import threading
from concurrent.futures import ThreadPoolExecutor
from collections import Counter

import pytest

from app.core.config import settings
from tests.vault_helpers import (
    b64,
    bundle_payload,
    db_rows,
    db_scalar,
    entry_payload,
    entry_update_payload,
    new_id,
    rnd,
    unb64,
    vault_payload,
    vault_update_payload,
)


def hexid(value: str) -> str:
    return value.replace("-", "").upper()


def parallel(api, calls):
    """Führt Aufrufe gleichzeitig aus. Jeder Aufruf bekommt einen eigenen Client derselben Sitzung."""
    barrier = threading.Barrier(len(calls), timeout=30)
    clients = [api.clone() for _ in calls]

    def run(index):
        barrier.wait()
        return calls[index](clients[index])

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        results = list(pool.map(run, range(len(calls))))
    for r in results:
        assert r.status_code < 500, (r.status_code, r.text)
    return results


def statuses(results):
    return Counter(r.status_code for r in results)


def test_concurrent_key_bundle_setup_has_exactly_one_winner(user_no_bundle, db):
    payloads = [bundle_payload() for _ in range(8)]
    results = parallel(user_no_bundle, [lambda c, p=p: c.post("/api/key-bundle", p) for p in payloads])
    assert statuses(results) == {201: 1, 409: 7}
    assert {r.json()["code"] for r in results if r.status_code == 409} == {"key_bundle_exists"}
    winner = payloads[[r.status_code for r in results].index(201)]
    assert user_no_bundle.get("/api/key-bundle").json() == winner
    salt, = db_rows(db, "SELECT master_kdf_salt FROM users WHERE PK_User_ID = :u", u=user_no_bundle.user_id)[0]
    assert salt == unb64(winner["kdf_salt"])  # nichts vermischt, nichts überschrieben


def test_concurrent_creation_with_the_same_id(user_a, db):
    vid = new_id()
    results = parallel(user_a, [lambda c, i=i: c.post("/api/vaults", vault_payload(id=vid)) for i in range(8)])
    assert statuses(results) == {201: 1, 409: 7}
    assert {r.json()["code"] for r in results if r.status_code == 409} == {"id_conflict"}
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 1


def test_concurrent_vault_creation_never_exceeds_the_limit(user_a, db, monkeypatch):
    monkeypatch.setattr(settings, "max_vaults_per_user", 3)
    user_a.make_vault()
    results = parallel(user_a, [lambda c: c.post("/api/vaults", vault_payload()) for _ in range(10)])
    assert statuses(results) == {201: 2, 409: 8}
    assert {r.json()["code"] for r in results if r.status_code == 409} == {"limit_reached"}
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 3


def test_concurrent_entry_creation_never_exceeds_the_limit(user_a, db, monkeypatch):
    monkeypatch.setattr(settings, "max_entries_per_user", 5)
    v1, v2 = user_a.make_vault(), user_a.make_vault()
    user_a.make_entry(v1["id"])
    user_a.make_entry(v2["id"])
    calls = [lambda c, v=v: c.post(f"/api/vaults/{v['id']}/entries", entry_payload()) for v in (v1, v2) * 5]
    results = parallel(user_a, calls)
    assert statuses(results) == {201: 3, 409: 7}
    assert {r.json()["code"] for r in results if r.status_code == 409} == {"limit_reached"}
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 5


def test_limits_are_independent_between_users_under_load(user_a, user_b, db, monkeypatch):
    monkeypatch.setattr(settings, "max_vaults_per_user", 2)
    barrier = threading.Barrier(8, timeout=30)
    clients = [(user_a if i % 2 else user_b).clone() for i in range(8)]

    def create(i):
        barrier.wait()
        return clients[i].post("/api/vaults", vault_payload())

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(create, range(8)))
    by_user = {"a": [], "b": []}
    for i, r in enumerate(results):
        by_user["a" if i % 2 else "b"].append(r.status_code)
    assert Counter(by_user["a"]) == {201: 2, 409: 2} and Counter(by_user["b"]) == {201: 2, 409: 2}
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults WHERE FK_user_id = :u", u=user_a.user_id) == 2
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults WHERE FK_user_id = :u", u=user_b.user_id) == 2


def test_concurrent_vault_updates_with_the_same_revision(user_a, db):
    vault = user_a.make_vault()
    updates = [vault_update_payload(vault) for _ in range(8)]
    results = parallel(user_a, [lambda c, u=u: c.put(f"/api/vaults/{vault['id']}", u) for u in updates])
    assert statuses(results) == {200: 1, 409: 7}
    assert {r.json()["code"] for r in results if r.status_code == 409} == {"revision_conflict"}
    winner = updates[[r.status_code for r in results].index(200)]
    final = user_a.get(f"/api/vaults/{vault['id']}").json()
    assert final["revision"] == 2 and final["encrypted_name"] == winner["encrypted_name"]


def test_concurrent_entry_updates_with_the_same_revision(user_a):
    vault = user_a.make_vault()
    entry = user_a.make_entry(vault["id"])
    updates = [entry_update_payload(entry) for _ in range(8)]
    results = parallel(user_a, [lambda c, u=u: c.put(f"/api/entries/{entry['id']}", u) for u in updates])
    assert statuses(results) == {200: 1, 409: 7}
    winner = updates[[r.status_code for r in results].index(200)]
    final = user_a.get(f"/api/entries/{entry['id']}").json()
    assert final["revision"] == 2 and final["encrypted_data"] == winner["encrypted_data"]


def test_concurrent_updates_in_sequence_lose_nothing(user_a):
    """Jede Anfrage liest die aktuelle Revision und wiederholt bei 409: am Ende sind alle Änderungen durch."""
    vault = user_a.make_vault()
    entry = user_a.make_entry(vault["id"])
    barrier = threading.Barrier(6, timeout=30)
    clients = [user_a.clone() for _ in range(6)]

    def work(i):
        barrier.wait()
        for _ in range(60):
            current = clients[i].get(f"/api/entries/{entry['id']}").json()
            r = clients[i].put(f"/api/entries/{entry['id']}", entry_update_payload(current))
            if r.status_code == 200:
                return True
            assert r.status_code == 409
        return False

    with ThreadPoolExecutor(max_workers=6) as pool:
        assert all(pool.map(work, range(6)))
    assert user_a.get(f"/api/entries/{entry['id']}").json()["revision"] == 7  # 1 + 6 erfolgreiche Änderungen


@pytest.mark.parametrize("round_", range(8))
def test_delete_races_with_update(user_a, db, round_):
    vault = user_a.make_vault()
    entry = user_a.make_entry(vault["id"])
    results = parallel(user_a, [
        lambda c: c.delete(f"/api/entries/{entry['id']}?revision=1"),
        lambda c: c.put(f"/api/entries/{entry['id']}", entry_update_payload(entry)),
    ])
    deleted, updated = results
    # Genau ein Gewinner; der Verlierer meldet "weg" (404) oder "veraltet" (409)
    assert (deleted.status_code == 204) != (updated.status_code == 200)
    if deleted.status_code == 204:
        assert updated.status_code == 404
        assert user_a.get(f"/api/entries/{entry['id']}").status_code == 404
        assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 0
    else:
        assert deleted.status_code == 409
        assert user_a.get(f"/api/entries/{entry['id']}").json()["revision"] == 2


@pytest.mark.parametrize("round_", range(8))
def test_vault_delete_races_with_entry_creation(user_a, db, round_):
    vault = user_a.make_vault()
    existing = user_a.make_entry(vault["id"])
    new_entry = entry_payload()
    results = parallel(user_a, [
        lambda c: c.delete(f"/api/vaults/{vault['id']}?revision=1"),
        lambda c: c.post(f"/api/vaults/{vault['id']}/entries", new_entry),
    ])
    deleted, created = results
    assert deleted.status_code == 204
    assert created.status_code in (201, 404)  # 404, wenn der Tresor zuerst gelöscht wurde
    # Egal in welcher Reihenfolge: keine verwaisten Einträge, nichts bleibt im gelöschten Tresor
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 0
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 0
    assert user_a.get(f"/api/entries/{existing['id']}").status_code == 404


@pytest.mark.parametrize("round_", range(6))
def test_move_races_with_deleting_the_target_vault(user_a, db, round_):
    source, target = user_a.make_vault(), user_a.make_vault()
    entry = user_a.make_entry(source["id"])
    results = parallel(user_a, [
        lambda c: c.put(f"/api/entries/{entry['id']}", entry_update_payload(entry, vault_id=target["id"])),
        lambda c: c.delete(f"/api/vaults/{target['id']}?revision=1"),
    ])
    moved, deleted = results
    assert deleted.status_code == 204
    if moved.status_code == 200:  # zuerst verschoben, dann mit dem Zieltresor gelöscht
        assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 0
    else:  # Zieltresor war schon weg: der Eintrag blieb unverändert im Quelltresor
        assert moved.status_code == 404
        assert user_a.get(f"/api/entries/{entry['id']}").json() == entry
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults WHERE PK_Vault_ID = UNHEX(:v)", v=hexid(target["id"])) == 0


@pytest.mark.parametrize("round_", range(6))
def test_concurrent_moves_and_changes_of_one_entry(user_a, db, round_):
    x, y = user_a.make_vault(), user_a.make_vault()
    entry = user_a.make_entry(x["id"])
    results = parallel(user_a, [
        lambda c: c.put(f"/api/entries/{entry['id']}", entry_update_payload(entry, vault_id=y["id"])),
        lambda c: c.put(f"/api/entries/{entry['id']}", entry_update_payload(entry)),
        lambda c: c.put(f"/api/entries/{entry['id']}", entry_update_payload(entry, vault_id=y["id"])),
        lambda c: c.delete(f"/api/entries/{entry['id']}?revision=1"),
    ])
    assert statuses(results)[200] + statuses(results)[204] == 1  # genau eine Änderung mit Revision 1 gewinnt
    assert set(statuses(results)) <= {200, 204, 409, 404}
    if results[3].status_code == 204:
        assert user_a.get(f"/api/entries/{entry['id']}").status_code == 404
    else:
        final = user_a.get(f"/api/entries/{entry['id']}").json()
        assert final["revision"] == 2
        winner = next(r for r in results[:3] if r.status_code == 200)
        assert final == winner.json()
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") <= 1


def test_concurrent_cross_moves_keep_every_entry_exactly_once(user_a, db):
    x, y = user_a.make_vault(), user_a.make_vault()
    in_x = [user_a.make_entry(x["id"]) for _ in range(3)]
    in_y = [user_a.make_entry(y["id"]) for _ in range(3)]
    calls = [lambda c, e=e: c.put(f"/api/entries/{e['id']}", entry_update_payload(e, vault_id=y["id"])) for e in in_x]
    calls += [lambda c, e=e: c.put(f"/api/entries/{e['id']}", entry_update_payload(e, vault_id=x["id"])) for e in in_y]
    results = parallel(user_a, calls)
    assert statuses(results) == {200: 6}
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 6
    assert {e["id"] for e in user_a.get(f"/api/vaults/{x['id']}/entries").json()["items"]} == {e["id"] for e in in_y}
    assert {e["id"] for e in user_a.get(f"/api/vaults/{y['id']}/entries").json()["items"]} == {e["id"] for e in in_x}


def test_deleting_one_users_vault_does_not_disturb_another_user(user_a, user_b, db):
    va = user_a.make_vault()
    for _ in range(5):
        user_a.make_entry(va["id"])
    vb = user_b.make_vault()
    barrier = threading.Barrier(2, timeout=30)
    a, b = user_a.clone(), user_b.clone()

    def delete_a():
        barrier.wait()
        return a.delete(f"/api/vaults/{va['id']}?revision=1")

    def create_b():
        barrier.wait()
        return [b.post(f"/api/vaults/{vb['id']}/entries", entry_payload()).status_code for _ in range(5)]

    with ThreadPoolExecutor(max_workers=2) as pool:
        fa, fb = pool.submit(delete_a), pool.submit(create_b)
        assert fa.result().status_code == 204
        assert fb.result() == [201] * 5
    assert db_scalar(db, "SELECT COUNT(*) FROM vault_entries") == 5
    assert db_scalar(db, "SELECT COUNT(*) FROM vaults") == 1
