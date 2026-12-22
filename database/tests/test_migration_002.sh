#!/bin/bash
# ==============================================================================
# Test für Migration 002 (database/migrations/002_uuid_ids_revision.sql)
#
# Läuft AUSSCHLIESSLICH gegen einen Wegwerf-MariaDB-Container (Standard: pivault-test-db, siehe
# TESTBERICHT.md, Abschnitt "Ausführung wiederholen"). Es werden eigene Test-Datenbanken (Präfix
# "mig_") angelegt und am Ende wieder gelöscht; die Anwendungsdatenbank wird nie berührt.
#
# Geprüft wird:
#   1. frische Installation (schema.sql) == Migration von Schema 001 (Spalten, Reihenfolge, Typen, Indizes,
#      Constraints, Fremdschlüssel, CHECK-Klauseln)
#   2. Abbruch ohne jede Änderung, wenn vaults / vault_entries Daten enthalten oder ein Benutzer ein
#      Schlüsselbundle hat, auch mit "mariadb --force"
#   3. wiederholte Ausführung (bereits migriert, auch mit Daten) und Fortsetzung nach einem Teilabbruch
#   4. Verhalten des Zielschemas (Löschen kaskadiert, Constraints greifen)
#   5. Schema 001 wird aus database/tests/fixtures/schema_001.sql geladen (Stand vor KAN-39)
#
# Aufruf:  bash database/tests/test_migration_002.sh [container] [root-passwort]
# Voraussetzung: docker; Container läuft mit MARIADB_ROOT_PASSWORD (Standard "rootpass" wie im Testbericht)
# ==============================================================================
set -uo pipefail

CONTAINER="${1:-pivault-test-db}"
ROOTPW="${2:-rootpass}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DB_DIR="$(cd "$HERE/.." && pwd)"
BASELINE="$HERE/fixtures/schema_001.sql"
TARGET="$DB_DIR/schema.sql"
MIGRATION="$DB_DIR/migrations/002_uuid_ids_revision.sql"

TMPD="$(mktemp -d)"
PASS=0
FAIL=0
ok()   { PASS=$((PASS + 1)); echo "  ok   $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL $1"; }
check() { # check <Beschreibung> <Befehl...>
    local desc="$1"; shift
    if "$@" >/dev/null 2>&1; then ok "$desc"; else fail "$desc"; fi
}

# MariaDB-Client im Container; das Passwort geht über die Umgebung, nicht über die Kommandozeile
mdb() { docker exec -i -e MYSQL_PWD="$ROOTPW" "$CONTAINER" mariadb -uroot --batch --skip-column-names "$@"; }
mdb_force() { docker exec -i -e MYSQL_PWD="$ROOTPW" "$CONTAINER" mariadb -uroot --force --batch --skip-column-names "$@"; }

new_db() { # new_db <name> <schemadatei>
    mdb -e "DROP DATABASE IF EXISTS \`$1\`; CREATE DATABASE \`$1\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;" || return 1
    mdb "$1" < "$2"
}
drop_db() { mdb -e "DROP DATABASE IF EXISTS \`$1\`;" >/dev/null 2>&1; }

# Normalisierte Beschreibung des Schemas (ohne Datenbanknamen), Reihenfolge der Spalten bleibt erhalten
snapshot() {
    local db="$1"
    mdb -e "
      SELECT 'COL', TABLE_NAME, ORDINAL_POSITION, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, IFNULL(COLUMN_DEFAULT,'<NULL>'), EXTRA,
             IFNULL(CHARACTER_SET_NAME,''), IFNULL(COLLATION_NAME,'')
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='$db' ORDER BY TABLE_NAME, ORDINAL_POSITION;
      SELECT 'IDX', TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME, NON_UNIQUE, IFNULL(SUB_PART,''), INDEX_TYPE
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='$db' ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;
      SELECT 'CON', TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE
        FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$db' ORDER BY TABLE_NAME, CONSTRAINT_NAME;
      SELECT 'FK', TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, UPDATE_RULE, DELETE_RULE
        FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$db' ORDER BY TABLE_NAME, CONSTRAINT_NAME;
      SELECT 'FKCOL', TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
        FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA='$db' AND REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION;
      SELECT 'CHK', TABLE_NAME, CONSTRAINT_NAME, CHECK_CLAUSE
        FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='$db' ORDER BY TABLE_NAME, CONSTRAINT_NAME;
      SELECT 'TAB', TABLE_NAME, ENGINE, TABLE_COLLATION, IFNULL(AUTO_INCREMENT,'')
        FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db' ORDER BY TABLE_NAME;
    "
}

scalar() { mdb -e "$2" "$1" 2>/dev/null | head -1; }

