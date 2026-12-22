# PiVault – Betriebs- und Abnahmebericht vom 22.12.2026

## Ausgangspunkt auf dem Raspberry Pi 5

Arbeitsbaum anfangs sauber, feature/infrastructure und lokaler Remote-Tracking-Stand origin/feature/KAN-39-rest-api beide bei 3e38887. README, DOKUMENTATION, DOKUMENTATION_HARDENING und TESTBERICHT beschreiben auch frühere Projektstände. Im Checkout war keine AGENTS.md oder CLAUDE.md auffindbar.

Docker Compose 5.7.0 betreibt Apache, FastAPI und MariaDB 11.4.13 auf ARM64. Drei gesunde Container, HTTP-Healthcheck mit DB-Verbindung erfolgreich. Für die letzte Stunde ergab die Suche in Compose-Logs null Zeilen mit ERROR oder CRITICAL. Die DB hängt nur am internen Backend-Netz. Nur Apache veröffentlicht Ports, allerdings 8080 und 8443 an allen IPv4-/IPv6-Interfaces. Im ssl-Verzeichnis liegt nur der Git-Platzhalter. Laufender Backend-Prozess mit COOKIE_SECURE=false. Healthcheck über HTTP prüft kein TLS. SSH lauscht auf Port 22. Serve meldete keine Konfiguration, Port 443 war frei, CertDomains leer. Erreichbarkeit aus dem öffentlichen Internet ist damit weder belegt noch ausgeschlossen.

Compose setzt Restart unless-stopped, rotierende Logs, CPU-Limits, no-new-privileges und reduzierte Capabilities. Backend läuft als eigener Benutzer ohne Capabilities, Apache und Backend haben schreibgeschützte Root-Dateisysteme. Das Datenvolume pivault_pivault_db_data ist schreibbar, Init-Skripte sind lesend eingebunden. Der Host verwendet cgroup v2 ohne Memory-Controller, Docker meldet fehlende Memory-/Swap-Limits. Die angegebenen 256/1024/1536 MiB sind daher keine wirksamen Obergrenzen. Bootparameter und Kernelunterstützung in einem eigenen Wartungsfenster prüfen, Konfiguration vor Änderung kopieren und Konsolenzugriff für einen Neustart sicherstellen.

.env hat Modus 0664 (maxim:pivault-dev). Eigentümer soll eine private Sicherung anlegen und die Datei auf 0600 oder bei erforderlichem Teambetrieb dedizierte Gruppe und 0640 setzen. Bei möglicher Einsicht durch unberechtigte lokale Konten Kennwörter koordiniert rotieren. Die Docker-Gruppe besitzt weitreichende Hostrechte, der Zugriff auf den Socket ist root:docker 0660. Mitgliedschaften mit getent group docker prüfen. Effektive SSH- und Firewallregeln waren ohne interaktives sudo nicht verfügbar. Administrator prüft sudo sshd -T, sudo nft list ruleset und die Tailnet-Zugriffsregeln, bevor die Erreichbarkeit abgenommen wird.

## Vorgesehener HTTPS-Betrieb

Tailnet-Client → Tailscale Serve auf 443 → 127.0.0.1:8080 → Apache → backend:8000 → database:3306. Das Overlay ersetzt beide bisherigen Portfreigaben, entfernt den SSL-Mount und die Lesecapability für private Schlüssel. Apache behält seine CSP einschließlich der vorhandenen WASM-Freigabe. Der zusätzliche Include setzt Proxy-Protokoll, HSTS, no-store für die API, Revalidierung für index.html und lange Cachezeiten für existierende, versionierte JS/CSS-Dateien. Der externe Einstieg ist ausschließlich HTTPS. Ein HTTP-Aufruf auf Port 80 findet keinen Dienst, eine Weiterleitung ist in dieser Variante entbehrlich.

Serve übernimmt Ausstellung und Erneuerung. MagicDNS, aktivierte HTTPS-Zertifikate und erlaubte Tailnet-Clients sind Voraussetzungen. Der Zertifikatsname wird öffentlich protokolliert. Keine Schlüsseldatei im Projekt erforderlich. Ablaufdatum regelmäßig von einem zweiten Tailnet-Gerät prüfen. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## Datenverschlüsselung und Wiederherstellung

