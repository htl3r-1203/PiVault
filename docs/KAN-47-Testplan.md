# KAN-47: Testplan Verschlüsselungsnachweis

Stand: 22.12.2026 (übernommen aus dem Integrationsdokument, an den integrierten Stand angepasst). Ergebnisse kommen in `TESTBERICHT.md`, Abschnitt 9. Der Plan ist noch **nicht** durchgeführt.

Der Nachweis gilt als erbracht, wenn alle elf Tests T1–T11 auf dem produktiven Pi über Tailnet-HTTPS bestehen und keine Markierung aus den Testdaten außerhalb des Browsers im Klartext auftaucht. Er läuft im kontrollierten Abnahme-Deployment vor der allgemeinen Benutzerfreigabe, mit zwei frischen synthetischen Benutzern, und berührt keine echten Daten.

### Voraussetzungen

- Kontrolliertes Abnahme-Deployment eingerichtet: Migration 002 gelaufen, KAN-41 produktiv umgesetzt, Stack mit `COMPOSE_FILE=compose.yaml:infra/compose.encrypted.yaml:infra/compose.tailnet.yaml` (in jeder Shell gesetzt, in der unten `docker compose` läuft), `tailscale serve` aktiv. Zugang nur für das Projektteam.
- Aktuelles Backup vorhanden (`scripts/backup.sh`).
- Zwei Browser im Tailnet: Chromium (mit DevTools) und Firefox oder Safari.
- Testprotokoll außerhalb des Repositorys. Es enthält nur synthetische Werte, keine Zugangsdaten aus der `.env`.

**Prüfdateien** (Dumps, Logs, Exporte) liegen nie im Repository und sind nur für den Prüfer lesbar. Auf dem Pi kommen sie in ein Verzeichnis im Arbeitsspeicher, damit nichts auf die Speicherkarte geschrieben wird:

```bash
umask 077                                  # neue Dateien nur für den Eigentümer
K47DIR=$(mktemp -d /dev/shm/k47.XXXXXX)    # tmpfs, Rechte 700, außerhalb des Repositorys
```

Auf dem Testrechner genügt die Suche in den DevTools; HAR-Dateien werden möglichst nicht exportiert. Sie enthalten Sitzungs-Cookies und den CSRF-Token. Ist ein Export nötig, kommt er in ein Verzeichnis mit Rechten 700 außerhalb des Repositorys und wird nach dem Test gelöscht.

### Synthetische Testdaten

Jeder Durchlauf bekommt eine eigene Kennung, damit jeder Treffer eindeutig aus diesem Test stammt. Alle Inhalte enthalten `K47-<RUN>`, die Benutzernamen bewusst nicht. Benutzernamen sind im Klartext gespeichert und dienen als Positivkontrolle für die Suche.

```bash
RUN=$(openssl rand -hex 4)   # z. B. 3f9a1c2b, im Protokoll notieren
M="K47-$RUN"                 # Suchmuster für alle Prüfungen
```

| Feld | Benutzer A | Benutzer B |
|---|---|---|
| Benutzername (Klartext, Kontrolle) | `kan47a_<RUN>` | `kan47b_<RUN>` |
| Login-Passwort | `L47-<RUN>-Login-Alpha` | `L47-<RUN>-Login-Bravo` |
| Masterpasswort | `K47-<RUN>-Master-Alpha-Kiwi` | `K47-<RUN>-Master-Bravo-Lime` |
| Tresorname / Beschreibung | `K47-<RUN>-Tresor-A` / `K47-<RUN>-Beschreibung-A` | `K47-<RUN>-Tresor-B` |
| Eintrag (Name, Benutzer, Passwort) | `K47-<RUN>-Eintrag-A1`, `K47-<RUN>-user-a`, `K47-<RUN>-Geheim-A1` | `K47-<RUN>-Eintrag-B1`, …, `K47-<RUN>-Geheim-B1` |
| URL, Notiz | `https://k47-<RUN>.example.test`, `K47-<RUN>-Notiz-A` | analog |