cleanup() {
    for d in mig_fresh mig_ok mig_vaults mig_entries mig_bundle mig_partial mig_force mig_data_after; do drop_db "$d"; done
}
trap 'cleanup; rm -rf "$TMPD"' EXIT

echo "== Vorbereitung =="
check "Container '$CONTAINER' erreichbar" mdb -e "SELECT 1"
[ -r "$BASELINE" ] && ok "Basisschema 001 vorhanden" || { fail "Basisschema fehlt: $BASELINE"; exit 1; }
cleanup

# ------------------------------------------------------------------------------------------
echo "== 1. Frische Installation == Migration von Schema 001 =="
new_db mig_fresh "$TARGET" && ok "frisches Schema (schema.sql) geladen" || fail "schema.sql nicht ladbar"
new_db mig_ok "$BASELINE" && ok "Schema 001 geladen" || fail "Schema 001 nicht ladbar"
check "Basisschema hat noch INT-IDs" test "$(scalar mig_ok "SELECT DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mig_ok' AND TABLE_NAME='vaults' AND COLUMN_NAME='PK_Vault_ID'")" = "int"
OUT=$(mdb mig_ok < "$MIGRATION" 2>&1); RC=$?
[ $RC -eq 0 ] && ok "Migration läuft durch" || fail "Migration schlägt fehl: $OUT"
echo "$OUT" | grep -q "erfolgreich" && ok "Meldung: erfolgreich" || fail "keine Erfolgsmeldung (Ausgabe: $OUT)"
snapshot mig_fresh > $TMPD/mig_fresh.snap 2>&1
snapshot mig_ok    > $TMPD/mig_ok.snap 2>&1
if diff -u $TMPD/mig_fresh.snap $TMPD/mig_ok.snap > $TMPD/mig_diff.txt; then
    ok "migriertes Schema == frisches Schema (Spalten, Reihenfolge, Indizes, Constraints, Fremdschlüssel, CHECKs)"
else
    fail "Schemaunterschied zwischen frisch und migriert:"; cat $TMPD/mig_diff.txt
fi
rm -f $TMPD/mig_fresh.snap $TMPD/mig_ok.snap $TMPD/mig_diff.txt

# ------------------------------------------------------------------------------------------
echo "== 2. Abbruch ohne Änderung bei vorhandenen Daten =="
USER_SQL="INSERT INTO users (username, first_name, last_name, email, password_hash) VALUES ('u','U','U','u@example.org','x');"
VAULT_SQL="INSERT INTO vaults (FK_user_id, encrypted_name, name_nonce, name_tag) VALUES (1, 'n', REPEAT('a',12), REPEAT('b',16));"
ENTRY_SQL="INSERT INTO vault_entries (FK_vault_id, encrypted_data, nonce, auth_tag) VALUES (1, 'd', REPEAT('a',12), REPEAT('b',16));"
BUNDLE_SQL="UPDATE users SET master_kdf_salt=REPEAT('s',16), master_kdf_params='{\"v\":1}', encrypted_vault_key=REPEAT('k',32), vault_key_nonce=REPEAT('n',12), vault_key_tag=REPEAT('t',16) WHERE PK_User_ID=1;"

abort_case() { # abort_case <db> <beschreibung> <sql-vorbereitung> <erwartete Meldung>
    local db="$1" desc="$2" prep="$3" msg="$4"
    new_db "$db" "$BASELINE" || { fail "$desc: Schema nicht ladbar"; return; }
    mdb "$db" -e "$prep" || { fail "$desc: Testdaten nicht anlegbar"; return; }
    snapshot "$db" > "$TMPD/$db.before" 2>&1
    local rows_before; rows_before=$(mdb "$db" -e "SELECT (SELECT COUNT(*) FROM users),(SELECT COUNT(*) FROM vaults),(SELECT COUNT(*) FROM vault_entries)")
    OUT=$(mdb "$db" < "$MIGRATION" 2>&1); RC=$?
    [ $RC -ne 0 ] && ok "$desc: Migration bricht ab (Exit $RC)" || fail "$desc: Migration lief trotz Daten durch"
    echo "$OUT" | grep -q "$msg" && ok "$desc: verständliche Meldung" || fail "$desc: Meldung fehlt (Ausgabe: $OUT)"
    snapshot "$db" > "$TMPD/$db.after" 2>&1
    diff -q "$TMPD/$db.before" "$TMPD/$db.after" >/dev/null && ok "$desc: Schema unverändert" || fail "$desc: Schema wurde verändert!"
    [ "$rows_before" = "$(mdb "$db" -e "SELECT (SELECT COUNT(*) FROM users),(SELECT COUNT(*) FROM vaults),(SELECT COUNT(*) FROM vault_entries)")" ] \
        && ok "$desc: Zeilenzahlen unverändert" || fail "$desc: Daten verändert!"
    # auch mit --force darf nichts passieren (alles steckt in einem Block)
    mdb_force "$db" < "$MIGRATION" >/dev/null 2>&1
    snapshot "$db" > "$TMPD/$db.after" 2>&1
    diff -q "$TMPD/$db.before" "$TMPD/$db.after" >/dev/null && ok "$desc: auch mit --force unverändert" || fail "$desc: mit --force verändert!"
    rm -f "$TMPD/$db.before" "$TMPD/$db.after"
}
abort_case mig_vaults  "Tresor vorhanden"            "$USER_SQL $VAULT_SQL"                 "enthalten Daten"
abort_case mig_entries "Eintrag vorhanden"           "$USER_SQL $VAULT_SQL $ENTRY_SQL"      "enthalten Daten"
abort_case mig_bundle  "Schlüsselbundle vorhanden"   "$USER_SQL $BUNDLE_SQL"                "Schluesselbundle"

