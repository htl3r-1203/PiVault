"""KAN-39: Schlüsselpaket (GET/POST /api/key-bundle)."""

import json

import pytest

from tests.vault_helpers import KDF, b64, bundle_payload, db_rows, noncanonical, rnd, unb64

BUNDLE_SQL = (
    "SELECT master_kdf_salt, master_kdf_params, encrypted_vault_key, vault_key_nonce, vault_key_tag "
    "FROM users WHERE PK_User_ID = :uid"
)


def stored(db, api):
    return db_rows(db, BUNDLE_SQL, uid=api.user_id)[0]


def test_get_before_setup_is_404(user_no_bundle):
    r = user_no_bundle.get("/api/key-bundle")
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-store"


def test_create_roundtrip_and_stored_bytes(user_no_bundle, db):
    payload = bundle_payload()
    r = user_no_bundle.post("/api/key-bundle", payload)
    assert r.status_code == 201, r.text
    assert r.json() == payload

    got = user_no_bundle.get("/api/key-bundle")
    assert got.status_code == 200
    assert got.json() == payload

    salt, params, key, nonce, tag = stored(db, user_no_bundle)
    assert salt == unb64(payload["kdf_salt"])
    assert key == unb64(payload["encrypted_vault_key"])
    assert nonce == unb64(payload["vault_key_nonce"])
    assert tag == unb64(payload["vault_key_tag"])
    assert json.loads(params) == KDF


def test_bundle_is_per_user(user_a, user_b):
    a = user_a.get("/api/key-bundle").json()
    b = user_b.get("/api/key-bundle").json()
    assert a != b


def test_second_post_never_overwrites(user_no_bundle, db):
    first = bundle_payload()
    assert user_no_bundle.post("/api/key-bundle", first).status_code == 201
    before = stored(db, user_no_bundle)
    r = user_no_bundle.post("/api/key-bundle", bundle_payload())
    assert r.status_code == 409
    assert r.json()["code"] == "key_bundle_exists"
    assert r.headers["cache-control"] == "no-store"
    assert stored(db, user_no_bundle) == before
    assert user_no_bundle.get("/api/key-bundle").json() == first


def test_salt_accepts_16_to_32_bytes(user_no_bundle):
    assert user_no_bundle.post("/api/key-bundle", bundle_payload(kdf_salt=b64(rnd(32)))).status_code == 201


@pytest.mark.parametrize(
    "field,value",
    [
        ("kdf_salt", b64(rnd(15))),
        ("kdf_salt", b64(rnd(33))),
        ("kdf_salt", ""),
        ("encrypted_vault_key", b64(rnd(31))),
        ("encrypted_vault_key", b64(rnd(33))),
        ("vault_key_nonce", b64(rnd(11))),
        ("vault_key_nonce", b64(rnd(13))),
        ("vault_key_tag", b64(rnd(15))),
        ("vault_key_tag", b64(rnd(17))),
        ("kdf_salt", b64(rnd(16)) + "="),  # Padding
        ("kdf_salt", b64(rnd(16)) + "=="),
        ("kdf_salt", "AAAA+AAAAAAAAAAAAAAAAA"),  # Standard-Alphabet statt base64url
        ("kdf_salt", "AAAA/AAAAAAAAAAAAAAAAA"),
        ("kdf_salt", " " + b64(rnd(16))),
        ("kdf_salt", b64(rnd(16)) + "\n"),
        ("kdf_salt", "A"),  # unmögliche Länge
        ("kdf_salt", 123),
        ("kdf_salt", None),
        ("kdf_salt", ["a"]),
        ("kdf_salt", True),
    ],
)
def test_invalid_binary_fields_are_rejected(user_no_bundle, db, field, value):
    r = user_no_bundle.post("/api/key-bundle", bundle_payload(**{field: value}))
    assert r.status_code == 422, r.text
    assert r.headers["cache-control"] == "no-store"
    assert stored(db, user_no_bundle) == (None, None, None, None, None)


def test_non_canonical_base64url_is_rejected(user_no_bundle):
    good = b64(rnd(16))
    assert user_no_bundle.post("/api/key-bundle", bundle_payload(kdf_salt=noncanonical(good))).status_code == 422
    assert user_no_bundle.post("/api/key-bundle", bundle_payload(vault_key_tag=noncanonical(b64(rnd(16))))).status_code == 422


@pytest.mark.parametrize(
    "params",
    [
        {**KDF, "v": 2},
        {**KDF, "v": 0},
        {**KDF, "v": True},
        {**KDF, "v": "1"},
        {**KDF, "v": 1.0},
        {**KDF, "alg": "argon2i"},
        {**KDF, "alg": "ARGON2ID"},
        {**KDF, "alg": None},
        {**KDF, "m": 19455},
        {**KDF, "m": 262145},
        {**KDF, "m": "32768"},
        {**KDF, "m": 32768.0},
        {**KDF, "m": True},
        {**KDF, "m": None},
        {**KDF, "t": 1},
        {**KDF, "t": 7},
        {**KDF, "t": "3"},
        {**KDF, "t": False},
        {**KDF, "p": 0},
        {**KDF, "p": 5},
        {**KDF, "p": True},
        {**KDF, "p": "1"},
        {**KDF, "len": 16},
        {**KDF, "len": 64},
        {**KDF, "len": "32"},
        {**KDF, "extra": 1},
        {k: v for k, v in KDF.items() if k != "m"},
        {},
        [],
        "argon2id",
        None,
        123,
    ],
)
def test_kdf_params_are_validated_strictly(user_no_bundle, db, params):
    r = user_no_bundle.post("/api/key-bundle", bundle_payload(kdf_params=params))
    assert r.status_code == 422, r.text
    assert stored(db, user_no_bundle) == (None, None, None, None, None)


def test_kdf_limits_are_accepted(user_no_bundle):
    low = {"v": 1, "alg": "argon2id", "m": 19456, "t": 2, "p": 1, "len": 32}
    r = user_no_bundle.post("/api/key-bundle", bundle_payload(kdf_params=low))
    assert r.status_code == 201, r.text
    assert r.json()["kdf_params"] == low


def test_unknown_and_missing_fields(user_no_bundle, db):
    assert user_no_bundle.post("/api/key-bundle", {**bundle_payload(), "master_password": "x"}).status_code == 422
    for field in bundle_payload():
        body = bundle_payload()
        del body[field]
        assert user_no_bundle.post("/api/key-bundle", body).status_code == 422
    assert stored(db, user_no_bundle) == (None, None, None, None, None)


def test_failed_attempt_does_not_block_a_valid_one(user_no_bundle):
    assert user_no_bundle.post("/api/key-bundle", bundle_payload(kdf_salt="x")).status_code == 422
    assert user_no_bundle.post("/api/key-bundle", bundle_payload()).status_code == 201


def test_requires_login_and_csrf(client, user_no_bundle):
    anonymous = client.post("/api/key-bundle", json=bundle_payload())
    assert anonymous.status_code == 401
    no_csrf = user_no_bundle.client.post("/api/key-bundle", json=bundle_payload())
    assert no_csrf.status_code == 403
    assert user_no_bundle.client.get("/api/key-bundle").status_code == 404  # weiterhin nichts angelegt
