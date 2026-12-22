#!/usr/bin/env bash
# Eigenes Projekt je Lauf. Volume und Laborschlüssel bleiben für Nachprüfungen erhalten.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
state=$(mktemp -d /tmp/pivault-lab.XXXXXXXXXX)
export LAB_KEY="$state/mariadb.keys" COMPOSE_FILE="$PWD/infra/compose.lab.yaml"
export COMPOSE_PROJECT_NAME="pivault-lab-${state##*.}"
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME,,}
LAB_PASSWORD=$(openssl rand -hex 32)
export LAB_PASSWORD
{ printf '1;'; openssl rand -hex 32; } > "$LAB_KEY"
# Host-Zugriff über das private 0700-Verzeichnis, im Container lesbar für mysql.
chmod 444 "$LAB_KEY"
printf 'Testprojekt %s, privates Verzeichnis %s\n' "$COMPOSE_PROJECT_NAME" "$state"
trap 'docker compose stop >/dev/null' EXIT
docker compose up -d --wait --wait-timeout 120
sql() {
    docker compose exec -T database sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -NBu root "$@"' sh "$@"
}
sql pivault_test -e "CREATE TABLE probe (id INT PRIMARY KEY, label VARCHAR(32)); INSERT INTO probe VALUES (1,'HTL-Test');"
encrypted=$(sql -e "SELECT COUNT(*) FROM information_schema.INNODB_TABLESPACES_ENCRYPTION WHERE NAME LIKE 'pivault_test/%' AND CURRENT_KEY_VERSION > 0")
tables=$(sql -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='pivault_test' AND ENGINE='InnoDB'")
[[ "$encrypted" -eq "$tables" && "$tables" -gt 0 ]]
docker compose restart database
docker compose up -d --wait --wait-timeout 120
[[ $(sql pivault_test -e 'SELECT label FROM probe') == HTL-Test ]]
bash scripts/backup.sh "$state/dump"
dump=("$state"/dump/*.sql.gz)
(cd "$state/dump" && sha256sum -c *.sha256)
sql -e 'CREATE DATABASE restore_test'
gzip -dc "${dump[0]}" | sql restore_test
for db in pivault_test restore_test; do
    docker compose exec -T database sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump -uroot --skip-comments --no-create-db "$1"' sh "$db" > "$state/$db.sql"
done
cmp "$state/pivault_test.sql" "$state/restore_test.sql"
printf 'Bestanden: %s verschlüsselte Tablespaces, Neustart und identischer Restore.\n' "$encrypted"
