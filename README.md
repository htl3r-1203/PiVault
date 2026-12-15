# PiVault
PiVault ist ein selbst gehosteter Passwortmanager für den Raspberry Pi 5. Ziel des Projekts ist die sichere Verwaltung von Zugangsdaten über eine Weboberfläche, die im eigenen Netzwerk betrieben wird.
Das Projekt entsteht im Rahmen eines HTL-Projekts und befindet sich in der Entwicklung.
## Projektziel

Zugangsdaten werden häufig in Browsern oder bei Cloud-Anbietern gespeichert, auf die man keinen Einfluss hat. PiVault ermöglicht es, Passwörter auf eigener Hardware zu speichern und die Daten selbst zu kontrollieren.

PiVault soll nach dem Zero-Knowledge-Prinzip arbeiten: Passwörter werden bereits im Browser verschlüsselt, bevor sie an den Server gesendet werden. Der Server speichert ausschließlich verschlüsselte Daten und kann sie nicht lesen.

**Aktueller Stand in einem Satz:** Registrierung, Anmeldung, die REST-API für Tresore und Einträge sowie die clientseitigen Krypto-Bausteine sind implementiert, **die REST-API ist aber noch nicht mit einer produktiven clientseitigen Passwortverwaltung verbunden**. Die Tresor-Oberfläche arbeitet weiterhin mit Demo-Daten im Arbeitsspeicher; es werden keine Einträge gespeichert und nichts verschlüsselt.

## Technologien

| Bereich | Technologie |
|---|---|
| Frontend | Vue 3, TypeScript |
| Webserver | Apache HTTP Server |
| Backend | Python, FastAPI, SQLAlchemy |
| Datenbank | MariaDB |
| Containerisierung | Docker Compose |
| Zielhardware | Raspberry Pi 5 |

Apache liefert das Frontend aus und leitet Anfragen unter `/api` an das Backend weiter. Backend und Datenbank sind nur im internen Docker-Netzwerk erreichbar.

## Funktionen

Umgesetzt:

- Benutzerregistrierung und Anmeldung (Sessions, CSRF-Schutz, Rate-Limits)
- Passwortgenerator (im Eintragsformular, direkt im Browser erzeugt)
- REST-API für Schlüsselpaket, Tresore und Einträge (`/api/key-bundle`, `/api/vaults`, `/api/entries`); sie speichert und liefert nur Chiffretext. Der Vertrag steht in `DOKUMENTATION.md` (Abschnitt 9)
- Clientseitige Krypto-Bausteine in `frontend/src/crypto/` (AES-256-GCM, Argon2id, Key-Wrapping, AAD-Format in Abschnitt 10 der Dokumentation), durch Tests abgesichert, aber noch nicht an die Oberfläche angebunden

Nur als Demo (Beispieldaten im Arbeitsspeicher, nichts wird gespeichert oder verschlüsselt):

- Passwortverwaltung, Tresore, Favoriten und Suche in der Weboberfläche

Noch nicht umgesetzt:

- Masterpasswort-Oberfläche und Schlüsselverwaltung im Browser
- Anbindung der Oberfläche an die REST-API (produktives `VaultRepository`)
- Benutzerverwaltung

## Installation und Start

Voraussetzung ist eine Installation von Docker mit Docker Compose.

1. Konfigurationsvorlage kopieren und Passwörter anpassen:

   ```bash
   cp .env.example .env
   ```

2. Container bauen und starten:

   ```bash
   docker compose up -d --build
   ```

Die Datenbanktabellen werden beim ersten Start der Datenbank automatisch aus `database/schema.sql` angelegt (nur bei leerem Datenbank-Volume). Im selben Schritt beschränkt `database/privileges.sh` den Anwendungsbenutzer auf `SELECT`, `INSERT`, `UPDATE` und `DELETE`.

### Bestehende Datenbank aktualisieren

`schema.sql` wird nur bei einem leeren Volume ausgeführt. Eine bereits vorhandene Datenbank wird mit den Skripten in `database/migrations/` in der Reihenfolge ihrer Nummern aktualisiert. Die Skripte löschen keine Tabellen und sind wiederholbar. Migration `002` (UUID-IDs, Formatversion, Revision für Tresore und Einträge) bricht ohne jede Änderung ab, falls `vaults`/`vault_entries` Daten oder ein Benutzer ein Schlüsselpaket enthält. Vorgehen:

1. Backup anlegen:

   ```bash
   docker compose exec -T database sh -c 'mariadb-dump -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' > backup_vor_migration.sql
   ```