TLS schützt Anfragen und Cookies auf dem Transportweg. Im Browser schützt AES-256-GCM die Tresorinhalte und prüft deren Integrität. Argon2id verarbeitet das Loginpasswort serverseitig und dient im Client zur Schlüsselableitung aus dem Masterpasswort. KAN-41 schützt zusätzlich Datenbankseiten auf dem Speichermedium.

infra/encryption.cnf lädt das mit dem ARM64-Image gelieferte File-Key-Management-Plugin verpflichtend. InnoDB-Tabellen, Redo-Log, temporäre InnoDB-Tabellen, verschlüsselbare temporäre Dateien und Aria-Tabellen sind konfiguriert. Binlog-Verschlüsselung ist für aktivierte Binärlogs vorgesehen. Auf dem laufenden Produktivserver sind Binlogs aus und InnoDB-Tabellen-/Redo-Verschlüsselung aus. Nachgewiesen wurde im Labor die Schlüsselversion aller fünf Anwendungstablespaces einschließlich der Prüftabelle. Abdeckung jedes temporären Dateityps, Systemmetadaten, Serverlogs und Swap sind nicht nachgewiesen.

Der Labortest erzeugt pro Lauf einen eigenen zufälligen 256-Bit-Schlüssel außerhalb von Git. Das Elternverzeichnis hat 0700, die Schlüsseldatei hat 0444 und wird einzeln mit einem Read-only-Mount eingebunden. Auf dem Host schränkt das private Elternverzeichnis den Zugriff ein. Im Laborcontainer kann jeder Prozess mit Zugriff auf diesen Pfad den Schlüssel lesen. Host-root und Personen mit Docker-Zugriff können auf Schlüssel und laufende Datenbank zugreifen. Das Labor wird gestoppt, sein Volume bleibt bestehen. /tmp ist kein dauerhafter Schlüsselspeicher. Für den Produktivbetrieb Schlüssel auf einem separat verwahrten, verschlüsselten Medium oder nach manuellem Entsperren in einem privaten RAM-Verzeichnis bereitstellen. Vor Start den Mount prüfen. Eine offline verschlüsselte Kopie mit Schlüssel-ID und Volume-Zuordnung hinterlegen und Wiederanlauf auf separatem Host erproben. Verlust des einzigen Schlüssels gefährdet physische Restores. Schlüssel neben der DB auf derselben SD-Karte schützen bei gemeinsamem Diebstahl unzureichend. Ein Wechsel zu externem KMS erfordert separate Zugangsdaten, Verfügbarkeits- und Wiederanlauftests. Einen bestehenden Schlüssel niemals unter derselben ID neu erzeugen.

### Backup und Restore

Das bestehende scripts/backup.sh erzeugt einen konsistenten logischen Dump mit gzip, Abschlussprüfung und SHA-256. Der Restore über scripts/restore.sh schreibt in die konfigurierte DB und ist ausschließlich für eine ausdrücklich ausgewählte Wiederherstellung vorgesehen. Der Labortest importiert stattdessen in die frisch angelegte restore_test. Beide Bestandsskripte erwarten MARIADB_ROOT_PASSWORD im Container. Bei Umstellung auf reine _FILE-Secrets zuerst anpassen und erneut testen.

Ein logischer Dump enthält lesbare Kontometadaten, Passwort-Hashes und gegebenenfalls Sitzungsdaten. Für reale Sicherungen als Ziel einen bereits entsperrten **verschlüsselten Backup-Datenträger** verwenden. Mountpoint und Zuordnung zum verschlüsselten Gerät vor jedem Lauf prüfen, sonst könnte der Dump auf dem Root-Dateisystem landen. Medium nach dem Backup aushängen und getrennt verwahren. Prüfsummen erkennen Beschädigungen. Zugriff auf Dump und Prüfsummendatei auf Administratoren begrenzen.

```bash
lsblk -o NAME,TYPE,FSTYPE,MOUNTPOINTS
mountpoint -q /mnt/pivault-backup && bash scripts/backup.sh /mnt/pivault-backup
bash scripts/test-encrypted-restore.sh
```