Benutzer A legt zwei Tresore mit je zwei Einträgen an, Benutzer B einen Tresor mit einem Eintrag. Vorname, Nachname und E-Mail bei der Registrierung sind ebenfalls synthetisch, z. B. `kan47a_<RUN>@pivault-test.at` (die Registrierung lehnt die Domain `example.test` ab).

### T1 Sicherer Kontext und HTTPS

1. `https://<tailnet-fqdn>` öffnen. Das Zertifikat muss ohne Warnung gültig sein (ausgestellt für den Tailnet-Namen).
2. In der Browser-Konsole ausführen:

```js
[location.protocol, window.isSecureContext, typeof crypto.subtle, typeof Worker]
// erwartet: ['https:', true, 'object', 'function']
```

3. Vom Testrechner: `curl -sI https://<tailnet-fqdn>/` zeigt `Strict-Transport-Security` und die CSP aus `frontend/apache.conf`.
4. Aus dem LAN, nicht über das Tailnet: `http://<pi-ip>:8080` und `https://<pi-ip>:8443` dürfen nicht antworten.

**Erwartet:** alle Werte wie angegeben; der Pi ist nur über das Tailnet erreichbar.

### T2 Cookies und Anmeldung

1. Als Benutzer A anmelden; in den DevTools unter Application → Cookies das Sitzungs-Cookie prüfen.
2. In der Konsole `document.cookie` ausführen.

**Erwartet:** Das Cookie `pivault_session` hat `Secure`, `HttpOnly` und `SameSite=Lax`. `document.cookie` ist leer: Der CSRF-Token liegt nur im Arbeitsspeicher und geht als Header `X-CSRF-Token` mit.

### T3 Clientseitige Verschlüsselung: keine Klartexte in API-Requests

1. DevTools → Network, „Preserve log“ aktivieren, Fetch/XHR filtern.
2. Masterpasswort einrichten, Tresore und Einträge laut Tabelle anlegen, einen Eintrag bearbeiten, einen in den anderen Tresor verschieben, einen Favoriten setzen.
3. In der Network-Suche (Strg+F im Network-Panel, durchsucht Request- und Response-Bodies) nach `K47-<RUN>` suchen.
4. Stichprobe: Der Body eines `POST /api/vaults/{id}/entries` enthält nur `id`, `format_version`, `encrypted_data`, `nonce`, `auth_tag` (Base64) bzw. bei Updates zusätzlich `revision`.
5. Nach `L47-<RUN>` suchen.

**Erwartet:** `K47-<RUN>` erscheint in keinem Request und keiner Response, auch das Masterpasswort nicht. `L47-<RUN>` erscheint nur im Body von `POST /api/auth/register` bzw. `/api/auth/login` (beabsichtigt, über HTTPS).

### T4 Keine Klartexte in der Datenbank

Auf dem Pi im Projektordner. Das Root-Passwort wird nur im Container gelesen und nicht ausgegeben (bei `MARIADB_ROOT_PASSWORD_FILE` den Wert per `cat` aus der Datei lesen).

```bash
docker compose exec -T database sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump -u root --hex-blob "$MARIADB_DATABASE"' > "$K47DIR/hex.sql"
docker compose exec -T database sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump -u root "$MARIADB_DATABASE"' > "$K47DIR/raw.sql"
HEX=$(printf %s "$M" | od -An -tx1 | tr -d ' \n')
grep -c "kan47a_$RUN" "$K47DIR/raw.sql"   # Positivkontrolle: >= 1
grep -ac "$M"  "$K47DIR/raw.sql"          # erwartet 0
grep -ic "$HEX" "$K47DIR/hex.sql"         # erwartet 0
grep -ac "L47-$RUN" "$K47DIR/raw.sql"     # erwartet 0 (nur Argon2id-Hash gespeichert)
```

Zusätzlich per SQL: In `users` haben `master_kdf_salt` 16 Byte und `encrypted_vault_key` 32 Byte, und `master_kdf_params` enthält nur Algorithmus und Parameter.

