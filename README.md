# PiVault
PiVault ist ein selbst gehosteter Passwortmanager für den Raspberry Pi 5. Ziel des Projekts ist die sichere Verwaltung von Zugangsdaten über eine Weboberfläche, die im eigenen Netzwerk betrieben wird.
Das Projekt entsteht im Rahmen eines HTL-Projekts. Es ist ein Schulprojekt ohne externes Sicherheitsaudit.
## Projektziel

Zugangsdaten werden häufig in Browsern oder bei Cloud-Anbietern gespeichert, auf die man keinen Einfluss hat. PiVault ermöglicht es, Passwörter auf eigener Hardware zu speichern und die Daten selbst zu kontrollieren.

PiVault arbeitet nach dem Zero-Knowledge-Prinzip: Tresorinhalte werden bereits im Browser verschlüsselt, bevor sie an den Server gesendet werden. Der Server speichert ausschließlich verschlüsselte Tresorinhalte und kann sie nicht lesen. Das Masterpasswort verlässt den Browser nie.

**Aktueller Stand in einem Satz:** Die verschlüsselte Passwortverwaltung ist umgesetzt und automatisiert getestet (Masterpasswort, Key-Manager mit automatischer Sperre, verschlüsselte Tresore und Einträge über die REST-API), die Ende-zu-Ende-Prüfung ist auf dem Entwicklungsstack nachgewiesen; **die produktive Sicherheitsabnahme auf dem Raspberry Pi (KAN-47) steht noch aus.**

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
- Masterpasswort einrichten und entsperren; ein Key-Manager hält den Tresorschlüssel nur im Arbeitsspeicher und sperrt nach 5 Minuten Inaktivität automatisch sowie auf Knopfdruck
- Verschlüsselte Passwortverwaltung: Tresore, Einträge, Favoriten, Suche und Dashboard; gespeichert wird über die REST-API ausschließlich Chiffretext
- Passwortgenerator (im Eintragsformular, direkt im Browser erzeugt)
- REST-API für Schlüsselpaket, Tresore und Einträge (`/api/key-bundle`, `/api/vaults`, `/api/entries`), Vertrag in `DOKUMENTATION.md` (Abschnitt 9)
- Clientseitige Kryptografie in `frontend/src/crypto/` (AES-256-GCM über Web Crypto, Argon2id über `@noble/hashes` im Web Worker, Key-Wrapping, AAD-Format in Abschnitt 10 der Dokumentation)

Noch nicht umgesetzt:

- Masterpasswort ändern, Wiederherstellung bei vergessenem Masterpasswort, Zwei-Faktor-Authentifizierung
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

Die `.env` enthält Zugangsdaten und gehört nicht ins Repository. Laut den gemeinsamen Betriebsanforderungen erhält sie auf dem Server den Modus `0640` (Eigentümer plus Betriebsgruppe), bei nur einem Betriebsbenutzer `0600`. Die Passwörter werden nur beim ersten Anlegen der Datenbank übernommen.

### Produktivbetrieb über Tailscale (HTTPS) und Datenbankverschlüsselung

Für den Betrieb auf dem Raspberry Pi gibt es zwei Overlays in `infra/`:

- `infra/compose.tailnet.yaml`: Apache lauscht nur noch auf `127.0.0.1:8080`, HTTPS übernimmt `tailscale serve` (Zertifikat von Tailscale). Setzt `COOKIE_SECURE=true` und erlaubt nur `https://${TAILNET_FQDN}` als Origin.
- `infra/compose.encrypted.yaml`: MariaDB-Verschlüsselung at Rest (KAN-41) mit externem Volume `${PIVAULT_ENCRYPTED_VOLUME}` und Schlüsseldatei `${PIVAULT_DB_KEY}` (nur lesend eingebunden).

```bash
export COMPOSE_FILE=compose.yaml:infra/compose.encrypted.yaml:infra/compose.tailnet.yaml
docker compose config -q
sudo tailscale serve --bg --https=443 http://127.0.0.1:8080
```