Der letzte Befehl erzeugt ausschließlich synthetische Daten. Er prüft Tablespaces, Neustart, SHA-256 und vergleicht vollständige Schema-/Datendumps nach dem Import. Ein logischer Restore in eine frisch verschlüsselte DB verwendet deren Schlüssel. Für physische Kopien wird der ursprüngliche Schlüssel benötigt.

## KAN-41 – zusätzlicher Wiederherstellungstest

| Prüfung | Beobachtung |
|---|---|
| infra/compose.encrypted.yaml mit separatem externem Volume | MariaDB erfolgreich gestartet. Migration von Fixture 001 auf 002 erfolgreich. users, sessions, vaults und vault_entries jeweils CURRENT_KEY_VERSION=1 |
| Serveroptionen im Recovery-Labor | Redo, temporäre Dateien, temporäre InnoDB-Tabellen, Aria und encrypt_binlog aktiv. log_bin=0. Kein Binlog-Dateitest |
| Fehlender Schlüsselpfad | Erneute Container-Erstellung abgewiesen. Bind-Mount erzeugte keinen Ersatzpfad |
| Anderer zufälliger Schlüssel mit gleicher ID | Kalte Kopie des Laborvolumes war für die Testabfrage nicht verfügbar |
| Wiederhergestellte Schlüsselkopie | Mit der zuvor gesicherten Kopie am Original-Laborvolume wieder healthy, synthetischer Prüfwert 47 gelesen |
| Reichweite der Wiederherstellungsprobe | Lokale Kopie auf tmpfs. Organisatorische Übergabe, verschlüsseltes Offline-Escrow und Wiederanlauf auf Ersatzhardware stehen aus |

## Deployment nach gemeinsamer Freigabe

1. Geprüfte Image-IDs von frontend und backend mit docker inspect --format '{{.Image}}' festhalten und lokal unter eindeutigen Rollback-Tags sichern. Compose-Dateien, Apache-Konfiguration und .env mit privaten Rechten auf dem verschlüsselten Backup-Medium sichern. Aktuellen Serve-Status festhalten.
2. Gemeinsamen Frontend-/API-Stand im Labor prüfen. Wartungsfenster beginnen, Schreibzugriffe durch Stoppen von Frontend und Backend sperren. Aktuelles Backup erstellen und in einer separaten Instanz restaurieren. Vor Freigabe prüfen, ob alle erwarteten Tabellen, Constraints und Zeilenzahlen übereinstimmen.
3. Bei frischem Volume initialisiert schema.sql bereits das Zielschema. Auf diesem bestehenden Pi war PK_Vault_ID noch INT AUTO_INCREMENT. Beide Tresortabellen waren leer und users.master_kdf_salt überall NULL. Direkt vor 002 erneut prüfen. Bei belegten Tresoren oder alten Bundles stoppen und Datenübernahme abstimmen. Migration 001 nur bei nachweislich fehlendem Ausgangsschema einplanen.
4. Erst nach Freigabe 002 einspielen. Bei DDL-Fehlern Schreibsperre beibehalten. UUID-Spalten, Revision, Formatversion und Constraints mit database/schema.sql vergleichen.
5. Als Tailnet-Admin HTTPS aktivieren. Vor Aktivierung freien Port 443 und bestehende Serve-Routen prüfen. Im Projektverzeichnis ausführen:

```bash
# Erst im genehmigten Wartungsfenster, nach geprüftem Backup
docker compose exec -T database sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot "$MARIADB_DATABASE"' < database/migrations/002_uuid_ids_revision.sql
export TAILNET_FQDN=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
export COMPOSE_FILE=compose.yaml:infra/compose.tailnet.yaml
docker compose config -q
docker compose up -d --wait --build --no-deps backend
docker compose up -d --wait --build --no-deps frontend
docker compose ps
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status
```

Die beiden Umgebungsvariablen auch für spätere Compose-Aufrufe setzen. Nur bei bestandener DB-Migration und gesundem Backend fortsetzen. KAN-41 separat freigeben, dafür frisches Volume mit bereitgestelltem Produktionsschlüssel initialisieren, Backup importieren, Tablespaces und Daten vergleichen, altes Volume für Rückkehr aufbewahren.

6. Von einem zugelassenen zweiten Tailnet-Gerät prüfen:

```bash
read -r -p "Vollständiger MagicDNS-Name des Pi: " host
curl --fail --show-error -D - "https://$host/api/health"
openssl s_client -connect "$host:443" -servername "$host" -verify_hostname "$host" -verify_return_error </dev/null
```

Browser muss ohne Warnung laden. In der Konsole müssen window.isSecureContext und Boolean(window.crypto.subtle) true liefern. Mit synthetischem Konto Login, Reload, Logout und verweigerten Zugriff danach prüfen. In DevTools nur Attribute des Sitzungscookies protokollieren (Secure, HttpOnly, SameSite=Lax, Path=/). Öffentliche/LAN-Ports 8080/8443 müssen geschlossen sein. Erst dann Wartungsfenster beenden.

## Rollback

Vor Öffnung für Schreibzugriffe bei einem Fehler die neuen Anwendungscontainer stoppen. Neu angelegte Serve-Route mit tailscale serve --https=443 off entfernen. Vorherigen Compose-/Umgebungsstand und gesicherte Image-Tags verwenden. Bei Schemaänderung Vorab-Dump in ein **neues** Volume importieren, Vergleich prüfen, dann DB-Mount auf das restaurierte Volume richten. Beide Anwendungscontainer erst mit passender alter DB starten. Bei Rückkehr zu HTTP keine echten Anmeldungen zulassen. Nach neuen Benutzerschreibvorgängen zuerst den aktuellen Stand sichern und Datenabgleich abstimmen. Kein automatischer Downgrade und kein Löschen von Volumes.

## Nachweise und Entscheidung

| Prüfung auf dem Pi | Ergebnis |
|---|---|
| git status -sb, git branch -avv, Compose-Basis und Overlay mit config -q | Bestanden |
| docker ps, ss -lnt, docker info, tailscale serve status, HTTP-Health, DB-Verbindung | Bestanden für Verfügbarkeit. Wildcard-Bindings und fehlender Memory-Controller bestätigt |
| Container-Builds unter separaten Test-Tags, Apache httpd -t | Bestanden |
| Header über temporären Apache auf Loopback mit Zusatzkonfiguration | Bestanden für HSTS, DENY, no-cache auf / und /dashboard, immutable auf tatsächlichem Hash-Asset und no-store auf /api/health |
| bash scripts/test-encrypted-restore.sh | Bestanden auf Pi, fünf verschlüsselte Tablespaces, Neustart, SHA-256, identische Dumps, Dateien 0600 |
| pytest -q -p no:cacheprovider im getrennten ARM64-Testimage | 453 bestanden, zwei Warnungen (Starlette-Testclient und doppelte OpenAPI-ID der Testroute) |
| bash database/tests/test_migration_002.sh gegen das verschlüsselte Labor | 48 bestanden, 0 fehlgeschlagen |
| FastAPI-TestClient mit HTTPS-Origin und COOKIE_SECURE=true im Pi-Labor | Bestanden für Registrierung, Login, Cookie-Attribute, authentifiziertes /me, Logout und anschließendes HTTP 401 |
| Vertrauenswürdiges Live-HTTPS, TLS-Kette, Browser-Kontext, externer Tailnet-Client, echter Browser-Cookie | Nicht durchgeführt. Zertifikatsdomain und gemeinsames Deployment ausstehend |
| Effektive Firewall-/SSH-Regeln | Nicht durchgeführt. sudo verlangt Authentisierung |
| Produktive Migration, Restore oder Datenverschlüsselung | Nicht durchgeführt. Gemeinsame Freigabe erforderlich |

Neue Dateien sind infra/compose.tailnet.yaml, infra/tailnet.conf, infra/compose.lab.yaml, infra/encryption.cnf, scripts/test-encrypted-restore.sh und dieser Bericht. Bestehende Projektdateien wurden nicht bearbeitet. GO für Review und anschließend separat freizugebenden Infrastruktur-Commit. NO-GO für abschließenden Merge und Deployment bis HTTPS-/Browserabnahme, abgestimmtem Frontend und geprüftem Vorab-Backup. KAN-36 ist vorbereitet, KAN-41 auf ARM64 im Labor nachgewiesen. Beide produktiven Abnahmen bleiben offen.
