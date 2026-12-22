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

## Nachweise der ersten Prüfung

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

## Folgeprüfung auf b536e62 – HTTPS-Labor

Der zuvor gesicherte Infrastrukturstand ist die Basis dieser Prüfung. Tailscale 1.104.5 ist Running, MagicDNS ist aktiv, drei Peers waren online. Bei der Laborvorbereitung meldete der Pi keine CertDomains. Serve und Funnel hatten keine Konfiguration, TCP 443 war frei. Docker Engine 29.9.2 veröffentlicht produktiv weiterhin 8080/8443 auf IPv4 und IPv6. Im produktiven Backend gilt weiterhin COOKIE_SECURE=false.

Eine separate Compose-Instanz mit dem Projektnamen pivault-https-woyvclr3 läuft mit den bereits auf dem Pi gebauten Infrastruktur-Testimages, eigenen Zufallspasswörtern, eigenem DB-Volume, eigenem Frontend- und Backend-Netz. Die einzige veröffentlichte Bindung ist 127.0.0.1:18080. Basis und Tailnet-Overlay wurden mit einer privaten Labor-Env und einem Labor-Override unter /tmp kombiniert. Das Labor startet nach einem Reboot nicht automatisch. Die Env liegt auf tmpfs. Docker speichert Container-Umgebungsvariablen für Docker-Administratoren einsehbar. Das Labor ist ausschließlich für synthetische Daten bestimmt.

### Nachweis am Raspberry Pi, 22.12.2026 um 10:44 UTC

Maxim aktivierte Serve. Der anschließend gelesene Status weist genau eine HTTPS-Route auf TCP 443 mit dem Ziel 127.0.0.1:18080 aus. Der Status meldet „tailnet only“, eine Funnel-Freigabe ist nicht konfiguriert. Alle sechs Container waren healthy. IDs und Startzeiten der drei Produktivcontainer entsprechen dem Stand vor Aktivierung. Die beiden Datenbanken verwenden unterschiedliche Volumes und Netze. Die Labor-DB veröffentlicht keinen Port.

| Prüfung | Ergebnis |
|---|---|
| Namensauflösung und TLS | MagicDNS lieferte die Tailnet-IP. OpenSSL meldete TLS 1.3, Verification: OK und den erwarteten Verified peername. Der DNS-SAN stimmt mit dem FQDN überein. Aussteller Let's Encrypt YE2, gültig von 22.12.2026 09:43:02 bis 22.03.2027 09:43:01 UTC. |
| HTTPS-Aufruf vom Pi | Startseite HTTP 200. /api/health antwortete über HTTP/2 mit 200, status=ok und database=ok. curl verwendete den Systemvertrauensspeicher und eine direkte Verbindung. |
| Header der HTTPS-API | HSTS max-age=31536000, Cache-Control no-store, CSP mit frame-ancestors 'none', X-Frame-Options DENY, X-Content-Type-Options nosniff, Referrer-Policy same-origin, Permissions-Policy, COOP und CORP vorhanden. |
| Browser auf zweitem Tailnet-Gerät | Maxim bestätigte mit Firefox unter Fedora die Erreichbarkeit der HTTPS-Seite. window.isSecureContext und Boolean(window.crypto.subtle) lieferten jeweils true. Eine ausdrückliche Bestätigung zum Ausbleiben einer Zertifikatswarnung liegt für Firefox noch aus. |
| Authentifizierung und Sitzung | Registrierung und Login erfolgreich. F5 erhielt die Sitzung. Das Session-Cookie hatte Secure=true, HttpOnly=true und SameSite=Lax. Angemeldet lieferten /api/auth/me und /api/health HTTP 200. Nach erfolgreichem Logout lieferte /api/auth/me HTTP 401. |
| Netzwerkanalyse und Mixed Content | Maxim beobachtete 16 Anfragen an die vorgesehene HTTPS-Adresse und keine sichtbaren unverschlüsselten Anfragen. Die Firefox-Webkonsole wurde im Ergebnisbericht nicht ausdrücklich auf Mixed-Content-Warnungen oder blockierte Ressourcen geprüft. Dieser Teilnachweis bleibt offen. |
| Gegenprobe ohne Tailscale | Nach Deaktivierung von Tailscale meldete Firefox „Server nicht gefunden“. Damit war der Laborname von diesem Gerät aus nicht erreichbar. Die LAN- und Internetfreigaben der produktiven Docker-Ports sind gesondert zu prüfen. |