**Erwartet:** Positivkontrolle ≥ 1, alle anderen Zähler 0.

### T5 Keine Klartexte in Logs

```bash
docker compose logs --no-color frontend backend database > "$K47DIR/logs.txt"
grep -c "kan47a_$RUN" "$K47DIR/logs.txt"  # informativ
grep -c "$M" "$K47DIR/logs.txt"          # erwartet 0
grep -c "L47-$RUN" "$K47DIR/logs.txt"    # erwartet 0
```

Falls Apache oder das Backend zusätzlich in Dateien loggen, diese ebenso durchsuchen.

**Erwartet:** 0 Treffer für Inhalte, Master- und Login-Passwort.

### T6 Kein persistenter Browser-Speicher

Entscheidend ist, dass keine sensiblen Daten im Browser gespeichert sind: keine Inhalte, Passwörter, Schlüssel oder Sitzungs-Token. Nicht sensible UI-Einstellungen sind erlaubt. Im entsperrten Zustand und noch einmal nach dem Sperren in der Konsole:

```js
const RUN = '<RUN>';
const hit = s => s.includes(`K47-${RUN}`) || s.includes(`L47-${RUN}`);
({ localKeys: Object.keys(localStorage),
   localHit: hit(JSON.stringify({ ...localStorage })),
   sessionHit: hit(JSON.stringify({ ...sessionStorage })),
   idb: (await indexedDB.databases()).map(d => d.name),
   caches: await caches.keys(),
   cookies: document.cookie })
```

**Erwartet:** `localHit` und `sessionHit` sind `false`; kein Speicher enthält Inhalte, Passwörter, Schlüsselmaterial oder Token. In `localStorage` stehen höchstens die UI-Einstellungen `pivault.ui.theme` und `pivault.ui.sidebarCollapsed`. Nach heutigem Stand sind IndexedDB, Cache Storage und `document.cookie` leer. Ein neuer Eintrag dort ist zu begründen, für sich aber kein Fehlschlag.

### T7 Manipulationserkennung

Ausschließlich an eindeutig identifizierten synthetischen Datensätzen der Testbenutzer dieses Durchlaufs. Jede Änderung nennt die ID **und** den Benutzernamen `kan47a_<RUN>`. Sie muss genau eine Zeile betreffen, sonst sofort mit `ROLLBACK` abbrechen. Zuerst die IDs ermitteln:

```sql
SELECT HEX(e.PK_VaultEntry_ID), HEX(v.PK_Vault_ID)
  FROM vault_entries e
  JOIN vaults v ON v.PK_Vault_ID = e.FK_vault_id
  JOIN users u ON u.PK_User_ID = v.FK_user_id
 WHERE u.username = 'kan47a_<RUN>';
```

1. **Tag verfälscht:** letztes Byte des Tags eines Eintrags kippen.

```sql
START TRANSACTION;
UPDATE vault_entries e
  JOIN vaults v ON v.PK_Vault_ID = e.FK_vault_id
  JOIN users u ON u.PK_User_ID = v.FK_user_id
   SET e.auth_tag = CONCAT(LEFT(e.auth_tag, 15), CHAR(ASCII(RIGHT(e.auth_tag, 1)) ^ 1))
 WHERE e.PK_VaultEntry_ID = UNHEX('<ID_A1>')
   AND u.username = 'kan47a_<RUN>';
SELECT ROW_COUNT();   -- muss 1 sein: dann COMMIT; sonst ROLLBACK;
COMMIT;
```

2. **Umkopiert:** `encrypted_data`, `nonce` und `auth_tag` von Eintrag A2 in Eintrag A1 kopieren (gleicher Benutzer, andere ID im AAD).
3. **Fremder Tresor:** den Namens-Chiffretext eines Tresors von `kan47b_<RUN>` in einen Tresor von `kan47a_<RUN>` kopieren, mit derselben Absicherung über Benutzername und Zeilenzahl.
4. Nach jedem Schritt Benutzer A neu entsperren.