# ------------------------------------------------------------------------------------------
echo "== 3. Wiederholung und Teilabbruch =="
OUT=$(mdb mig_ok < "$MIGRATION" 2>&1); RC=$?
[ $RC -eq 0 ] && echo "$OUT" | grep -q "bereits vollst" && ok "zweite Ausführung: erkennt 'bereits migriert'" || fail "zweite Ausführung fehlerhaft: $OUT"

# Neuer Stand mit Daten: erneutes Ausführen darf weder abbrechen noch etwas ändern
new_db mig_data_after "$TARGET"
mdb mig_data_after -e "$USER_SQL INSERT INTO vaults (PK_Vault_ID, FK_user_id, encrypted_name, name_nonce, name_tag) VALUES (UNHEX(REPLACE(UUID(),'-','')), 1, 'n', REPEAT('a',12), REPEAT('b',16));" \
    && ok "Zielschema mit Daten angelegt" || fail "Daten im Zielschema nicht anlegbar"
OUT=$(mdb mig_data_after < "$MIGRATION" 2>&1); RC=$?
[ $RC -eq 0 ] && echo "$OUT" | grep -q "bereits vollst" && ok "bereits migrierte Datenbank MIT Daten: kein Abbruch, keine Änderung" || fail "Wiederholung mit Daten fehlerhaft: $OUT"
check "Daten blieben erhalten" test "$(scalar mig_data_after 'SELECT COUNT(*) FROM vaults')" = "1"

# Teilabbruch simulieren: nur die ersten Schritte ausführen (Fremdschlüssel gelöst, vaults umgestellt)
new_db mig_partial "$BASELINE"
mdb mig_partial -e "ALTER TABLE vault_entries DROP FOREIGN KEY fk_vault_entries_FK_vault_id_vaults; ALTER TABLE vaults MODIFY PK_Vault_ID BINARY(16) NOT NULL;" \
    && ok "Teilzustand hergestellt (FK gelöst, vaults.PK binär)" || fail "Teilzustand nicht herstellbar"
OUT=$(mdb mig_partial < "$MIGRATION" 2>&1); RC=$?
[ $RC -eq 0 ] && ok "Migration setzt nach Teilabbruch fort" || fail "Fortsetzung schlägt fehl: $OUT"
snapshot mig_partial > $TMPD/mig_partial.snap 2>&1
snapshot mig_fresh   > $TMPD/mig_fresh.snap 2>&1
diff -q $TMPD/mig_fresh.snap $TMPD/mig_partial.snap >/dev/null && ok "nach Fortsetzung == frisches Schema" || fail "nach Fortsetzung weicht das Schema ab"
rm -f $TMPD/mig_partial.snap $TMPD/mig_fresh.snap

# Teilabbruch nach JEDER einzelnen DDL-Anweisung der Migration: erneutes Ausführen muss immer zum frischen Schema führen
python3 -I - "$MIGRATION" "$TMPD" <<'PY'
import re, sys
src = open(sys.argv[1], encoding="utf-8").read()
body = src[src.index("BEGIN NOT ATOMIC"):src.index("END //")]
body = "\n".join(l for l in body.splitlines() if not l.strip().startswith("--"))
stmts = re.findall(r"ALTER TABLE.*?;", body, flags=re.S)
for i, st in enumerate(stmts, 1):
    open(f"{sys.argv[2]}/stmt_{i:02d}.sql", "w", encoding="utf-8").write(st + "\n")