Die Browserbefunde gelten für das isolierte Infrastruktur-Labor. Für den ausstehenden Nachweis im zweiten Firefox-Gerät die Webkonsole öffnen, Warnungen und Fehler einblenden, das Protokoll über Navigation hinweg erhalten und den Ablauf mit deaktiviertem Cache wiederholen. Zertifikatswarnungen beim Seitenaufruf sowie Meldungen über blockierte oder automatisch auf HTTPS umgestellte Ressourcen ausdrücklich protokollieren. Die integrierte Passwortverwaltung und KAN-47 folgen im gemeinsamen Abnahme-Deployment.

### Durchführung und Wiederholung

1. Tailnet-Administrator öffnet die DNS-Seite der Admin-Konsole, kontrolliert MagicDNS und wählt unter **HTTPS Certificates** die Aktion **Enable HTTPS**. Bei Ausstellung erscheint der vollständige Gerätename im öffentlichen Certificate-Transparency-Log. Unter Access controls die vorhandenen Grants/ACLs für den zugelassenen Testclient zum Pi auf TCP 443 prüfen. [Tailscale HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates)
2. Nach expliziter Freigabe am Pi erneut Port und Serve-Status prüfen. Nur bei freier Route den Laborport zuordnen. Bei fehlender Operatorberechtigung führt ein Administrator den einzelnen Serve-Befehl aus.

```bash
ss -lnt
tailscale serve status
sudo tailscale serve --bg --https=443 http://127.0.0.1:18080
tailscale serve status
tailscale funnel status
```

3. Von einem zweiten zugelassenen Gerät auf dem Tailnet die im Serve-Status angezeigte HTTPS-URL in einem separaten Browserprofil öffnen. Zertifikat, SAN und Gültigkeit ansehen. Zusätzlich die folgenden Tests mit dem tatsächlichen Namen ausführen. Beide Befehle müssen erfolgreich enden.

```bash
read -r -p 'MagicDNS-FQDN des Pi: ' host
curl --fail --show-error "https://$host/api/health"
openssl s_client -connect "$host:443" -servername "$host" -verify_hostname "$host" -verify_return_error </dev/null
```

4. In DevTools müssen `window.isSecureContext` und `Boolean(window.crypto.subtle)` true liefern. Mit synthetischem Konto registrieren, anmelden, Seite neu laden und abmelden. In Network die API-Statuscodes prüfen, nach Logout muss /api/auth/me 401 liefern. Im Cookie-Inspektor Secure, HttpOnly, SameSite=Lax und Path=/ prüfen. Keine Cookie-Werte, CSRF-Tokens oder HAR-Dateien ablegen. In Console und Network auf Mixed Content, blockierte Assets und HTTP-Anfragen achten. Uhrzeit, Client, Ergebnis und Zertifikatsablauf festhalten. Serve verwaltet die Erneuerung. In Machines → Pi → TLS certificate und regelmäßig von einem zweiten Gerät Ablauf und Vertrauenskette prüfen.
5. Mit ausgeschaltetem Tailscale von einem unabhängigen Client Zugriff prüfen. Router-Portweiterleitungen und öffentliche IPv6-Freigaben kontrollieren. Allein eine erfolglose DNS-Auflösung beweist keine Sperre der produktiven Docker-Ports. Nach Testfreigabe zur Beendigung nur die eigene Route mit `tailscale serve --https=443 off` entfernen, Laborkomponenten mit `docker compose -p pivault-https-woyvclr3 --env-file /tmp/pivault-https.WOYvClr3/lab.env -f compose.yaml -f infra/compose.tailnet.yaml -f /tmp/pivault-https.WOYvClr3/lab.yaml stop` stoppen. Volume erhalten.