Diese Variablen gelten auch für Backups und Wartungsbefehle; ein Aufruf nur mit `compose.yaml` würde die alte, unverschlüsselte Datenbank einbinden. Ablauf, Schlüsselablage, Migration und Rollback beschreibt `docs/Infrastruktur-Abnahme.md`. Liegt die Schlüsseldatei auf derselben Speicherkarte wie die Daten, schützt die Datenbankverschlüsselung nur eingeschränkt gegen Datenträgerdiebstahl.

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
- Clientseitige Verschlüsselung aller Tresorinhalte (Namen, Benutzernamen, Passwörter, URLs, Notizen, Favoriten, Tresornamen) mit AES-256-GCM; der zufällige Tresorschlüssel wird mit einem aus dem Masterpasswort abgeleiteten Schlüssel (Argon2id) verpackt
- Das Masterpasswort wird nie an den Server übertragen und nirgends gespeichert (kein `localStorage`, `sessionStorage`, IndexedDB oder Cookie)
- Ohne entsperrten Tresor zeigt die Oberfläche keine Tresorinhalte, und das Repository sendet keine Tresoranfrage an die API
- Beim Verlassen der Seite wird der Tresor sofort gesperrt; holt der Browser die Seite per „Zurück“ aus dem Back/Forward-Cache, wird zuerst die Anmeldung geprüft und das Masterpasswort erneut verlangt (`TESTBERICHT.md`, Abschnitt 8.3)
- Die REST-API für Tresore und Einträge nimmt nur Chiffretext an (strenge Validierung, Besitzprüfung, Revisionen gegen verlorene Änderungen, `Cache-Control: no-store`)
- HTTPS über Tailscale Serve (Overlay `infra/compose.tailnet.yaml`) oder mit eigenem Zertifikat in `ssl/` (dann `COOKIE_SECURE=true` setzen)
- Optional MariaDB-Verschlüsselung at Rest (KAN-41, Overlay `infra/compose.encrypted.yaml`)

Wichtige Grenzen: Die Web-Crypto-Schnittstelle gibt es nur in sicheren Kontexten, PiVault wird deshalb ausschließlich über HTTPS (oder lokal über `localhost`) genutzt. Ein vergessenes Masterpasswort bedeutet Datenverlust. Wer den Server kontrolliert, könnte veränderten JavaScript-Code ausliefern; ein kompromittiertes Endgerät sieht entschlüsselte Daten. Weitere Grenzen stehen in `DOKUMENTATION.md`, Abschnitt 3.4. Bis zur bestandenen Endabnahme (KAN-47 T1–T11 und Checkliste in `docs/KAN-47-Testplan.md`) ist PiVault auf Team und synthetische Testdaten beschränkt; erst danach folgt die allgemeine Benutzerfreigabe.

## Projektstatus

Bereits vorhanden:

- Docker-Infrastruktur mit drei Containern (Apache, FastAPI, MariaDB)
- Frontend mit Startseite, Registrierung, Anmeldung, Masterpasswort-Dialog, Dashboard, verschlüsselter Tresor- und Eintragsverwaltung und Passwortgenerator; Backend mit Authentifizierung und der REST-API für Schlüsselpaket, Tresore und Einträge
- MariaDB-Datenbank mit den vier Tabellen `users`, `vaults`, `vault_entries` und `sessions`, definiert in `database/schema.sql`
- Clientseitige Kryptografie mit Referenzvektoren; 384 Frontend- und 453 Backend-Tests (Stand 22.12.2026, siehe `TESTBERICHT.md`, Abschnitt 8)
- Overlays für HTTPS über Tailscale und MariaDB-Verschlüsselung, in der Laborprüfung auf dem Pi nachgewiesen

Offen:

- Kontrolliertes Abnahme-Deployment auf dem Pi mit Migration 002 und KAN-41 auf der produktiven Datenbank
- KAN-47: Verschlüsselungsnachweis über echtes HTTPS im kontrollierten Abnahme-Deployment (Testplan und Checkliste in `docs/KAN-47-Testplan.md`)
- Allgemeine Benutzerfreigabe, ausschließlich nach bestandener Endabnahme
- Masterpasswort ändern