**Erwartet:** Der betroffene Datensatz wird als „nicht lesbar“ angezeigt und weder gelöscht noch überschrieben; alle anderen Einträge bleiben lesbar; keine Konsolenfehler mit Klartext.

### T8 Benutzertrennung

1. Als B angemeldet in der Konsole fremde IDs von A abrufen:

```js
await fetch('/api/vaults/<VAULT_ID_A>').then(r => r.status)    // erwartet 404
await fetch('/api/entries/<ENTRY_ID_A1>').then(r => r.status)  // erwartet 404
```

2. Tab 1 als A entsperrt; in Tab 2 abmelden und als B anmelden; in Tab 1 etwas speichern.

**Erwartet:** 404 für fremde Objekte. Tab 1 verwirft Schlüssel und Daten von A und zeigt nur B (Einrichtung bzw. Entsperren); kein Inhalt von A bleibt sichtbar.

### T9 Schlüsselverwaltung

1. Falsches Masterpasswort eingeben: Meldung „nicht korrekt“, kein Request mit dem Passwort (Network).
2. Seite neu laden, abmelden und wieder anmelden: jedes Mal gesperrt.
3. Neuen Benutzer C in zwei Browsern gleichzeitig einrichten: Einer erhält 201, der andere 409 und wird zum Entsperren geführt. Danach öffnet nur das zuerst gesetzte Masterpasswort den Tresor.
4. In der Datenbank vor und nach Schritt 1–3 `HEX(encrypted_vault_key)` von A und C vergleichen.
5. Anmelden, **ohne** zu entsperren: über die Seitenleiste Übersicht, Alle Einträge, Favoriten und Tresore öffnen, dieselben Adressen direkt aufrufen, Zurück/Vor benutzen; danach entsperren, sperren (Knopf und Auto-Sperre) und dasselbe wiederholen. In Network nach Tresoranfragen (`/api/vaults`, `/api/entries`) im gesperrten Zustand suchen.
6. Back/Forward-Cache, in Chromium und Firefox: (a) entsperren, über die Adresszeile eine andere PiVault-Seite oder eine fremde Website öffnen, „Zurück“; danach erneut entsperren, „Vor“ und wieder „Zurück“. (b) Entsperren, Einstellungen über die Adresszeile öffnen, abmelden, zweimal „Zurück“. (c) Wie (b), aber vor „Zurück“ als Benutzer B anmelden. (d) Wie (a), aber vor „Zurück“ das WLAN trennen; nach dem Verbinden „Erneut versuchen“. (e) Masterpasswort eintippen, ohne abzuschicken, Seite verlassen, „Zurück“. In der Konsole vorher `addEventListener('pageshow', e => console.log('persisted', e.persisted))` ausführen; nur Durchläufe mit `persisted true` zählen als Back/Forward-Cache-Nachweis.

**Erwartet:** wie beschrieben; `encrypted_vault_key` bleibt unverändert, das Schlüsselpaket wird nie überschrieben. Gesperrt erscheint auf jeder Tresorroute nur der Masterpasswort-Dialog, kein Tresorname und kein Eintrag; im gesperrten Zustand geht keine Anfrage an `/api/vaults` oder `/api/entries`. Nur die Einstellungen sind gesperrt erreichbar. Zu Schritt 6: Nach jeder Wiederherstellung erscheint sofort „Tresor wird vorbereitet …“ ohne Tresordaten, Benutzername und Einstellungen; es folgt eine Anfrage an `/api/auth/me`. (a) und (c) enden gesperrt (bei (c) als Benutzer B, ohne Daten von A), (b) endet auf der Anmeldung, (d) zeigt „Tresor nicht verfügbar … bleibt gesperrt“ und nach „Erneut versuchen“ den Masterpasswort-Dialog, (e) zeigt ein leeres Passwortfeld. Interne Navigation über die Seitenleiste und Zurück/Vor innerhalb der Seite sperren einen entsperrten Tresor nicht.

### T10 Automatische Sperre