## Berechtigungen und Serverbefunde

namei -l /srv/pivault/.env ergab /srv 0755, Projektverzeichnis 2775 (admin:pivault-dev), Datei 0664 (maxim:pivault-dev). Damit kann jeder lokale Benutzer die Datei lesen. maxim, markiian und admin gehören zur Projekt- und Docker-Gruppe. Gruppenmitglieder können über das beschreibbare Elternverzeichnis die Datei ersetzen. Die laufenden Container erhalten Umgebungsvariablen, die Produktions-.env ist nicht in Container gemountet. Compose liest die Datei beim Aufruf. fuser zeigte zum Prüfzeitpunkt keinen für den Benutzer sichtbaren offenen Dateideskriptor. Frühere Leser lassen sich daraus nicht bestimmen.

**Vorbereitet, Freigabe und Eigentümerzugriff erforderlich:** Der Eigentümer führt `chmod 0640 /srv/pivault/.env` aus. Ein zweiter berechtigter Betreiber prüft `docker compose config -q`. Compose mit einer restriktiven Kopie (0640, privates Verzeichnis) wurde erfolgreich validiert. 0600 eignet sich bei künftig ausschließlich einem leseberechtigten Betriebsbenutzer. Falls Teamzugriff scheitert, Gruppenmitgliedschaft prüfen. Die sichere Rückfallmöglichkeit ist ein Compose-Aufruf als Eigentümer.

Es gab keine Treffer der geprüften aktuellen Passwortwerte in den verfügbaren Compose-Logs und den erreichbaren Git-Patches. In der Git-Pfadsuche erschien nur .env.example. Die Suche im Projekt nach .env*, PEM, .keys und komprimierten SQL-Dumps fand nur die beiden Env-Dateien. Externe Backup-Medien, alte oder gelöschte Logs sowie transformierte Geheimnisse sind damit nicht geprüft. Wegen der nachweislichen lokalen Lesbarkeit und fehlender historischer Zugriffsnachweise Rotation der DB-Zugangsdaten im Wartungsfenster einplanen, insbesondere bei weiteren lokalen Konten oder Wiederverwendung. Passwortänderung auch am MariaDB-Konto vornehmen, Containerkonfiguration synchron aktualisieren und DB-Health prüfen. Änderung der Env allein aktualisiert kein bestehendes MariaDB-Konto.

SSH lauscht auf allen Interfaces. sshd -T scheiterte am nicht lesbaren 50-cloud-init.conf. nftables-, ufw- und firewalld-Systemdienste meldeten inactive. Docker und Tailscale können dennoch aktive Filter-/NAT-Regeln unterhalten. tailscale0 hat IPv4 und IPv6. Ein Teammitglied mit sudo prüft lokal:

```bash
# Tatsächlichen SSH-Benutzer, Client-Adresse und Client-Hostnamen einsetzen
sudo sshd -T -C "user=$USER,addr=$CLIENT_IP,host=$CLIENT_HOST" |
  grep -Ei '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|authenticationmethods|allowusers|denyusers|allowgroups|denygroups) '
sudo sshd -T -C "user=root,addr=$CLIENT_IP,host=$CLIENT_HOST" | grep '^permitrootlogin '
sudo nft list ruleset
sudo iptables-save
sudo ip6tables-save
ip -br addr show tailscale0
ss -lntup
docker compose ps
```