print(len(stmts))
PY
NSTMT=$(ls "$TMPD"/stmt_*.sql | wc -l)
[ "$NSTMT" -ge 8 ] && ok "$NSTMT DDL-Anweisungen aus der Migration gelesen" || fail "zu wenige DDL-Anweisungen erkannt ($NSTMT)"
snapshot mig_fresh > "$TMPD/fresh.snap" 2>&1
for k in $(seq 1 $((NSTMT - 1))); do
    new_db mig_partial "$BASELINE" || { fail "Teilzustand $k: Basisschema"; continue; }
    for i in $(seq 1 "$k"); do mdb mig_partial < "$TMPD/stmt_$(printf '%02d' "$i").sql" || { fail "Teilzustand $k: Anweisung $i nicht ausführbar"; break; }; done
    OUT=$(mdb mig_partial < "$MIGRATION" 2>&1); RC=$?
    snapshot mig_partial > "$TMPD/partial.snap" 2>&1
    if [ $RC -eq 0 ] && diff -q "$TMPD/fresh.snap" "$TMPD/partial.snap" >/dev/null; then
        ok "Abbruch nach DDL-Anweisung $k von $NSTMT: erneute Ausführung ergibt das frische Schema"
    else
        fail "Abbruch nach DDL-Anweisung $k von $NSTMT: Wiederanlauf fehlerhaft (Exit $RC): $OUT"
    fi
done

# ------------------------------------------------------------------------------------------
echo "== 4. Verhalten des Zielschemas =="
D=mig_ok
mdb $D -e "$USER_SQL" || fail "Benutzer anlegen"
mdb $D -e "INSERT INTO vaults (PK_Vault_ID, FK_user_id, encrypted_name, name_nonce, name_tag) VALUES (UNHEX('11111111111141118111111111111111'), 1, 'n', REPEAT('a',12), REPEAT('b',16));" \
    && ok "Tresor mit UUID und Standardwerten anlegbar" || fail "Tresor nicht anlegbar"
check "Standardwerte: format_version = 1, revision = 1" test "$(scalar $D "SELECT CONCAT(format_version,',',revision) FROM vaults")" = "1,1"
mdb $D -e "INSERT INTO vault_entries (PK_VaultEntry_ID, FK_vault_id, encrypted_data, nonce, auth_tag) VALUES (UNHEX('22222222222242228222222222222222'), UNHEX('11111111111141118111111111111111'), 'd', REPEAT('a',12), REPEAT('b',16));" \
    && ok "Eintrag anlegbar" || fail "Eintrag nicht anlegbar"
if mdb $D -e "INSERT INTO vault_entries (PK_VaultEntry_ID, FK_vault_id, encrypted_data, nonce, auth_tag) VALUES (UNHEX('33333333333343338333333333333333'), UNHEX('99999999999949998999999999999999'), 'd', REPEAT('a',12), REPEAT('b',16));" >/dev/null 2>&1; then
    fail "Eintrag ohne vorhandenen Tresor wurde akzeptiert"; else ok "Fremdschlüssel greift (Eintrag ohne Tresor abgelehnt)"; fi
if mdb $D -e "UPDATE vault_entries SET is_favorite = 1" >/dev/null 2>&1; then fail "is_favorite = 1 wurde akzeptiert"; else ok "is_favorite muss NULL bleiben (CHECK)"; fi
if mdb $D -e "UPDATE vaults SET revision = 0" >/dev/null 2>&1; then fail "revision = 0 wurde akzeptiert"; else ok "revision >= 1 (CHECK)"; fi
if mdb $D -e "UPDATE vaults SET format_version = 0" >/dev/null 2>&1; then fail "format_version = 0 wurde akzeptiert"; else ok "format_version >= 1 (CHECK)"; fi
mdb $D -e "DELETE FROM vaults WHERE PK_Vault_ID = UNHEX('11111111111141118111111111111111')" && ok "Tresor löschbar"
check "Löschen des Tresors kaskadiert auf seine Einträge" test "$(scalar $D 'SELECT COUNT(*) FROM vault_entries')" = "0"
mdb $D -e "INSERT INTO vaults (PK_Vault_ID, FK_user_id, encrypted_name, name_nonce, name_tag) VALUES (UNHEX('44444444444444448444444444444444'), 1, 'n', REPEAT('a',12), REPEAT('b',16));"
mdb $D -e "DELETE FROM users WHERE PK_User_ID = 1" && check "Löschen des Benutzers kaskadiert auf Tresore" test "$(scalar $D 'SELECT COUNT(*) FROM vaults')" = "0"

echo
echo "Ergebnis: $PASS bestanden, $FAIL fehlgeschlagen"
[ "$FAIL" -eq 0 ]