1. Entsperren, 5 Minuten 15 Sekunden nichts tun (Tab im Vordergrund).
2. Entsperren, Tab wechseln oder Gerät sperren, nach über 5 Minuten zurückkehren.
3. Entsperren, 4 Minuten nichts tun, dann klicken, erneut 4 Minuten warten.

**Erwartet:** 1. gesperrt nach höchstens 5 min 10 s; 2. sofort gesperrt bei Rückkehr; 3. noch entsperrt (Aktivität setzt die Frist zurück). Nach dem Sperren ist kein Eintrag mehr sichtbar, offene Formulare sind geschlossen.

### T11 MariaDB-Verschlüsselung at Rest (eigene Ebene, KAN-41)

KAN-41 wird vor der Endabnahme produktiv umgesetzt, T11 ist damit Pflicht. Diese Ebene schützt ruhende Daten bei Diebstahl der Speicherkarte nur dann wirksam, wenn die Schlüsseldatei nicht auf demselben Medium liegt. Liegen Schlüssel und Daten zusammen, ist der Schutz gegen Datenträgerdiebstahl eingeschränkt; sie verhindert dann vor allem das Lesen einzelner kopierter Tablespaces ohne Schlüssel. Gegen jemanden mit Datenbankzugang hilft sie nicht; dafür sorgt die clientseitige Verschlüsselung.

```sql
SHOW GLOBAL VARIABLES LIKE 'innodb_encrypt%';
SELECT NAME, ENCRYPTION_SCHEME, CURRENT_KEY_VERSION
  FROM information_schema.INNODB_TABLESPACES_ENCRYPTION;
```

```bash
docker compose exec -T database sh -c 'grep -ac "kan47a_'"$RUN"'" /var/lib/mysql/"$MARIADB_DATABASE"/users.ibd'   # erwartet 0
```

**Erwartet:** `innodb_encrypt_tables` = `FORCE`, alle PiVault-Tablespaces mit `ENCRYPTION_SCHEME` = 1. Der Klartext-Benutzername ist in der `.ibd`-Datei nicht auffindbar. Der Ablageort der Schlüsseldatei ist dokumentiert: nicht im Datenbank-Volume, nicht im selben Backup-Archiv. Liegt sie auf derselben Speicherkarte wie die Daten, wird das im Testbericht als Einschränkung vermerkt.

### Abschluss

1. Ergebnisse T1–T11 mit Datum, Browser und `RUN` ins Protokoll; daraus TESTBERICHT Abschnitt 9.
2. Prüfdateien entfernen: `rm -rf "$K47DIR"`. Das Verzeichnis liegt im Arbeitsspeicher und verschwindet spätestens beim Neustart. `shred` ist kein Ersatz: Auf SSDs, SD-Karten und journalisierenden oder Copy-on-Write-Dateisystemen garantiert es keine vollständige Löschung. Deshalb gelangen Prüfdateien gar nicht erst auf dauerhafte Datenträger. Auf dem Testrechner exportierte Dateien liegen auf einem verschlüsselten Datenträger und werden gelöscht.
3. Testbenutzer `kan47a_<RUN>`, `kan47b_<RUN>` und C vor der allgemeinen Benutzerfreigabe löschen. Nur diese Benutzer, keine anderen Datensätze.

## Checkliste Endabnahme

Die Freigabe hat drei Stufen (gleiche Begriffe wie in `docs/Infrastruktur-Abnahme.md`, Abschnitt „Kontrollierter gemeinsamer Cutover“):

1. **Laborprüfung:** isolierter Stack mit synthetischen Daten, Voraussetzung für das Abnahme-Deployment (erster Punkt unten).
2. **Kontrolliertes Abnahme-Deployment:** Nur das Projektteam und synthetische Testkonten arbeiten über `https://<tailnet-fqdn>`; Benutzer haben noch keinen Zugang. Hier laufen KAN-47 T1–T11 und alle Abschnitte bis „Browser und Geräte“.
3. **Allgemeine Benutzerfreigabe:** ausschließlich nach bestandener Endabnahme, das heißt KAN-47 T1–T11 bestanden und protokolliert ohne offenen Befund und diese Checkliste vollständig abgehakt.