2. Backend stoppen (`docker compose stop backend`) und die Änderungsskripte als `root` der Reihe nach ausführen, die der Datenbank noch fehlen (hier `001`; danach ebenso `002_uuid_ids_revision.sql`, Einzelheiten und Prüfschritte in `DOKUMENTATION.md`, Abschnitt 11):

   ```bash
   docker compose exec -T database sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' < database/migrations/001_auth_keys_sessions.sql
   ```

3. Die eingeschränkten Rechte des Anwendungsbenutzers einmalig setzen (nach einem `docker compose up -d`, das die Datei einhängt):

   ```bash
   docker compose exec database sh /docker-entrypoint-initdb.d/02-privileges.sh
   ```

4. Container mit dem aktuellen Backend neu bauen: `docker compose up -d --build`

Die Migration muss immer **vor** dem Start des neuen Backends laufen.

Die Weboberfläche ist anschließend unter `http://localhost:<WEB_PORT>` erreichbar (Standard `8080`), der Health-Endpunkt der API unter `/api/health`. Die FastAPI-Dokumentation unter `/api/docs` gibt es nur mit `DOCS_ENABLED=true`.

### Konfiguration

Die Konfiguration erfolgt über die Datei `.env`:

| Variable | Bedeutung | Standard |
|---|---|---|
| `WEB_PORT` | HTTP-Port, unter dem Apache erreichbar ist | `8080` |
| `WEB_SSL_PORT` | HTTPS-Port am Host (nur aktiv mit Zertifikat in `ssl/`); bei Portkonflikten ändern | `8443` |
| `MAX_VAULTS_PER_USER` / `MAX_ENTRIES_PER_USER` | Höchstzahl Tresore / Einträge je Benutzer | `100` / `10000` |
| `MARIADB_DATABASE` | Name der Datenbank | `pivault` |
| `MARIADB_USER` | Datenbankbenutzer | `pivault` |
| `MARIADB_PASSWORD` | Passwort des Datenbankbenutzers | muss gesetzt werden |
| `MARIADB_ROOT_PASSWORD` | Root-Passwort von MariaDB | muss gesetzt werden |

Die `.env` enthält Zugangsdaten und gehört nicht ins Repository. Die Passwörter werden nur beim ersten Anlegen der Datenbank übernommen.

### Nützliche Befehle

```bash
docker compose ps                # Status der Container
docker compose logs -f backend   # Logs anzeigen (frontend, backend oder database)
docker compose stop              # Container stoppen, Daten bleiben erhalten
```

Mit `docker compose down -v` wird das Datenbank-Volume gelöscht und damit alle gespeicherten Daten.

## Sicherheit

Umgesetzt:

- Login-Passwörter werden als Argon2id-Hash gespeichert; Sessions mit zufälligem Token (in der Datenbank nur als Hash), HttpOnly-Cookie, CSRF-Schutz, Rate-Limits
- Die REST-API für Tresore und Einträge nimmt nur Chiffretext an (strenge Validierung, Besitzprüfung, `Cache-Control: no-store`)
- HTTPS mit TLS 1.2/1.3, sobald ein Zertifikat in `ssl/` liegt (dann `COOKIE_SECURE=true` setzen)

Geplant bzw. noch nicht mit der Oberfläche verbunden:

- Clientseitige Verschlüsselung der Tresorinhalte im Browser (die Bausteine existieren, die Anbindung fehlt)
- Das Master-Passwort wird nie an den Server übertragen (Masterpasswort-Oberfläche fehlt noch)

PiVault darf deshalb **noch nicht** mit echten Zugangsdaten verwendet werden: Die Tresor-Oberfläche speichert nichts, und ohne Zertifikat läuft die Anwendung nur über HTTP.

## Projektstatus

Bereits vorhanden:

- Docker-Infrastruktur mit drei Containern (Apache, FastAPI, MariaDB)
- Frontend mit Startseite, Registrierung, Anmeldung, Demo-Tresor-Oberfläche und Passwortgenerator; Backend mit Authentifizierung und der REST-API für Schlüsselpaket, Tresore und Einträge
- MariaDB-Datenbank mit den vier Tabellen `users`, `vaults`, `vault_entries` und `sessions`, definiert in `database/schema.sql`
- Clientseitige Krypto-Bausteine mit Referenzvektoren und Tests

Folgt später:

- Masterpasswort-Oberfläche und Schlüsselverwaltung im Browser
- Anbindung der Oberfläche an die REST-API (produktive, verschlüsselte Passwortverwaltung statt Demo-Daten)
- Aktivierung von HTTPS im produktiven Betrieb