Auf INPUT, FORWARD, Docker-NAT, Quellinterface und IPv6 achten. Von einem LAN-Gerät ohne Tailscale nur die bekannten PiVault-Ports über LAN-Adresse prüfen, anschließend vom berechtigten Tailnet-Gerät über HTTPS. Nach dem Cutover dürfen LAN-Clients dort keine Anwendung erreichen. Docker kann veröffentlichten Traffic vor den üblichen UFW-Regeln umleiten. [Docker-Firewallverhalten](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

### Memory-Controller

Debian 13.7 trixie, Kernel 6.18.50+rpt-rpi-2712, CONFIG_MEMCG=y. Die effektiven Bootargumente enthalten cgroup_disable=memory, die reguläre /boot/firmware/cmdline.txt enthält keinen cgroup-Parameter. Der Device Tree liefert den Disable-Parameter mit. cgroup v2 bietet cpuset, cpu, io, pids. Alle drei laufenden Produktivcontainer zeigen HostConfig.Memory=0 und haben kein memory.max. Beim Laborstart meldete Docker ausdrücklich „Limitation discarded“.

Im separat freigegebenen Wartungsfenster zuerst Konsolen-/SD-Zugriff und Backup sichern. `sudo cp -a --no-clobber /boot/firmware/cmdline.txt /boot/firmware/cmdline.txt.pre-pivault` ausführen und prüfen, dass die Kopie der aktuellen Version entspricht. Mit sudoedit auf der bestehenden **einzigen Zeile** cgroup_enable=memory ergänzen. Das ist der Override des Raspberry-Pi-Kernels für die geerbte Einstellung. Beschädigte Bootargumente können den Remote-Zugriff verhindern. Erst nach ausdrücklicher Neustartfreigabe rebooten. [Erklärung des Pi-Kernelteams](https://github.com/raspberrypi/linux/issues/6980)

Nach dem Boot `cat /sys/fs/cgroup/cgroup.controllers` und `docker info` prüfen. Erst mit vorhandenem memory-Controller die neu bereitzustellenden Container mit den Compose-Limits erstellen. Je Container `docker inspect --format '{{.HostConfig.Memory}}' NAME` und `docker exec NAME cat /sys/fs/cgroup/memory.max` prüfen. Erwartet in Bytes: 268435456, 1073741824 und 1610612736. Unter synthetischer Last auf OOMKilled und Neustarts achten. Bei Bootfehler Sicherung auf der Bootpartition an der Konsole oder per Kartenleser zurückkopieren. Bei Laufzeitfehlern `sudo cp -a /boot/firmware/cmdline.txt.pre-pivault /boot/firmware/cmdline.txt` und Neustart separat freigeben. Keine Bootänderung durchgeführt.

## Kontrollierter gemeinsamer Cutover

Teamentscheidung: KAN-41 wird vor der Endabnahme produktiv eingerichtet. Die .env erhält 0640, eine geprüfte Schlüsselkopie wird getrennt und sicher hinterlegt.

Die Freigabe läuft in drei Stufen, die in allen Projektdokumenten gleich heißen:

1. **Laborprüfung:** isolierter Stack (eigenes Compose-Projekt, eigene Env, eigenes Volume), ausschließlich synthetische Daten, keine realen Konten und keine produktive Route (Abschnitte oben, Schritte 1 und 5).
2. **Kontrolliertes Abnahme-Deployment:** produktiver Pi über Tailnet-HTTPS, Zugang nur für das Projektteam und synthetische Testkonten. Hier laufen die Endabnahme mit KAN-47 T1–T11 und die Checkliste in `docs/KAN-47-Testplan.md`.
3. **Allgemeine Benutzerfreigabe:** erfolgt ausschließlich nach bestandener Endabnahme einschließlich KAN-47 T1–T11 und vollständig abgehakter Checkliste. Bis dahin bleiben allgemeine Benutzerzugriffe gesperrt.

 Alle folgenden Produktionsschritte sind **geplant**. Vor jedem nächsten Schritt muss die vorangegangene Prüfung bestanden sein. Vor dem Import per docker inspect den Mount für /var/lib/mysql am Kandidaten prüfen. Er muss dem neuen Volume entsprechen und sich vom Volume der laufenden Quelle unterscheiden. Bei Namenskollision oder unklarer Zuordnung abbrechen. Eine kontrollierte Übertragung in ein frisches verschlüsseltes Volume vermeidet In-place-DDL und Hintergrundverschlüsselung auf dem einzigen produktiven Datenstand.

1. **Release festlegen.** Claude meldet den vollständigen Frontend-Stand. Integrationsverantwortliche prüfen `git fetch origin`, `git branch -avv`, `git log --oneline --graph --all` und die Diffs der vereinbarten SHAs. Erst nach Freigabe gemeinsamen Integrations-PR erstellen. Kandidatenimages aus dem gemeinsamen SHA bauen, mit getrenntem Compose-Projekt und synthetischer DB starten, Backend-Suite und Migrationstest wiederholen. Browser- und KAN-47-Probe gegen diesen Stand durchführen. Bei Konflikten, fehlenden Funktionen oder fehlgeschlagener Probe kein Produktionsfenster eröffnen.
2. **Wartungsfenster und Schlüssel vorbereiten.** Verantwortliche für DB, Schlüssel-Escrow, Tailnet und Rückkehr benennen. Image-IDs aus laufenden Containern mit `docker inspect -f '{{.Image}}' NAME` sichern und mit `docker image tag ID pivault-rollback-SERVICE:pre-cutover` lokal schützen. Alt-Konfiguration samt .env privat auf verschlüsseltem Medium sichern. Platz für Altvolume, neues Volume und Backup prüfen. Bootänderung ggf. in gesondertem Schritt vor DB-Übernahme vollständig abnehmen.
3. **Schlüssel bereitstellen.** Unter administrativer Kontrolle privaten Ordner auf separat entsperrtem Medium anlegen (0700). Neuen Schlüssel einmalig mit noclobber erzeugen:

```bash
( set -eC; umask 077; { printf '1;'; openssl rand -hex 32; } > "$PIVAULT_DB_KEY" )
```

   Auf einem nativen Linux-Dateisystem Eigentümer auf den tatsächlichen Container-mysql-UID setzen (im geprüften Image 999), Modus 0400. Nur die Datei wird read-only gemountet. Vor Freigabe zweiten verschlüsselten Offline-Datenträger mit derselben Schlüsseldatei, Plugin-Konfiguration, Image-Digest und Volumezuordnung anlegen und Wiederherstellung mit dieser Kopie testen. Entsperrmaterial getrennt verwahren. Schlüssel und DB gemeinsam auf der gestohlenen SD-Karte bieten kaum Schutz vor Offline-Lesen. Nach einem Stromausfall muss ein berechtigter Betreiber den Schlüssel bereitstellen, bevor die DB startet. Ein bereits gestarteter Prozess kann auf entschlüsselte Daten zugreifen. Schlüsseldatei und Container-Env gehören nicht in Logs oder Tickets.

4. **Schreiben sperren und Quelle sichern.** Alle anderen Writer ausschließen. `docker compose stop frontend backend`. Verschlüsseltes Backupmedium mit lsblk und mountpoint prüfen. `bash scripts/backup.sh /mnt/pivault-backup`. Für den exakt identifizierten neuen Dump im Backup-Verzeichnis `sha256sum -c DATEI.sql.gz.sha256` und `gzip -t DATEI.sql.gz` ausführen. Bei Fehler Altanwendung nur auf dem alten Schema wieder starten, sobald der bisherige Zugangsweg sicher nutzbar ist.
5. **Kandidat als Wiederherstellungsprobe.** Frischen eindeutigen Volume-Namen setzen, mit `docker volume inspect "$PIVAULT_ENCRYPTED_VOLUME"` sicherstellen, dass dieser Name noch unbenutzt ist, anschließend `docker volume create "$PIVAULT_ENCRYPTED_VOLUME"`. Absoluten Schlüsselpfad und Volume-Namen exportieren. Separates Projekt für die Kandidaten-DB verwenden. Die produktive Quelle bleibt für den Vergleich verfügbar. Beispiel für eine interaktive Bash-Sitzung im Projekt:

```bash
candidate=(docker compose -p pivault-cutover -f compose.yaml -f infra/compose.encrypted.yaml)
"${candidate[@]}" config -q
"${candidate[@]}" up -d --wait --no-deps database
dbsql() {
  "$@" exec -T database sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -NBu root "$MARIADB_DATABASE"'
}
# DUMP ist der absolute Pfad des oben verifizierten Einzeldumps.
( set -o pipefail; gzip -dc "$DUMP" | dbsql "${candidate[@]}" )
```

   Bei jedem SQL-Fehler abbrechen. Vor Migration gleichen Tabellenbestand, SHOW CREATE TABLE, Constraints und Daten nachweisen. Zum vollständigen Vergleich bei gesperrten Writes auf beiden Instanzen das identische `mariadb-dump --skip-comments --order-by-primary --routines --triggers` über den Container-Rootzugang ausführen und die Streams per SHA-256 vergleichen (pipefail). Unterschied untersuchen, bevor die Quelle abgelöst wird. Für zusätzliche Konten/Grants oder Events außerhalb des PiVault-Schemas gesonderten Export und Restore vorsehen.
6. **Migration nur auf dem geprüften Kandidaten.** Zuerst produktive Quelle und Kandidat prüfen. Bei altem Schema muss die folgende Abfrage dreimal 0 liefern. Tabellen-/Spaltentypen sowie Schlüsselbundle-Felder anhand von 001 und database/schema.sql vergleichen. Bei alten Bundles oder Einträgen Übernahme abbrechen.

```bash
query='SELECT (SELECT COUNT(*) FROM vaults),(SELECT COUNT(*) FROM vault_entries),(SELECT COUNT(*) FROM users WHERE master_kdf_salt IS NOT NULL);'
echo "$query" | dbsql docker compose
echo "$query" | dbsql "${candidate[@]}"
dbsql "${candidate[@]}" < database/migrations/002_uuid_ids_revision.sql
```

   Neue UUID-Typen und Constraints prüfen. Bereits migrierten Zustand gesondert bewerten. Nach Migration jeden erwarteten InnoDB-Tablespace dem aktuellen Schlüssel zuordnen, fehlende Zeilen als Fehler werten:

```sql
SELECT t.TABLE_NAME, e.CURRENT_KEY_VERSION
FROM information_schema.TABLES t
LEFT JOIN information_schema.INNODB_TABLESPACES_ENCRYPTION e
  ON e.NAME = CONCAT(t.TABLE_SCHEMA,'/',t.TABLE_NAME)
WHERE t.TABLE_SCHEMA = DATABASE() AND t.ENGINE='InnoDB';
SELECT @@innodb_encrypt_tables, @@innodb_encrypt_log, @@encrypt_tmp_files,
       @@innodb_encrypt_temporary_tables, @@aria_encrypt_tables, @@log_bin, @@encrypt_binlog;
```

   Jede Anwendungstabelle benötigt eine positive Version. Der logische Import erzeugt gespeicherte Anwendungsdaten unter Verschlüsselung neu. Externe Tabelle, explizite ENCRYPTED=NO-Klausel, fehlende Metadaten oder nicht unterstützte Engine vor Umschaltung klären. Die alte SD-Kopie und logische Backups enthalten weiterhin schutzbedürftige Daten.
7. **Ein einziger DB-Schreiber.** Kandidaten-DB sauber mit `"${candidate[@]}" stop database` beenden, alte produktive DB mit `docker compose stop database` stoppen. Kein paralleler Zugriff zweier Server auf dasselbe Volume. Für das Produktionsprojekt den vorbereiteten Stand einsetzen:

```bash
export COMPOSE_PROJECT_NAME=pivault
export COMPOSE_FILE=compose.yaml:infra/compose.encrypted.yaml:infra/compose.tailnet.yaml
# TAILNET_FQDN, PIVAULT_ENCRYPTED_VOLUME und PIVAULT_DB_KEY müssen gesetzt sein.
docker compose config -q
docker compose up -d --wait --no-deps database
docker compose up -d --wait --build --no-deps backend
docker compose up -d --wait --build --no-deps frontend
docker compose ps
docker compose exec -T backend sh -c 'test "$COOKIE_SECURE" = true'
```

   Volumezuordnung per docker inspect prüfen. Nur 127.0.0.1:8080 darf veröffentlicht sein. Die gemeinsame Betriebs-Konfiguration mit diesen Variablen auch für spätere Neustarts, Backups und Wartungsbefehle hinterlegen. Ein Compose-Aufruf mit alleiniger Basisdatei könnte die alte DB wieder einbinden.
8. **HTTPS auf Produktion umschalten.** Bestehenden Laborstatus dokumentieren. Gemeinsam freigegebene Route mit `tailscale serve --bg --https=443 http://127.0.0.1:8080` setzen. Serve- und Funnel-Status, externe Zertifikatsprüfung, Healthchecks und die Browserprüfungen oben wiederholen. Zweitgerät und Nicht-Tailnet/LAN-Proben protokollieren. Als Kurzprobe vor KAN-47 mit frischem synthetischem Konto Eintrag anlegen, erneut entsperren, bearbeiten und löschen. Netzwerkrequests und DB-Felder gemeinsam auf erwartetes Chiffretextformat und Abwesenheit des synthetischen Klartexts prüfen. Keine Schlüssel oder Sitzungstokens aufzeichnen. Bei Erfolg SHA, Images, Schema, Schlüssel-ID, Zeitpunkt und Verantwortliche protokollieren. Das kontrollierte Abnahme-Deployment bleibt auf das Team und synthetische Testkonten beschränkt; die allgemeine Benutzerfreigabe folgt erst nach KAN-47 T1–T11 und der vollständigen Checkliste in `docs/KAN-47-Testplan.md`.

**Rollback vor der allgemeinen Benutzerfreigabe:** Neue Route gezielt entfernen bzw. vorherige Laborroute wiederherstellen, alle neuen Anwendungscontainer und die neue DB stoppen. Zum alten Compose-Projekt, ursprünglichem Volume, gesicherter Env und den gesicherten Images zurückkehren. Ein kleines lokales Compose-Override kann die rollback-Tags für frontend und backend setzen. Mit `docker compose -p pivault -f compose.yaml -f ROLLBACK.yaml up --no-build -d --wait` starten. Volumenamen vor dem Start mit config prüfen. Alten ungesicherten HTTP-Zugang für reale Konten gesperrt halten. Bei defektem Altvolume Vorab-Dump in ein weiteres frisches Volume restaurieren. Nach der allgemeinen Benutzerfreigabe (echte Schreibzugriffe) beide Datenstände sichern und Differenzen abstimmen, bevor ein älterer Stand aktiviert wird. Ein Git-Rollback stellt weder den Datenbestand noch die alten Schlüssel wieder her.

GO für die gemeinsame Branch-Integration. Die dokumentierten Laborbefunde sind die Ausgangsbasis für die integrierte Browserprüfung und KAN-47. Produktive Migration, Schlüsselumstellung, restriktive .env-Rechte und Memory-Controller sind für das freizugebende Wartungsfenster vorgesehen. Ein sofortiger produktiver Cutover und die allgemeine Benutzerfreigabe bleiben gesperrt.

## Integrationsprüfung auf integration/abschluss (22.12.2026)

Stand: `feature/vault-integration` (1a315a2) mit `feature/infrastructure` (88ab828) und `mark` (a630e5c) zusammengeführt,
ohne Konflikte und ohne überlappende Dateien; die Infrastrukturdateien sind byteidentisch übernommen. Geprüft auf dem
Fedora-Entwicklungsrechner (x86_64) als Laborprüfung mit einem isolierten Compose-Projekt, eigener Env-Datei, eigenem Zufallsschlüssel
und eigenem externem Volume; ausschließlich synthetische Daten. Produktivsystem, Root-`.env` und Tailscale wurden nicht
verändert. Einzelergebnisse: `TESTBERICHT.md`, Abschnitt 8.

| Prüfung | Ergebnis |
|---|---|
| `docker compose config -q` für Basis, +Tailnet, +Verschlüsselung, beide Overlays und `infra/compose.lab.yaml` | gültig |
| Start mit `compose.yaml:infra/compose.encrypted.yaml:infra/compose.tailnet.yaml` | alle Container healthy, Apache ohne `ssl/`, nur `127.0.0.1:8080` veröffentlicht, `COOKIE_SECURE=true` |
| Tablespaces nach Erstinitialisierung | `users`, `vaults`, `vault_entries`, `sessions` mit `CURRENT_KEY_VERSION=1`; Redo, temporäre Dateien/Tabellen und Aria verschlüsselt |
| Header hinter `tailnet.conf` | HSTS, CSP, `no-cache` auf `/`, `no-store` auf `/api`, `immutable` auf dem gehashten Asset |
| Passwortverwaltung im Browser auf diesem Stack | Sperre, Verschlüsselung und Benutzertrennung bestanden; 0 Klartexttreffer in DB und Logs |
| `test_migration_002.sh` gegen die verschlüsselte Integrations-DB | 48 bestanden |
| `scripts/backup.sh` mit `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE`, `COMPOSE_ENV_FILES`; Restore in frische Datenbank | Prüfsumme und gzip OK, Dateien 0600, identische Dumps, Restore-Tabellen verschlüsselt |
| `mysql`-UID im Image `mariadb:11.4` | 999, wie in Schritt 3 vorausgesetzt |

**Abgleich der Cutover- und Rollback-Anleitung oben:** Volumebenennung (externes `${PIVAULT_ENCRYPTED_VOLUME}`, im
Kandidaten- und Produktionsprojekt derselbe Name), Reihenfolge (Migration 002 auf dem Kandidaten vor dem neuen
Backend), Schlüsselrechte (UID 999, 0400 produktiv; 0444 nur im Labor), Compose-Kombination und Backup/Restore sind
konsistent mit dem integrierten Code. Zwei Hinweise für die Durchführung:

- Schritt 5: Beim ersten Start des Kandidaten auf dem frischen Volume legt `01-schema.sql` bereits das **neue** Schema an.
  Der Dump aus `scripts/backup.sh` enthält `DROP TABLE IF EXISTS` und schaltet Fremdschlüsselprüfungen ab; er ersetzt
  diese Tabellen durch den alten Stand, danach folgt Migration 002 wie beschrieben. Die Prüfabfrage vor der Migration
  muss deshalb gegen den importierten Stand laufen.
- `scripts/backup.sh` und `scripts/restore.sh` arbeiten über `docker compose` und treffen nur dann die verschlüsselte DB,
  wenn `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` und gegebenenfalls `COMPOSE_ENV_FILES` gesetzt sind (Schritt 7).

**Nicht Teil dieser Prüfung:** ARM64, echtes HTTPS über Tailscale, Mixed-Content- und Firefox-Zertifikatsnachweis
(werden bei der integrierten HTTPS-Abnahme nachgeholt), produktive Migration und KAN-41 auf dem Pi, KAN-47.