### Vor dem kontrollierten Abnahme-Deployment

- Isolierte Laborprüfung des Kandidaten bestanden: getrenntes Compose-Projekt, synthetische Datenbank, Backend-Suite, Migrationstest 002 und Browserprobe (`docs/Infrastruktur-Abnahme.md`, Cutover-Schritte 1 und 5; Ergebnisse `TESTBERICHT.md`, Abschnitt 8.4). Laborbefunde ersetzen keine Prüfung im kontrollierten Abnahme-Deployment
- Integration ausdrücklich freigegeben; Konfliktanalyse nach dem letzten Infrastruktur-Push wiederholt
- Backup erstellt und Restore-Test bestanden (`scripts/test-encrypted-restore.sh` bzw. `scripts/backup.sh`)
- Migration 002 auf dem Pi ausgeführt; Prüfschritte aus DOKUMENTATION Abschnitt 11 bestanden
- KAN-41 produktiv umgesetzt; Ablageort der Schlüsseldatei dokumentiert (nicht im Datenbank-Volume)
- `.env` auf dem Pi mit Rechten `0640` gemäß den gemeinsamen Betriebsanforderungen (Eigentümer und Gruppe festgelegt), enthält `TAILNET_FQDN`; keine Zugangsdaten im Repository
- Zugang während der Abnahme auf das Projektteam beschränkt

### Betrieb

- Alle drei Container `healthy` (`docker compose ps`)
- Seite lädt über HTTPS ohne Zertifikatswarnung, `window.isSecureContext` ist `true`
- Ports 8080/8443 aus dem LAN nicht erreichbar

### Konto

- Registrieren, Anmelden, Abmelden
- Falsches Login-Passwort wird abgelehnt; nach mehreren Fehlversuchen greift die Drosselung
- Nach dem Abmelden führt jede geschützte Seite zum Login

### Masterpasswort und Sperre

- Ersteinrichtung: Hinweis auf fehlende Wiederherstellung, Bestätigung nötig, Stärkeanzeige reagiert
- Entsperren mit richtigem Masterpasswort, Ablehnung mit falschem
- Manuelles Sperren, Sperre nach Neuladen, automatische Sperre nach 5 Minuten
- Einstellungen sind auch gesperrt erreichbar und zeigen den Status „Eingerichtet“

### Passwortverwaltung

- Tresor anlegen, umbenennen, löschen (Bestätigung nennt die Zahl der mitgelöschten Einträge)
- Eintrag anlegen mit generiertem Passwort, bearbeiten, löschen
- Passwort anzeigen und kopieren (Kopieren funktioniert nur über HTTPS)
- Eintrag in anderen Tresor verschieben, danach weiter lesbar
- Favorit setzen, Favoritenansicht und Suche funktionieren
- Dashboard zeigt richtige Zahlen; Darstellung hell und dunkel, Desktop und Smartphone
- Zwei Tabs: Änderung im einen, Speichern im anderen führt zur Konfliktmeldung ohne Datenverlust

### Browser und Geräte

- Chromium, Firefox und Safari (iPhone oder Mac): Entsperren funktioniert, keine CSP-Fehler in der Konsole
- Argon2id-Entsperrdauer auf dem leistungsschwächsten verfügbaren Smartphone oder Laptop gemessen und notiert

### Allgemeine Benutzerfreigabe

- Alle Punkte des kontrollierten Abnahme-Deployments abgehakt
- KAN-47 T1–T11 bestanden und protokolliert, ohne offenen Befund
- TESTBERICHT Abschnitt 9 und Dokumentationsänderungen eingepflegt
- Synthetische Testbenutzer gelöscht, Prüfdateien entfernt
- Pull Request nach `main` freigegeben und gemergt
- Benutzer über die fehlende Wiederherstellung des Masterpassworts informiert
- Zugang für Benutzer freigegeben
