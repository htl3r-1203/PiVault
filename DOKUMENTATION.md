# PiVault – Technische Dokumentation

Stand: 22.12.2026 (Branch `integration/abschluss`). Diese Dokumentation beschreibt **jede Datei** des Repositorys, ihre Aufgabe, ihre Imports und
Abhängigkeiten sowie die Zusammenhänge zwischen den Modulen. Sie basiert auf dem tatsächlichen Code, nicht auf der
Planung. Wo Planung und Code auseinanderliegen, ist das ausdrücklich vermerkt.

> **Wichtigster Fakt vorab:** Die verschlüsselte Passwortverwaltung ist umgesetzt. Der Browser leitet aus dem Masterpasswort
> per Argon2id einen Schlüssel ab, entpackt damit den zufälligen Tresorschlüssel und ver- und entschlüsselt alle Tresorinhalte
> mit AES-256-GCM; der Server speichert über die Tresor-API (Abschnitt 9) nur Chiffretext. Der Key-Manager hält den Schlüssel
> ausschließlich im Arbeitsspeicher und sperrt automatisch (Abschnitt 3). Automatisiert getestet und auf dem Entwicklungsstack
> Ende-zu-Ende nachgewiesen; die Endabnahme im kontrollierten Abnahme-Deployment auf dem Raspberry Pi (KAN-47) und damit die allgemeine Benutzerfreigabe stehen aus (`TESTBERICHT.md`, Abschnitt 8).

## Inhaltsverzeichnis

1. [Architektur im Überblick](#1-architektur-im-überblick)
2. [Core-Funktionen](#2-core-funktionen)
3. [Verschlüsselung und Sicherheit: wer ist wofür verantwortlich?](#3-verschlüsselung-und-sicherheit-wer-ist-wofür-verantwortlich)
4. [Datenflüsse](#4-datenflüsse)
5. [Dateien im Detail](#5-dateien-im-detail)
   - [5.1 Wurzelverzeichnis](#51-wurzelverzeichnis)
   - [5.2 database/](#52-database)
   - [5.3 scripts/](#53-scripts)
   - [5.4 backend/](#54-backend)
   - [5.5 frontend/ (Konfiguration)](#55-frontend-konfiguration)
   - [5.6 frontend/src/ (Anwendung)](#56-frontendsrc-anwendung)
6. [Import- und Abhängigkeitsgraphen](#6-import--und-abhängigkeitsgraphen)
7. [Ablauf im Browser: Masterpasswort, Sperre, Tresorzugriff](#7-ablauf-im-browser-masterpasswort-sperre-tresorzugriff)
8. [Bekannte Lücken und Hinweise](#8-bekannte-lücken-und-hinweise)
9. [REST-API für Schlüsselpaket, Tresore und Einträge (KAN-39)](#9-rest-api-für-schlüsselpaket-tresore-und-einträge-kan-39)
10. [AAD-Format der clientseitigen Verschlüsselung (Version 1)](#10-aad-format-der-clientseitigen-verschlüsselung-version-1-seit-kan-39)
11. [Migration 002 – UUID-IDs, Formatversion, Revision](#11-migration-002--uuid-ids-formatversion-revision)

---

## 1. Architektur im Überblick

```
 Browser (Vue 3 SPA, TypeScript; Ver-/Entschlüsselung und Schlüssel nur hier)
    │  Produktiv (Overlay infra/compose.tailnet.yaml): HTTPS über Tailscale Serve :443 → 127.0.0.1:8080
    │  Entwicklung/Basis: HTTP :8080 / HTTPS :8443 (nur wenn ssl/fullchain.pem + privkey.pem vorhanden)
    ▼
┌─────────────────────────────┐   frontend-net   ┌──────────────────────────┐   backend-net (internal)   ┌───────────────────┐
│ Container "frontend"        │ ───────────────► │ Container "backend"      │ ─────────────────────────► │ Container         │
│ Apache httpd 2.4            │   /api → :8000   │ FastAPI + Uvicorn        │   SQLAlchemy + PyMySQL     │ "database"        │
│ • liefert dist/ aus (SPA)   │                  │ • Auth, Sessions, CSRF   │                            │ MariaDB 11.4      │
│ • TLS, CSP, Security-Header │                  │ • Rate-Limit, Hashing    │                            │ • users, sessions │
│ • Reverse Proxy für /api    │                  │ • Tresor-API (KAN-39)    │                            │ • vaults, entries │
└─────────────────────────────┘                  └──────────────────────────┘                            └───────────────────┘
```

**Netzwerksegmentierung (`compose.yaml`):**

| Netz | Eigenschaft | Teilnehmer |
|---|---|---|
| `frontend-net` | normales Bridge-Netz | `frontend`, `backend` |
| `backend-net` | `internal: true` (kein Zugang nach außen) | `backend`, `database` |

Apache erreicht FastAPI, FastAPI erreicht MariaDB, **Apache erreicht MariaDB nicht**. Nur Apache veröffentlicht Ports am
Host (`WEB_PORT`→80, `WEB_SSL_PORT`→443); Backend (`expose: 8000`) und Datenbank sind von außen nicht erreichbar. Mit dem
Overlay `infra/compose.tailnet.yaml` veröffentlicht Apache nur noch `127.0.0.1:8080`; HTTPS terminiert Tailscale Serve.
Das Overlay `infra/compose.encrypted.yaml` verschlüsselt zusätzlich die Datenbankdateien (KAN-41, Abschnitt 5.1).

**Technologie-Stack (laut `CLAUDE.md` verbindlich):** Vue 3 + TypeScript + Vite (nur Build), Vue Router, Apache,
Python/FastAPI/Pydantic/SQLAlchemy (PyMySQL), MariaDB, Docker Compose. Zielsystem Raspberry Pi 5 (ARM64).

**Zero-Knowledge-Prinzip (umgesetzt):** Ver-/Entschlüsselung und Schlüsselverwaltung finden ausschließlich im
Browser statt. Das Masterpasswort verlässt nie den Browser. Der Server speichert nur Chiffretext. Login-Passwort und
Masterpasswort sind vollständig getrennt (Abschnitt 3).

---

## 2. Core-Funktionen

Das sind die Funktionen, an denen das System fachlich und sicherheitstechnisch hängt. Alles andere ist Verdrahtung,
Darstellung oder Konfiguration.

### Backend

| Funktion / Klasse | Datei | Aufgabe |
|---|---|---|
| `hash_password`, `verify_password`, `verify_dummy_password` | `backend/app/core/security.py` | Argon2id-Hashing und -Prüfung des **Login**-Passworts; Dummy-Prüfung gleicht die Antwortzeit bei unbekanntem Benutzer an |
| `generate_session_token`, `hash_session_token` | `backend/app/core/security.py` | 32-Byte-Zufallstoken, in der DB nur SHA-256-Hash |
| `csrf_token_for`, `tokens_equal` | `backend/app/core/security.py` | CSRF-Token als HMAC aus dem Session-Token; zeitkonstanter Vergleich |
| `authenticate`, `get_auth` | `backend/app/api/deps.py` | Zentrale Zugangskontrolle: Cookie → Session → Ablauf/Inaktivität → Konto → CSRF. **Jede künftige geschützte Route hängt an `Depends(get_auth)`** |
| `verify_same_origin` | `backend/app/api/deps.py` | Globale Origin-Prüfung gegen Cross-Site-Schreibzugriffe |
| `register`, `login`, `me`, `logout` | `backend/app/api/auth.py` | Die vier Auth-Endpunkte (`/api/auth/...`) |
| `RateLimiter` (`check_rate_limit`, `is_blocked`, `record_event`, `clear`) | `backend/app/core/rate_limit.py` | Sliding-Window-Limiter für Login/Registrierung und die IP+Benutzer-Fehlversuchsbremse |
| `ContentSizeLimitMiddleware`, `SecurityHeadersMiddleware` | `backend/app/core/middleware.py` | Größenlimit (413) und Sicherheitsheader |
| `RegisterIn`, `LoginIn`, `UserOut` | `backend/app/schemas/auth.py` | Eingabevalidierung und Ausgabe-Schema (kein Hash, keine Schlüsselfelder in der Antwort) |
| `get_engine`, `get_db` | `backend/app/db/session.py` | Lazy-Engine, Connection-Pool, Session pro Request |
| `User`, `Vault`, `VaultEntry`, `Session` | `backend/app/db/models.py` | ORM-Modelle, spiegeln `database/schema.sql` |

### Frontend

| Funktion / Modul | Datei | Aufgabe |
|---|---|---|
| `api` (`get`, `post`), `request`, `setCsrfToken`, `setUnauthorizedHandler` | `frontend/src/services/api.ts` | Einziger Fetch-Client; hängt `X-CSRF-Token` an schreibende Requests, behandelt 401 |
| `authState`, `loadUser`, `login`, `register`, `logout`, `clearUser` | `frontend/src/services/auth.ts` | Sitzungsstatus nur im Arbeitsspeicher, Auth-Aufrufe |
| `routes`, `authGuard` | `frontend/src/router/routes.ts` | Routentabelle und Guard für `requiresAuth` / `guestOnly` anhand von `/api/auth/me`. Die Tresorsperre erzwingt nicht der Router, sondern `AppLayout` plus Repository |
| `generatePassword`, `randomInt` | `frontend/src/services/passwordGenerator.ts` | Passwortgenerator mit `crypto.getRandomValues` und Rejection Sampling (die einzige Krypto-Zufallsquelle im Frontend) |
| `keyManager` (`setup`, `unlock`, `lock`, `reset`, `retry`, `session`, `assertCurrent`, `onLock`) | `frontend/src/services/vault/keyManager.ts` | **Einziger Ort des Tresorschlüssels** (nur RAM, nicht extrahierbarer `CryptoKey`); Zustände, Auto-Sperre, Epoche gegen veraltete Operationen; sperrt bei `pagehide` und prüft nach einer Wiederherstellung aus dem Back/Forward-Cache zuerst die Session |
| `createEncryptedVaultRepository` | `frontend/src/services/vault/encryptedVaultRepository.ts` | Ver-/Entschlüsselt Tresore und Einträge, spricht die Tresor-API; jede Operation prüft vor und nach jedem asynchronen Schritt die `KeySession` |
| `vaultApi` | `frontend/src/services/vault/vaultApi.ts` | Typisierte Aufrufe von `/api/key-bundle`, `/api/vaults`, `/api/entries` |
| `deriveKek`, `createVaultKey`/`unlockVaultKey`, `encrypt`/`decrypt`, `buildAad` | `frontend/src/crypto/` | Argon2id (Web Worker), AES-256-GCM über Web Crypto, Key-Wrapping, AAD nach Abschnitt 10 |
| `VaultGate` | `frontend/src/components/vault/VaultGate.vue` | Masterpasswort einrichten bzw. entsperren; ersetzt in `AppLayout` jede Tresoransicht, solange nicht entsperrt |
| `useVault` | `frontend/src/composables/useVault.ts` | Zentraler Tresor-Zustand der UI; jede Operation holt sich eine `KeySession`, beim Sperren oder Abmelden werden alle Daten verworfen |

### Infrastruktur

| Element | Datei | Aufgabe |
|---|---|---|
| Netzsegmentierung, Härtung der Container | `compose.yaml` | `internal`-Netz, `cap_drop: ALL`, `read_only`, `tmpfs`, Ressourcenlimits, Logrotation |
| TLS, CSP, Header, Proxy, SPA-Fallback | `frontend/apache.conf` | Alle webserverseitigen Sicherheitsmaßnahmen |
| Schema mit Constraints | `database/schema.sql` | Struktur, die Nonce-/Tag-/Hash-Längen erzwingt |
| Least-Privilege-Rechte | `database/privileges.sh` | Anwendungsbenutzer darf nur SELECT/INSERT/UPDATE/DELETE |
| Backup/Restore mit Prüfsumme | `scripts/backup.sh`, `scripts/restore.sh` | Konsistente, verifizierte Sicherung und Wiederherstellung |

---

## 3. Verschlüsselung und Sicherheit: wer ist wofür verantwortlich?

### 3.1 Die zwei getrennten Geheimnisse

| | **Login-Passwort** | **Masterpasswort** |
|---|---|---|
| Zweck | Anmeldung am Server | Entschlüsselung des Tresors |
| Wohin gesendet | an `POST /api/auth/login` bzw. `/register` | **nie** an den Server |
| Gespeichert | als Argon2id-Hash in `users.password_hash` | **nirgends**; nur Salt, KDF-Parameter und der damit verschlüsselte Tresorschlüssel |
| Implementiert | **ja** (`security.py`, `auth.py`) | **ja** (`keyManager.ts`, `crypto/`, `VaultGate.vue`) |
| Frontend-UI | `LoginView`, `RegisterView` | `VaultGate` (Einrichten/Entsperren), Sperren in Seitenleiste und `SettingsView` |

### 3.2 Schlüsselhierarchie (umgesetzt)

```
Masterpasswort ──Argon2id(Salt 16 Byte, m=32 MiB, t=3, p=1)──► KEK (Key Encryption Key, 256 Bit)   ← nur im Browser, nur im RAM
                                           │ AES-256-GCM
Zufälliger Tresorschlüssel (Vault Key) ────┴──► encrypted_vault_key + vault_key_nonce + vault_key_tag   (in users)
Vault Key ──AES-256-GCM──► Eintragsdaten (JSON) → vault_entries.encrypted_data + nonce + auth_tag
Vault Key ──AES-256-GCM──► Tresorname/-beschreibung → vaults.encrypted_name/… + nonce + tag
```

Der KEK wird aus dem Masterpasswort abgeleitet, der Vault Key ist zufällig (`crypto.getRandomValues`). Argon2id läuft als
JavaScript (`@noble/hashes`) in einem Web Worker, nicht als WASM. Nach dem Entpacken liegt der Vault Key als nicht
extrahierbarer `CryptoKey` im Key-Manager; KEK und Masterpasswort werden sofort verworfen. Salt und KDF-Parameter sind
öffentlich und liegen beim Schlüsselpaket. Masterpasswort ändern (noch nicht umgesetzt) hieße nur den Vault Key neu
verschlüsseln, die Einträge blieben unberührt. Das Schema erzwingt per
`CHECK`: Nonce = 12 Byte, Tag = 16 Byte, `encrypted_vault_key` = 32 Byte, Salt 16–32 Byte, und dass die fünf
Schlüsselfelder in `users` entweder alle `NULL` oder alle gesetzt sind.

### 3.3 Verantwortlichkeitsmatrix

**Legende:** ✅ umgesetzt · 🟡 vorbereitet (Schema/Interface) · ❌ nicht vorhanden

| Aufgabe | Wo | Status |
|---|---|---|
| **Clientseitige Verschlüsselung der Tresordaten (AES-256-GCM, AAD nach Abschnitt 10)** | `crypto/aesGcm.ts`, `crypto/format.ts`, `services/vault/encryptedVaultRepository.ts` | ✅ |
| **Schlüsselableitung Masterpasswort → KEK (Argon2id)** | `crypto/kdf.ts`, `crypto/kdf.worker.ts` (`@noble/hashes`, Web Worker) | ✅ |
| **Key-Manager** (Schlüssel nur im RAM, nicht extrahierbar, Epoche gegen veraltete Operationen) | `services/vault/keyManager.ts` | ✅ |
| **Automatische Sperre** (5 min Inaktivität, Prüfung alle 10 s und bei Rückkehr in den Vordergrund) und manuelle Sperre | `keyManager.ts`, `SidebarNav.vue`, `SettingsView.vue` | ✅ |
| **Sperre gegen Umgehung** (keine Tresoransicht und keine Tresoranfrage ohne gültige `KeySession`, auch nicht über Seitenleiste, direkte URL, Zurück/Vor oder eine Wiederherstellung aus dem Back/Forward-Cache) | `AppLayout.vue`, `encryptedVaultRepository.ts`, `keyManager.ts` | ✅ |
| **Manipulationserkennung** (GCM-Tag; veränderte Einträge werden als nicht lesbar markiert, nichts wird überschrieben) | `encryptedVaultRepository.ts` | ✅ |
| **Revisionen gegen verlorene Änderungen** (409 bei veralteter Revision) | `api/vaults.py`, `api/entries.py`, `encryptedVaultRepository.ts` | ✅ |
| Speicherung verschlüsselter Schlüssel/Einträge | `database/schema.sql`, `db/models.py`, `api/keys.py`, `api/vaults.py`, `api/entries.py` | ✅ API speichert und liefert nur Chiffretext (Abschnitt 9) |
| Trennung Login-/Masterpasswort | Schema, `auth.py`-Docstring, UI-Hinweistexte | ✅ Konzept eingehalten; `UserOut` enthält keine Schlüsselfelder |
| **Login-Passwort-Hashing** (Argon2id, 64 MiB, NFKC-Normalisierung) | `core/security.py` → `hash_password`, `verify_password` | ✅ |
| Schutz vor Benutzer-Enumeration (Dummy-Hash, einheitliche Fehlermeldung, gleiche Antwortzeit) | `security.py` → `verify_dummy_password`, `auth.py` → `login` | ✅ |
| Begrenzung gleichzeitiger Hash-Operationen (RAM-Schutz auf dem Pi) | `security.py` → `_hash_slots` (`BoundedSemaphore`, Standard 4) | ✅ |
| **Session-Tokens** (32 Byte `secrets.token_urlsafe`, nur SHA-256-Hash in DB) | `security.py` → `generate_session_token`, `hash_session_token` | ✅ |
| Session-Ablauf (absolut 480 min, Inaktivität 30 min), serverseitiger Widerruf | `deps.py` → `authenticate`, `auth.py` → `logout` | ✅ |
| **Session-Cookie** (`HttpOnly`, `SameSite=Lax`, `Secure` per `COOKIE_SECURE`) | `deps.py` → `set_session_cookie` | ✅ (`Secure` nur bei `COOKIE_SECURE=true`, Standard `false`) |
| **CSRF-Schutz** (HMAC-SHA256 aus Session-Token, Header `X-CSRF-Token`, in `get_auth` für alle schreibenden Methoden) | `security.py` → `csrf_token_for`; `deps.py` → `_check_csrf`; Frontend `api.ts` | ✅ |
| Same-Origin-Prüfung für schreibende Requests (Origin vs. Host/CORS-Liste) | `deps.py` → `verify_same_origin`, global in `main.py` | ✅ |
| **Rate-Limiting** (Login 5/min je IP, Registrierung 3/5 min je IP) | `rate_limit.py`, `auth.py` | ✅ (nur im RAM, ein Worker) |
| **Brute-Force-Bremse ohne Aussperr-DoS** (je Client-IP + Benutzername, nie je Konto; `locked_until` nur manuell) | `auth.py` → `_failure_key`, `login` | ✅ |
| Client-IP-Ermittlung hinter Apache (letzter `X-Forwarded-For`-Eintrag; IPv6 → /64) | `auth.py` → `_client_ip`, `_rate_limit_ip` | ✅ |
| Eingabevalidierung (Strict-Schemas, `extra="forbid"`, Längen, Steuerzeichen, E-Mail; Tresor-API: kanonisches base64url, UUIDv4, strikte Zahlentypen) | `schemas/auth.py`, `schemas/vault.py` | ✅ |
| Fehlerbehandlung ohne Datenleck (422 ohne Eingabewerte, 500 generisch) | `main.py` Exception-Handler | ✅ |
| Host-Header-Validierung | `main.py` → `TrustedHostMiddleware`, `ALLOWED_HOSTS` | ✅ |
| Request-Größenlimit (1 MB Backend, 10 MB Apache) | `middleware.py`, `apache.conf` (`LimitRequestBody`) | ✅ |
| Sicherheitsheader API (`nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Cache-Control: no-store` unter `/api/`, auch bei Fehlerantworten) | `middleware.py` → `SecurityHeadersMiddleware` (äußerste Middleware), `main.py` (500-Handler) | ✅ |
| Sicherheitsheader/CSP Webserver (CSP ohne `unsafe-inline`, HSTS bei TLS, COOP/CORP, Permissions-Policy) | `frontend/apache.conf` | ✅ |
| **TLS 1.2/1.3**, starke Cipher-Suites, Session-Tickets aus, HTTP→HTTPS-Redirect | `apache.conf` (aktiv, sobald Zertifikat in `ssl/` liegt), `compose.yaml` (Mount `./ssl`) | ✅ (ohne Zertifikat läuft nur HTTP) |
| TRACE deaktiviert, Server-Version verborgen, kein Directory-Listing | `apache.conf` | ✅ |
| Least-Privilege-DB-Benutzer (kein DDL) | `database/privileges.sh` | ✅ |
| DB-Passwort aus Datei (Docker Secrets) | `config.py` → `resolved_db_password` | ✅ |
| Container-Härtung (`no-new-privileges`, `cap_drop: ALL`, `read_only`, `tmpfs noexec`, Limits, Nicht-Root-Backend) | `compose.yaml`, `backend/Dockerfile` | ✅ |
| Verifizierte Backups (SHA-256, Vollständigkeitsprüfung, `umask 077`, Pre-Restore-Sicherung) | `scripts/backup.sh`, `scripts/restore.sh` | ✅ |
| Kryptografisch sichere Passwortgenerierung (Browser) | `services/passwordGenerator.ts` | ✅ (`crypto.getRandomValues`, unverzerrt) |
| XSS-Härtung im Frontend (kein `v-html`, nur `http(s)`-Links, CSP) | `utils/url.ts`, `EntryDetail.vue`, `apache.conf` | ✅ |
| Keine sensiblen Daten im Browser-Speicher (CSRF-Token nur im RAM; localStorage nur für Theme/Sidebar) | `api.ts`, `preferences.ts` | ✅ |
| Secure-Context-Behandlung (Clipboard-API) | `services/clipboard.ts` | ✅ (Fehlermeldung statt Absturz) |

### 3.4 Was die Sicherheit **nicht** abdeckt

Die Verschlüsselung schützt Tresorinhalte gegenüber Server, Datenbank und Backups. Sie schützt **nicht** gegen:

- **Manipulierten Server:** Wer den Pi kontrolliert, kann veränderten JavaScript-Code ausliefern, der das Masterpasswort
  abgreift. Das gilt für jede Web-App ohne signierte Clients.
- **Kompromittiertes Endgerät:** Schadsoftware, Browser-Erweiterungen mit Seitenzugriff oder Keylogger sehen Masterpasswort
  und entschlüsselte Daten.
- **Arbeitsspeicher:** Entschlüsselte Inhalte liegen bis zur Sperre im Speicher des Tabs. JavaScript kann Strings nicht
  gezielt löschen; beim Sperren werden nur die Verweise entfernt.
- **Offline-Raten:** Wer Datenbank oder Backup besitzt, kann das Masterpasswort offline raten. Argon2id verlangsamt das,
  ein schwaches Masterpasswort bleibt angreifbar.
- **Zwischenablage:** Kopierte Passwörter bleiben dort, bis etwas anderes kopiert wird.
- **Metadaten:** Der Server sieht Benutzername, Hash des Login-Passworts, Anzahl der Tresore und Einträge, Zuordnung
  Eintrag→Tresor, ungefähre Größe jedes Eintrags, Zeitstempel, Revisionen, KDF-Parameter und Salt. Nicht sichtbar sind
  Namen, Benutzernamen, Passwörter, URLs, Notizen, Favoriten, Tresornamen und -beschreibungen.
- **Transport ohne HTTPS:** Über HTTP sind Session-Cookie und Login-Passwort im Netz lesbar, und Web Crypto
  (`crypto.subtle`) fehlt außerhalb sicherer Kontexte. Produktiv wird deshalb nur über HTTPS (Tailscale Serve) gearbeitet.
- **Kein externes Audit:** Schulprojekt; Kryptografie nur aus Standardbausteinen (Web Crypto, `@noble/hashes`).
- Der Rate-Limiter ist prozesslokal (siehe Abschnitt 8).

---

## 4. Datenflüsse

### 4.1 Registrierung

1. `RegisterView.vue` validiert clientseitig (gleiche Regeln wie das Backend) und ruft `register()` aus `services/auth.ts`.
2. `auth.ts` → `api.post('/api/auth/register', payload)` (`api.ts`, kein CSRF-Token nötig: noch keine Session).
3. Apache leitet `/api/...` an `backend:8000` weiter und setzt `X-Forwarded-Proto/-Port`.
4. FastAPI: Middleware-Kette (siehe 5.4, `main.py`), globale Abhängigkeit `verify_same_origin`, dann `auth.register`.
5. `RegisterIn` validiert (Strict, Längen, E-Mail normalisiert), Rate-Limit je IP, `hash_password` (Argon2id),
   `INSERT` in `users`. Doppelte Daten ergeben 409 mit bewusst unspezifischer Meldung.
6. Antwort 201 mit `UserOut`; das Frontend leitet auf `/login?registered=1`.

### 4.2 Anmeldung

1. `LoginView.vue` → `login(identifier, password)` → `POST /api/auth/login`.
2. `auth.login`: IP-Limit (5/min) → Fehlversuchsbremse (IP + Benutzer) → Benutzer-Lookup (Benutzername **oder** E-Mail) →
   `verify_password` bzw. `verify_dummy_password` → Kontostatus (`user_can_login`) → Zähler zurücksetzen →
   alte Session des Browsers und abgelaufene Sessions löschen → neue Session mit `token_hash` anlegen.
3. Antwort: Cookie `pivault_session` (HttpOnly) und im Body `user` + `csrf_token`.
4. `auth.ts` speichert **nur im Arbeitsspeicher**: `authState.user` und per `setCsrfToken` das CSRF-Token (`api.ts`).
5. `LoginView` leitet auf das (validierte, nur interne) `redirect`-Ziel oder `/`.

### 4.3 Geschützter Request (Beispiel `GET /api/auth/me`, ebenso alle Tresor-Endpunkte)

1. Browser sendet automatisch das Cookie. Bei schreibenden Methoden zusätzlich `X-CSRF-Token` (`api.ts`).
2. `Depends(get_auth)` → `authenticate`: Cookie lesen → `token_hash` berechnen → Session samt User laden →
   absolutes Ablaufdatum und Inaktivitäts-Timeout prüfen (abgelaufen = Zeile löschen, 401 + Cookie löschen) →
   `user_can_login` → bei schreibenden Methoden `_check_csrf` → `last_activity` höchstens einmal pro Minute schreiben.
3. Bei 401 auf einem Endpunkt außerhalb von `/api/auth/` ruft `api.ts` den `unauthorizedHandler` (`main.ts`): lokalen
   Zustand verwerfen und zu `/login?redirect=…` navigieren.

### 4.4 Abmeldung

`SidebarNav.vue` ruft zuerst `keyManager.reset()` (Schlüssel verwerfen, Tresordaten leeren), dann `logout()` →
`POST /api/auth/logout` (mit CSRF) → Session-Zeile wird gelöscht, Cookie entfernt. `auth.ts` verwirft den lokalen Zustand
in jedem Fall (`finally`). Zusätzlich beobachtet der Key-Manager `authState.user`: wird er `null` oder wechselt die
Benutzer-ID, werden Schlüssel und Daten ebenfalls verworfen.

### 4.5 Masterpasswort einrichten und entsperren

Nach der Anmeldung lädt der Key-Manager `GET /api/key-bundle`. Fehlt das Paket (`setup-required`), zeigt `VaultGate` die
Einrichtung: zufälliges Salt und zufälliger Vault Key → Argon2id im Worker → KEK → Vault Key mit AES-256-GCM verpacken →
`POST /api/key-bundle` (Salt, KDF-Parameter, verpackter Schlüssel, Nonce, Tag; **nie das Masterpasswort**). Antwortet der
Server mit 409 (parallele Einrichtung in einem anderen Tab), lädt der Key-Manager das gespeicherte Paket und entsperrt
damit; nichts wird überschrieben. Beim Entsperren läuft derselbe Weg rückwärts: Paket laden → KEK ableiten → Vault Key
entpacken. Ein falsches Masterpasswort scheitert am GCM-Tag. Neuladen der Seite verwirft den Schlüssel; danach ist erneut
das Masterpasswort nötig.

### 4.6 Eintrag speichern

Formular → `useVault.createEntry` → `keyManager.session()` (wirft `VaultLockedError`, wenn nicht entsperrt) →
`EncryptedVaultRepository.createEntry`: Sitzung prüfen, Eintrag als JSON (inkl. Favoriten-Status) → neue UUID (`generateUuid`) → AES-256-GCM mit dem im RAM gehaltenen Vault Key
(frische 12-Byte-Nonce, AAD nach Abschnitt 10) → `POST /api/vaults/{vault_id}/entries` mit `id`, `format_version`, `encrypted_data`, `nonce`, `auth_tag` → Backend
prüft Besitz, Limits und Längen und speichert Binärdaten. Nach jedem asynchronen Schritt prüft das Repository erneut, dass
die Sitzung noch gilt; wurde zwischendurch gesperrt, wird das Ergebnis verworfen. Beim Laden läuft der Weg umgekehrt im
Browser (`GET /api/entries`, seitenweise).

---

## 5. Dateien im Detail

Schreibweise: **Imports** = was die Datei selbst einbindet; **Genutzt von** = wer sie einbindet oder ausführt.

### 5.1 Wurzelverzeichnis

#### `compose.yaml`
Definiert die drei Dienste, zwei Netze und das Volume `pivault_db_data` (Projektname `pivault`).

| Dienst | Image/Build | Ports | Netze | Besonderheiten |
|---|---|---|---|---|
| `frontend` | `./frontend` (Apache) | `${WEB_PORT:-8080}:80`, `${WEB_SSL_PORT:-8443}:443` | `frontend-net` | Mount `./ssl` → `/usr/local/apache2/conf/ssl` (read-only); `WEB_SSL_PORT` als Umgebungsvariable für den HTTPS-Redirect; wartet auf gesunden Backend-Container |
| `backend` | `./backend` (FastAPI) | `expose: 8000` (nicht veröffentlicht) | `frontend-net`, `backend-net` | Konfiguration aus `.env`; wartet auf gesunde Datenbank |
| `database` | `mariadb:11.4` | keine | nur `backend-net` | mountet `schema.sql` (als `01-schema.sql`) und `privileges.sh` (als `02-privileges.sh`) nach `/docker-entrypoint-initdb.d/` |

Härtung (für alle Dienste): `security_opt: no-new-privileges`, `cap_drop: ALL` mit gezielten `cap_add`
(Frontend: `NET_BIND_SERVICE`, `SETUID`, `SETGID`, `DAC_READ_SEARCH` für den privaten TLS-Schlüssel mit Rechten 0600;
Datenbank: `SETUID`, `SETGID`, `DAC_OVERRIDE`), Ressourcenlimits (`mem_limit`/`cpus`), `json-file`-Logrotation
(10 MB × 3), `restart: unless-stopped`. Frontend und Backend laufen `read_only: true` mit `tmpfs` für `/tmp` (und
Apache-Logs). Healthchecks: Frontend ruft `/api/health` über Apache ab, Backend ruft den Health-Endpunkt direkt ab,
Datenbank nutzt `healthcheck.sh`.
**Zusammenhang:** liest Variablen aus der Root-`.env` (Vorlage `.env.example`); baut `frontend/Dockerfile` und
`backend/Dockerfile`; bindet `database/schema.sql`, `database/privileges.sh` und `ssl/` ein.

#### `.env.example`
Vorlage für die (nicht versionierte) `.env`: `WEB_PORT`, `WEB_SSL_PORT`, `ALLOWED_HOSTS`, `CORS_ORIGINS`, `DOCS_ENABLED`,
`COOKIE_SECURE`, `SESSION_LIFETIME_MINUTES`, `SESSION_IDLE_TIMEOUT_MINUTES`, `RATE_LIMIT_ENABLED`, `MARIADB_*`,
optional `DB_PASSWORD_FILE`. Die Werte gelangen über `compose.yaml` als Umgebungsvariablen in die Container; im Backend
liest sie `app/core/config.py`. **Genutzt von:** `compose.yaml`. Enthält nur Platzhalter (`BITTE_AENDERN`).

#### `.gitignore`
Standard-Python-/Node-Ignore plus `.env`, `.env.*`, Zertifikate usw. Verhindert, dass Zugangsdaten ins Repository
gelangen.

#### `README.md`
Projektbeschreibung, Start-Anleitung, Migrationsablauf, Konfigurationstabelle, Produktivbetrieb mit den Overlays aus
`infra/`, Sicherheitsgrenzen und offene Punkte (Stand 22.12.2026).

#### `CLAUDE.md`
Entwicklungsregeln für das Projekt (Stack, Docker-Pflicht, Zero-Knowledge, keine Git-Aktionen durch den Assistenten,
Planungsdokumente nur auf Auftrag ändern). Kein Laufzeitbestandteil.

#### `ssl/.gitkeep`
Platzhalter, damit das Verzeichnis `ssl/` existiert. Hier legt man `fullchain.pem` und `privkey.pem` ab; sobald beide
vorhanden sind, aktiviert `apache.conf` HTTPS. **Genutzt von:** `compose.yaml` (Mount).

#### `docs/`
Planungsdokumente (`PiVault_API-Planung.docx`, `…-Programmiersprache_auswählen.docx`, `PiVault-ER-Modell.pdf`,
`PiVault_sicherheitskonzept_entwickeln.docx`, `PiVault_verschluesselungs-konzept_entwickeln.docx`). Laut `CLAUDE.md`
nur auf ausdrücklichen Auftrag zu ändern; sie sind nicht Teil dieser Dateidokumentation. Außerdem:
`docs/Infrastruktur-Abnahme.md` (Betriebs- und Abnahmebericht der Infrastruktur, Cutover- und Rollback-Ablauf),
`docs/key-manager-spezifikation.md` (Spezifikation des Key-Managers mit Umsetzungsvermerk) und
`docs/KAN-47-Testplan.md` (Testplan für den Verschlüsselungsnachweis auf dem Pi).

#### `infra/` (Produktivbetrieb auf dem Pi, KAN-36/KAN-41)
| Datei | Aufgabe |
|---|---|
| `infra/compose.tailnet.yaml` | Overlay für HTTPS über Tailscale Serve: Apache nur auf `127.0.0.1:8080`, kein `ssl/`-Mount, keine Lesecapability für private Schlüssel; Backend mit `COOKIE_SECURE=true`, `ALLOWED_HOSTS`/`CORS_ORIGINS` für `${TAILNET_FQDN}` |
| `infra/tailnet.conf` | Apache-Zusatzkonfiguration für den Tailnet-Betrieb: HSTS, `no-store` für `/api`, Revalidierung für `index.html`, lange Cachezeit für versionierte JS/CSS-Dateien |
| `infra/compose.encrypted.yaml` | Overlay für MariaDB-Verschlüsselung at Rest: externes Volume `${PIVAULT_ENCRYPTED_VOLUME}`, Schlüsseldatei `${PIVAULT_DB_KEY}` nur lesend nach `/run/keys/mariadb.keys` (kein automatisch angelegter Ersatzpfad) |
| `infra/encryption.cnf` | MariaDB-Konfiguration: File-Key-Management-Plugin verpflichtend, Verschlüsselung von InnoDB-Tabellen (`FORCE`), Redo-Log, temporären Tabellen und Dateien, Aria und Binlog |
| `infra/compose.lab.yaml` | Eigenständiges Labor-Compose für `scripts/test-encrypted-restore.sh` |

Kombiniert: `COMPOSE_FILE=compose.yaml:infra/compose.encrypted.yaml:infra/compose.tailnet.yaml`. Diese Variable muss
auch für Backups und Wartungsbefehle gesetzt sein, sonst bindet Compose die alte Datenbank ein. Liegt die
Schlüsseldatei auf demselben Medium wie die Daten, schützt die Datenbankverschlüsselung nur eingeschränkt gegen
Datenträgerdiebstahl. Ablauf und Schlüsselablage: `docs/Infrastruktur-Abnahme.md`.

---

### 5.2 `database/`

#### `database/schema.sql`
Maßgebliche Quelle für das Schema (MariaDB, InnoDB, `utf8mb4`). Wird beim **ersten** Start eines leeren Volumes
automatisch ausgeführt. Vier Tabellen:

| Tabelle | Zweck | Wichtige Spalten / Constraints |
|---|---|---|
| `users` | Konten | `username` (UNIQUE), `email` (UNIQUE), `password_hash` (Argon2id), Schlüsselfelder `master_kdf_salt` (16–32 B), `master_kdf_params` (JSON mit `v`), `encrypted_vault_key` (32 B), `vault_key_nonce` (12 B), `vault_key_tag` (16 B) – alle `NULL` oder alle gesetzt; `account_status`, `locked_until`, `email_verified_at`, `last_login_at` |
| `vaults` | Tresore je Benutzer | `PK_Vault_ID` `BINARY(16)` (UUIDv4 vom Client), `format_version`, `revision`, `FK_user_id` (CASCADE), `encrypted_name` + `name_nonce` (12) + `name_tag` (16), optional `encrypted_description` + Nonce/Tag (alle gemeinsam oder alle `NULL`) |
| `vault_entries` | Einträge je Tresor | `PK_VaultEntry_ID` und `FK_vault_id` `BINARY(16)` (CASCADE), `format_version`, `revision`, `encrypted_data` (MEDIUMBLOB), `nonce` (12), `auth_tag` (16); `is_favorite` muss `NULL` bleiben (`CHECK`), `sort_order`, `last_accessed_at`, `deleted_at` sind reserviert und ungenutzt |
| `sessions` | Serverseitige Sitzungen | `token_hash` (32 B, UNIQUE, SHA-256), `ip_address`, `user_agent`, `created_at`, `expires_at` (> `created_at`), `last_activity`; Indizes auf `FK_user_id`, `last_activity`, `expires_at` |

Alle Längen werden per `CHECK` erzwungen. Die Datei enthält ausführliche Kommentare zum Key-Wrapping.
**Zusammenhang:** `backend/app/db/models.py` muss dazu passen (Spaltennamen, Typen, Constraints; die Namenskonvention in
`db/base.py` erzeugt dieselben Constraint-Namen). Eingebunden von `compose.yaml`; von `backend/tests/conftest.py`
implizit vorausgesetzt (Testdatenbank `pivault_test`). Neuinstallationen bekommen `users.locked_until` direkt aus
dieser Datei; für bestehende Datenbanken siehe die Anmerkung bei der Migration 001.

#### `database/migrations/001_auth_keys_sessions.sql`
Änderungsskript für **bestehende** Datenbanken (kein Alembic). Idempotent (`IF NOT EXISTS`/`IF EXISTS`), löscht keine
Tabellen: ergänzt die fünf Schlüsselfelder in `users`, zusätzliche Constraints für `vaults`/`vault_entries`, in
`sessions` die Spalten `token_hash`, `created_at`, `expires_at` (alte Zeilen bekommen einen zufälligen Hash und gelten
sofort als abgelaufen) und entfernt die unbenutzte Klartext-Spalte `payload`. Ausführung und Backup-Hinweis stehen im
Kopfkommentar und in der `README.md`. **Hinweis:** Die Spalte `users.locked_until` kommt in dieser Migration **nicht** vor. Das Backend liest sie bei jeder
Anmeldung (`User`-Modell). Ob der Ausgangsstand einer bestehenden Datenbank sie schon hatte, lässt sich aus dem Repo nicht
ableiten. Prüfen mit
`docker compose exec -T database sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" -e "SHOW COLUMNS FROM users LIKE '"'"'locked_until'"'"'"'`
(leere Ausgabe = Spalte fehlt, Migration ergänzen; siehe Abschnitt 8).

#### `database/migrations/002_uuid_ids_revision.sql`
Änderungsskript für bestehende Datenbanken (KAN-39): UUID-IDs (`BINARY(16)`), `format_version`, `revision`, `CHECK`s. Prüft vorab, dass keine Daten betroffen sind, und bricht sonst ohne Änderung ab; wiederholbar. Ausführlich in Abschnitt 11.
Test: `database/tests/test_migration_002.sh` (Basisschema: `database/tests/fixtures/schema_001.sql`).

#### `database/privileges.sh`
Shell-Skript, das beim Initialisieren (nach `01-schema.sql`) dem Anwendungsbenutzer alle Rechte entzieht und nur
`SELECT, INSERT, UPDATE, DELETE` auf die Anwendungsdatenbank gewährt (kein `CREATE`/`ALTER`/`DROP`). Nutzt die
`MARIADB_*`-Umgebungsvariablen des Containers; das Root-Passwort geht über `MYSQL_PWD`, nicht über die Kommandozeile.
Für bestehende Datenbanken einmalig per `docker compose exec database sh /docker-entrypoint-initdb.d/02-privileges.sh`.
**Folge:** Schemaänderungen müssen als `root` laufen (so wie die Migration), nicht über die App.

---

### 5.3 `scripts/`

#### `scripts/backup.sh`
Konsistentes Datenbank-Backup: `docker compose exec -T database … mariadb-dump --single-transaction --quick` →
`gzip -9` in eine `.partial`-Datei → Prüfung (gzip-Integrität und Abschlusszeile `-- Dump completed`) → erst dann
Umbenennung → SHA-256-Datei (`<datei>.sha256`, Dateiname ohne Pfad) → Rotation (älter als 14 Tage, mindestens 3 bleiben).
`umask 077`, Verzeichnis `700`, Passwort nur über `MYSQL_PWD` im Container. `trap` entfernt unvollständige Dateien.
**Aufruf:** `bash scripts/backup.sh [zielverzeichnis]` (Standard `./backups`). **Genutzt von:** manuell und von
`restore.sh` (Pre-Restore-Sicherung).

#### `scripts/restore.sh`
Stellt ein Backup wieder her. Ablauf: (1) SHA-256 der Datei gegen die `.sha256`-Datei prüfen (ohne Prüfsumme nur mit
`ALLOW_UNVERIFIED=1`), (2) gzip-Integrität und Abschlusszeile prüfen, **bevor** die Datenbank angefasst wird,
(3) Sicherheitsabfrage („JA“), (4) Sicherung des aktuellen Stands über `backup.sh` nach `./backups/pre-restore`
(Abbruch, falls das scheitert), (5) Einspielen per `gunzip | docker compose exec -T database mariadb`. Warnt, wenn das
Backend noch läuft. **Imports/Abhängigkeiten:** ruft `scripts/backup.sh` auf; benötigt `docker compose` und die
Container-Umgebungsvariablen `MARIADB_DATABASE`, `MARIADB_ROOT_PASSWORD`.
**Wichtig:** Ein Restore ersetzt alle Tabellen inkl. Struktur. Vorher Backend und Frontend stoppen.

#### `scripts/test-encrypted-restore.sh`
Labortest für KAN-41 mit ausschließlich synthetischen Daten: startet `infra/compose.lab.yaml` mit eigenem
Zufallsschlüssel (privates Verzeichnis, `umask 077`), prüft die Verschlüsselung der Tablespaces, einen Neustart, ein
Backup über `backup.sh` samt SHA-256 und vergleicht nach dem Import in eine frische Datenbank vollständige
Schema-/Datendumps. Das Labor wird am Ende gestoppt, sein Volume bleibt bestehen.

Alle drei Skripte arbeiten über `docker compose` und übernehmen damit `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` und
`COMPOSE_ENV_FILES` aus der Umgebung.

---

### 5.4 `backend/`

#### Build- und Konfigurationsdateien

| Datei | Inhalt |
|---|---|
| `backend/Dockerfile` | `python:3.13-slim`, installiert `requirements.txt`, kopiert `app/`, legt Systembenutzer `pivault` an und startet als dieser `uvicorn app.main:app` auf `0.0.0.0:8000`. `PYTHONDONTWRITEBYTECODE=1` (wichtig wegen `read_only`-Dateisystem) |
| `backend/.dockerignore` | schließt `.venv`, `__pycache__`, `*.pyc`, `.env` aus dem Build-Kontext aus |
| `backend/requirements.txt` | `fastapi`, `pydantic-settings`, `PyMySQL`, `SQLAlchemy`, `uvicorn[standard]`, `argon2-cffi`, `email-validator` (alles exakt gepinnt) |
| `backend/requirements-dev.txt` | bindet `requirements.txt` ein, ergänzt `pytest`, `httpx` (TestClient) |
| `backend/pytest.ini` | `testpaths = tests`, `pythonpath = .` (damit `import app…` funktioniert) |

#### `backend/app/main.py` – Einstiegspunkt
Erzeugt die FastAPI-Instanz und verdrahtet alles.

- **Imports:** `app.api.auth`, `app.api.health` (Router), `app.api.deps.verify_same_origin`, `app.core.config.settings`,
  `app.core.middleware` (beide Middlewares), Starlette `TrustedHostMiddleware`, FastAPI `CORSMiddleware`.
- `docs_url`/`redoc_url`/`openapi_url` nur bei `DOCS_ENABLED=true`; `debug=False`.
- **Globale Abhängigkeit** `verify_same_origin` für alle Routen.
- **Middleware-Reihenfolge:** Im Code stehen sie in der Reihenfolge 1–4 (SecurityHeaders, ContentSizeLimit,
  TrustedHost, CORS). Starlette stapelt zuletzt hinzugefügte Middleware nach außen, die tatsächliche **Ausführung eines
  Requests** ist daher: CORS → TrustedHost → ContentSizeLimit → SecurityHeaders → Anwendung.
- **Exception-Handler:** `RequestValidationError` → 422 mit `[{field, message}]` **ohne** die eingegebenen Werte
  (kein Passwort in der Antwort); `Exception` → 500 `"Interner Serverfehler."` ohne Stack-Trace (Details nur im Log).
- **Router:** `health` und `auth`, jeweils mit Präfix `/api`.
- **Genutzt von:** Uvicorn (`app.main:app`) und `tests/conftest.py`.

#### `backend/app/core/config.py`
`Settings` (Pydantic-Settings) liest Umgebungsvariablen bzw. `backend/.env`; Singleton `settings`.
Felder: `cors_origins`, DB (`db_host/port/name/user/password/password_file`), `cookie_secure`,
`session_lifetime_minutes` (480), `session_idle_timeout_minutes` (30), `docs_enabled`, `allowed_hosts`,
`rate_limit_enabled`, `rate_limit_login_per_minute` (5), `rate_limit_register_per_5_minutes` (3), `max_failed_logins` (5),
`account_lockout_minutes` (15, Fenster der Fehlversuchsbremse), `max_concurrent_password_hashes` (4),
`max_request_body_bytes` (1 MiB), `max_vaults_per_user` (100), `max_entries_per_user` (10 000), `entries_page_default` (100), `entries_page_max_bytes` (4 MiB). Properties: `resolved_db_password` (Datei hat Vorrang, z. B. Docker Secret),
`cors_origin_list`, `allowed_host_list`.
**Imports:** `pydantic_settings`, `pathlib`. **Genutzt von:** `main.py`, `security.py`, `deps.py`, `auth.py`, `session.py`.

#### `backend/app/core/security.py` – Kryptografie des Backends
Siehe Abschnitt 3. Bestandteile: `_hasher = PasswordHasher()` (argon2-cffi, Argon2id, Standardparameter 64 MiB),
`_hash_slots` (BoundedSemaphore gegen RAM-Erschöpfung), `utcnow()` (naives UTC passend zu `DATETIME`),
`_normalize` (NFKC), `hash_password`, `verify_password`, `verify_dummy_password` (+ gecachter `_dummy_hash`),
`generate_session_token`, `hash_session_token` (SHA-256, 32 Byte), `csrf_token_for` (HMAC-SHA256, Schlüssel =
Session-Token, Nachricht `pivault-csrf-v1`), `tokens_equal` (`hmac.compare_digest`).
**Imports:** `hashlib`, `hmac`, `secrets`, `threading`, `unicodedata`, `argon2`, `app.core.config.settings`.
**Genutzt von:** `api/auth.py`, `api/deps.py`. Das **Masterpasswort kommt hier nicht vor.**

#### `backend/app/core/middleware.py`
- `ContentSizeLimitMiddleware(app, max_bytes)`: prüft `Content-Length` und zählt gestreamte Chunks; Überschreitung →
  sofort 413 (JSON), danach werden weitere Antworten der App verworfen (`guarded_send`), damit FastAPI nicht ein 400 daraus macht.
- `SecurityHeadersMiddleware`: ergänzt `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: same-origin` und für alle Pfade unter `/api/` `Cache-Control: no-store`, falls nicht schon gesetzt. Sie ist seit KAN-39 die
  **äußerste** eigene Middleware (auch 413, Host-Fehler und CORS tragen die Header); den 500-Handler in `main.py` setzt die Header selbst.
- **Imports:** `json`, Starlette-Typen. **Genutzt von:** `main.py`. (Apache entfernt diese drei Header für `/api`, setzt sie
  selbst und verhindert so Doppelungen.)

#### `backend/app/core/rate_limit.py`
Thread-sicherer Sliding-Window-Limiter im Arbeitsspeicher (`threading.Lock`, `deque` je Schlüssel).
Methoden: `check_rate_limit(key, max, window)` (zählt und prüft, liefert `(erlaubt, retry_after)`),
`is_blocked` (prüft ohne zu zählen), `record_event`, `clear`, `size`, `reset`; automatische Bereinigung alle 256 Aufrufe
(`PRUNE_EVERY`). Globales Singleton `rate_limiter`. Injizierbare `clock` macht ihn testbar.
**Genutzt von:** `api/auth.py`, Tests. **Grenze:** Zähler gehen bei Neustart verloren und sind pro Worker getrennt
(Docstring erklärt das; Standard-Deployment hat einen Worker).

#### `backend/app/api/auth.py`
Router `/api/auth` (alle Antworten `Cache-Control: no-store` über `Depends(no_store)`).

| Endpunkt | Zugriff | Ablauf |
|---|---|---|
| `POST /register` (201) | offen | IP-Rate-Limit → `User` mit `hash_password` anlegen → bei `IntegrityError 1062` 409 ohne Hinweis auf das betroffene Feld |
| `POST /login` | offen | siehe 4.2; antwortet 401 einheitlich, 429 (mit `Retry-After`), 403 bei gesperrtem Konto |
| `GET /me` | Session | liefert `user` und neues `csrf_token` (aus dem Session-Token berechnet) |
| `POST /logout` (204) | Session + CSRF | löscht die Session; ohne gültige Session wird nur das Cookie entfernt |

Hilfsfunktionen: `_user_out`, `_client_ip` (letzter `X-Forwarded-For`-Eintrag, den Apache anhängt; links davon stehende
Einträge sind client-kontrolliert und werden ignoriert), `_rate_limit_ip` (IPv6 → /64, IPv4-mapped → IPv4),
`_failure_key` (SHA-256 des Benutzernamens/E-Mail, IP-gebunden).
**Imports:** `app.api.deps` (Cookie-/Auth-Helfer), `app.core.config`, `app.core.rate_limit`, `app.core.security`,
`app.db.models` (`User`, `Session as UserSession`), `app.db.session.get_db`, `app.schemas.auth`, SQLAlchemy.
**Genutzt von:** `main.py`.

#### `backend/app/api/deps.py`
Gemeinsame Abhängigkeiten, **der Kern der Zugangskontrolle**: Konstanten `COOKIE_NAME = "pivault_session"`,
`CSRF_HEADER`, `SAFE_METHODS`; `AuthContext` (User, Session, rohes Token); `set_session_cookie`/`clear_session_cookie`
(`HttpOnly`, `SameSite=Lax`, `Secure` per Konfiguration); `user_can_login` (aktiv und nicht gesperrt);
`verify_same_origin`; `_check_csrf`; `authenticate`; `get_auth`; `no_store`.
**Wichtig für künftige Routen:** `get_auth` prüft bei `POST/PUT/PATCH/DELETE` automatisch das CSRF-Token.
**Imports:** `app.core.config`, `app.core.security`, `app.db.models`, `app.db.session.get_db`, SQLAlchemy `joinedload`.
**Genutzt von:** `auth.py`, `main.py`, `tests/conftest.py`.

#### `backend/app/api/health.py`
`GET /api/health`: `SELECT 1` gegen die Datenbank; 200 `{"status":"ok","database":"ok"}` oder 503
`{"status":"error","database":"unavailable"}` (Fehlerdetails nur im Log). **Imports:** `app.db.session.get_engine`.
**Genutzt von:** `main.py`, Docker-Healthchecks, `SettingsView.vue` (über `getHealth`).

#### `backend/app/schemas/auth.py`
Pydantic-Modelle. Basisklasse `_Strict` (`extra="forbid"`).
- `RegisterIn`: Benutzername `^[A-Za-z0-9][A-Za-z0-9._-]{2,49}$`, Namen 1–100 Zeichen ohne Steuerzeichen,
  E-Mail (≤254, `email-validator`, normalisiert/kleingeschrieben), Passwort 12–128 Zeichen ohne Steuerzeichen.
- `LoginIn`: `identifier` (1–255), `password` (1–128).
- `UserOut`: `id`, `username`, `first_name`, `last_name`, `email`, `email_verified` – **ohne** Hash und Schlüsselfelder.
- `LoginOut`/`MeOut`: `user` + `csrf_token`.
**Hinweis:** Die Regeln spiegeln `RegisterView.vue` (dort nur für schnelles Feedback; verbindlich ist das Backend).

#### `backend/app/db/base.py`
`Base` (SQLAlchemy `DeclarativeBase`) mit fester `NAMING_CONVENTION` (`ix_`, `uq_`, `ck_`, `fk_`, `pk_`), passend zu den
Namen in `schema.sql`. **Genutzt von:** `models.py`.

#### `backend/app/db/session.py`
`get_engine()` (`lru_cache`, **lazy**: beim Import keine Verbindung, Backend startet auch ohne DB):
`mysql+pymysql`, `utf8mb4`, `pool_pre_ping`, `pool_size=5`, `max_overflow=10`, `pool_recycle=1800`,
`hide_parameters=True` (keine Werte in Fehlermeldungen), `connect_timeout=3`. `get_db()` ist die FastAPI-Dependency
(Session pro Request, `autoflush=False`, im `finally` geschlossen).
**Imports:** `app.core.config`. **Genutzt von:** `deps.py`, `auth.py`, `health.py`, Tests.

#### `backend/app/db/models.py`
ORM-Modelle `User`, `Vault`, `VaultEntry`, `Session` (Namenskollision mit `sqlalchemy.orm.Session` wird durch
`Session as UserSession` bei den Imports vermieden). Spiegeln `schema.sql` einschließlich `CheckConstraint`s;
Relationen mit `cascade="all, delete-orphan"` und `passive_deletes=True` (ON DELETE CASCADE der DB). Die
Schlüssel-/Tresorfelder sind abgebildet; seit KAN-39 nutzen `api/keys.py`, `api/vaults.py` und `api/entries.py` sie. `Vault.id`/`VaultEntry.id`/`vault_id` sind `BINARY(16)` (`bytes`), dazu `format_version` und `revision`.
**Imports:** `sqlalchemy` (+ MySQL-Dialekt `INTEGER`, `MEDIUMBLOB`), `app.db.base.Base`.
**Genutzt von:** `deps.py`, `auth.py`.

#### `backend/app/__init__.py`, `api/__init__.py`, `core/__init__.py`, `db/__init__.py`, `schemas/__init__.py`, `tests/__init__.py`
Leere Paketmarkierungen.

#### Tresor-API (KAN-39)
`schemas/vault.py` (strenge Eingabe-/Ausgabemodelle, base64url- und UUID-Prüfung, KDF-Grenzen), `api/errors.py` (`ApiError` mit Code, `404`/`409`-Fabriken), `api/vault_common.py` (`begin_user_write`: Benutzersperre, Duplikaterkennung, Zeitformat),
`api/keys.py`, `api/vaults.py`, `api/entries.py` (Endpunkte, Abschnitt 9). In `main.py` registriert; `ApiError` hat einen eigenen Handler. Tests: `tests/test_key_bundle.py`, `test_vaults_api.py`, `test_entries_api.py`, `test_vault_security.py`, `test_vault_concurrency.py` mit Hilfen in `tests/vault_helpers.py` (Fixtures `user_a`, `user_b`, `user_no_bundle` in `conftest.py`).

#### `backend/tests/` – Tests (453 Testfälle, echte MariaDB)

Stand der letzten Ausführung (Entwicklungsrechner): `453 passed` (149 bestehende + 304 Tresor-API). Die Tabelle nennt nur die bestehenden Dateien (149 Testfälle); die Tresor-API-Dateien stehen im Absatz davor. Die Zahlen in der Spalte „Tests“ sind Testfunktionen im Code; parametrisierte Tests laufen mehrfach, deshalb ist die Summe der Testfälle höher (63+15+14+2 = 94 Funktionen). Ausführung siehe unten.

| Datei | Tests | Inhalt |
|---|---|---|
| `conftest.py` | – | Bricht ab, wenn die Datenbank nicht `pivault_test` heißt (Schutz vor Datenverlust). Fixtures `clean_db` (leert `users`, setzt Rate-Limiter zurück), `db` (Autocommit für Zeitmanipulation), `client`, `registered`, `logged_in`; Hilfsfunktion `user_payload`; registriert eine geschützte Testroute `/api/_test/protected` für alle Methoden |
| `test_auth.py` | 63 | `TestRegister`, `TestLogin`, `TestSession` (Ablauf/Inaktivität), `TestMe`, `TestLogout`, `TestCsrf`, `TestSecurityHelpers` |
| `test_lockout_dos.py` | 15 | Beweist: Fremde können Konten nicht sperren; Bremse gilt je (IP, Benutzername); IPv6-/64-Zusammenfassung; gefälschte `X-Forwarded-For`-Einträge werden ignoriert; Aufräumen ruhender Schlüssel |
| `test_security_hardening.py` | 14 | Rate-Limits, manuell gesperrtes Konto (403), 413 bei zu großem Body (auch gestreamt), generischer 500, Sicherheitsheader, deaktivierte Docs, Host-Validierung, DB-Passwort aus Datei, Begrenzung gleichzeitiger Argon2-Operationen |
| `test_health.py` | 2 | Health ok und 503 bei DB-Ausfall |

**Imports der Tests:** `app.main.app`, `app.api.deps`, `app.core.rate_limit`, `app.db.session`, `app.core.config`.

**Tests ausführen** (die Tests laufen nur gegen die Datenbank `pivault_test` und brechen sonst ab; die Datenbank im Compose-Setup ist von außen nicht erreichbar, daher eine eigene Wegwerf-DB):

```bash
# 1. Test-Datenbank starten (Schema aus database/schema.sql, eigener Container)
docker run -d --name pivault-test-db -p 127.0.0.1:33306:3306 \
  -e MARIADB_DATABASE=pivault_test -e MARIADB_USER=pivault_test \
  -e MARIADB_PASSWORD=testpass -e MARIADB_ROOT_PASSWORD=rootpass \
  -v "$PWD/database/schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" \
  mariadb:11.4

# 2. Tests in einem Python-3.13-Container ausführen (Code nur lesend eingebunden)
docker run --rm --network host -v "$PWD/backend:/srv:ro" -w /srv \
  -e PYTHONDONTWRITEBYTECODE=1 \
  -e DB_HOST=127.0.0.1 -e DB_PORT=33306 -e DB_NAME=pivault_test \
  -e DB_USER=pivault_test -e DB_PASSWORD=testpass \
  python:3.13-slim sh -c "pip install -q -r requirements-dev.txt && pytest -q -p no:cacheprovider"

# 3. Aufräumen (entfernt nur den Test-Container)
docker rm -f pivault-test-db
```

Zusätzlich der Migrationstest: `bash database/tests/test_migration_002.sh` (Abschnitt 11). Einzelne Tests: `pytest -q tests/test_auth.py` oder `pytest -q -k lockout`. Letzter Lauf auf dem Raspberry Pi 5: `149 passed in 30.37s`.

---

### 5.5 `frontend/` (Konfiguration)

| Datei | Inhalt und Zusammenhang |
|---|---|
| `frontend/Dockerfile` | Zweistufig. **Build:** `node:22-alpine`, `npm ci`, `npm run build` (= `vue-tsc --build` + `vite build`) erzeugt `dist/`. **Laufzeit:** `httpd:2.4-alpine`; kopiert `apache.conf` nach `conf/extra/pivault.conf`, aktiviert per `sed` die Module `proxy`, `proxy_http`, `rewrite`, `headers`, `ssl`, `socache_shmcb`, bindet die Konfiguration per `Include` ein und kopiert `dist/` nach `htdocs/`. Das gebaute Frontend ist damit **im Image** – nach Codeänderungen muss das Image neu gebaut werden (`docker compose up -d --build frontend`) |
| `frontend/apache.conf` | Siehe unten (Sicherheitskern des Webservers) |
| `frontend/package.json` | Abhängigkeiten `vue`, `vue-router`; Dev: `vite`, `@vitejs/plugin-vue`, `typescript`, `vue-tsc`, Typpakete. Skripte `dev`, `build`, `preview`, `type-check` (rufen die Tools über `node node_modules/…` auf). `engines: node ^22.18 \|\| >=24.12`. Keine UI- oder Krypto-Bibliothek |
| `frontend/package-lock.json` | exakte Versionen für `npm ci` |
| `frontend/vite.config.ts` | Plugin `vue()`, Alias `@` → `src/` (genutzt in allen `@/…`-Imports) |
| `frontend/tsconfig.json` | Projekt-Referenzen auf `tsconfig.node.json` und `tsconfig.app.json` |
| `frontend/tsconfig.app.json` | für `src/**`: `@vue/tsconfig/tsconfig.dom.json`, `noUncheckedIndexedAccess`, Pfad-Alias `@/*` |
| `frontend/tsconfig.node.json` | für `vite.config.ts` (Node 24, Bundler-Modus, `noEmit`) |
| `frontend/env.d.ts` | `/// <reference types="vite/client" />` (u. a. `import.meta.env`) |
| `frontend/index.html` | HTML-Gerüst: `lang="de"`, `<div id="app">`, lädt `/src/main.ts`; Meta `color-scheme` und `theme-color`. **Keine Inline-Skripte oder -Styles** (die CSP erlaubt sie nicht) |
| `frontend/public/favicon.ico` | Favicon |
| `frontend/.dockerignore`, `frontend/.gitignore` | schließen `node_modules`, `dist`, Logs, `.env*` aus |

#### `frontend/apache.conf` – Webserver-Sicherheit
- **Allgemein:** `ServerTokens Prod`, `ServerSignature Off`, `TraceEnable Off`, `LimitRequestBody 10485760` (10 MB).
- **Header für alle Antworten:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`,
  `Permissions-Policy` (Kamera, Mikrofon, Geolocation, Payment, USB aus), `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Resource-Policy: same-origin` und die **CSP:** `default-src 'none'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'self'; form-action 'self';
  frame-ancestors 'none'`.
  *Konsequenzen für das Frontend:* keine Inline-Skripte/-Styles (`style="…"`), keine externen Schriften/CDNs; Argon2id-WASM
  ist über `'wasm-unsafe-eval'` bereits erlaubt.
- **Reverse Proxy:** `ProxyPass /api http://backend:8000/api` (+ `ProxyPassReverse`), `ProxyPreserveHost On` (wichtig für
  die Origin-Prüfung des Backends), `X-Forwarded-Proto/-Port`. Für `/api` werden die drei Header des Backends entfernt,
  damit sie nicht doppelt erscheinen.
- **SPA-Fallback:** `RewriteRule ^ /index.html [L]` für alles außer `/api` und existierende Dateien (Deep-Links wie
  `/favorites`).
- **TLS (nur `<IfFile …/fullchain.pem>`):** `Listen 443`; `SSLProtocol -all +TLSv1.2 +TLSv1.3`, AEAD-Cipher-Suites,
  `SSLSessionTickets off`, Session-Cache im `tmpfs`; virtueller Host :443 mit HSTS (`max-age=31536000;
  includeSubDomains`), `X-Forwarded-Proto https`; virtueller Host :80 leitet per 301 auf `https://%{SERVER_NAME}:${WEB_SSL_PORT}`
  um (Loopback-Zugriff auf `/api/health` ist ausgenommen, damit der Healthcheck funktioniert). Ohne Zertifikat startet
  Apache trotzdem und bedient nur HTTP.
- **Zusammenhang:** wird per `frontend/Dockerfile` ins Image kopiert; Zertifikate kommen über den Mount aus `compose.yaml`
  (`./ssl`); `WEB_SSL_PORT` kommt als Umgebungsvariable aus `compose.yaml`.

---

### 5.6 `frontend/src/` (Anwendung)

Die Anwendung ist in Schichten aufgebaut: **Views → Komponenten → Composable/Services → (Repository | API)**.
Komponenten kennen weder `fetch` noch Krypto; sie sprechen nur mit `useVault` und den Services.

#### Einstieg und Routing

| Datei | Aufgabe | Imports | Genutzt von |
|---|---|---|---|
| `main.ts` | Startet die App: lädt Styles (`tokens.css`, `base.css`, `ui.css`), ruft `initTheme()`, registriert den **Unauthorized-Handler** (bei 401: `clearUser()` und Weiterleitung zu `/login?redirect=…`, wenn die Route `requiresAuth` hat), mountet `App` mit dem Router | `vue`, `App.vue`, `router`, `services/api` (`setUnauthorizedHandler`), `services/auth` (`clearUser`), `services/preferences` (`initTheme`) | `index.html` |
| `App.vue` | nur `<RouterView />` | `vue-router` | `main.ts` |
| `router/routes.ts` | **Routentabelle und Guard.** Öffentlich: `/` (`LandingView`). Gastrouten `login`, `register` (`guestOnly`). Geschützter Bereich mit `AppLayout` und `meta.requiresAuth`: `/dashboard`, `/entries` (`scope: 'all'`), `/favorites` (`scope: 'favorites'`), `/vaults`, `/settings` (`availableLocked`). `/generator` leitet auf `/entries`, unbekannte Pfade auf `/`. `authGuard`: lädt bei Bedarf den Benutzer (`loadUser`), leitet Gäste auf `/login?redirect=…` und Angemeldete weg von Gastrouten. Die Tresorsperre erzwingt bewusst nicht der Router (siehe `AppLayout`) | `vue-router`, `LandingView`, `AppLayout` und Views (lazy), `services/auth` | `router/index.ts`, Tests |
| `router/index.ts` | Erzeugt den Router (`createWebHistory`, Scroll-Verhalten) und hängt `authGuard` als `beforeEach` ein | `vue-router`, `router/routes` | `main.ts` |

Die Typen-Erweiterung `RouteMeta` (`requiresAuth`, `guestOnly`, `scope`, `availableLocked`) steht in `router/routes.ts`.

#### Services (Logik ohne UI)

| Datei | Aufgabe | Imports | Genutzt von |
|---|---|---|---|
| `services/api.ts` | **Einziger HTTP-Client.** `request<T>`: `credentials: 'same-origin'`, JSON, fügt `X-CSRF-Token` bei Nicht-GET hinzu (Token nur im RAM, `setCsrfToken`), wandelt Fehler in `ApiError` (Status, Meldung, `fieldErrors`) um, ruft bei 401 außerhalb von `/api/auth/` den `unauthorizedHandler` | – | `auth.ts`, `vaultApi.ts`, `main.ts`, Views |
| `services/auth.ts` | `authState` (reaktiv: `user`, `loaded`), `loadUser` (`GET /api/auth/me`), `revalidateUser` (Session-Prüfung nach einer Wiederherstellung aus dem Back/Forward-Cache: 401 → abmelden und zur Anmeldung, Netzwerkfehler → Fehler weiterreichen), `login`, `register`, `logout`, `clearUser`. **Speichert nichts im Browser-Speicher.** Beim Login/`me` wird das CSRF-Token an `api.ts` gereicht | `vue`, `api.ts` | `router`, `main.ts`, `keyManager`, `SidebarNav`, Views |
| `services/passwordGenerator.ts` | **Kryptografisch sicherer Generator.** `randomInt(max)`: Rejection Sampling mit `crypto.getRandomValues`; `generatePassword(options)` mit Fisher-Yates-Mischung; `estimateEntropyBits`, `estimatePasswordBits`, `strengthOf`. **`Math.random` wird nirgends verwendet** | – | `PasswordGenerator`, `StrengthMeter`, `VaultGate` |
| `services/clipboard.ts` | `copyToClipboard` (verständliche Fehler bei fehlendem Secure Context/verweigertem Zugriff), `isClipboardAvailable` | – | `CopyButton`, `PasswordGenerator` |
| `services/preferences.ts` | Nicht sensible UI-Einstellungen im `localStorage` (nur `pivault.ui.theme`, `pivault.ui.sidebarCollapsed`), jeder Zugriff in `try/catch` | `vue` | `main.ts`, `SettingsView`, `AppLayout` |
| `services/vault/keyManager.ts` | **Key-Manager.** Zustände `uninitialized`/`checking`/`setup-required`/`locked`/`unlocking`/`unlocked`/`error`. `setup` und `unlock` (Argon2id, Key-Wrapping), `lock`, `reset`, `retry`; `session()` liefert eine `KeySession` (Schlüssel, Benutzer-ID, Epoche) oder wirft `VaultLockedError`; `assertCurrent`/`isCurrent` prüfen, dass seit Beginn einer Operation nicht gesperrt wurde; `onLock` meldet Sperren. Auto-Sperre nach `AUTO_LOCK_MS` (5 min) Inaktivität, Prüfung alle 10 s und bei `visibilitychange`. Beobachtet `authState.user` (abgemeldet oder anderer Benutzer → verwerfen). **Seite verlassen:** `pagehide` sperrt synchron (Schlüssel, Daten über `onLock`, laufende Vorgänge über die Epoche) und setzt `restoring`; `pageshow` mit `persisted` prüft die Session über `revalidateUser` (ungültig → Anmeldung, gültig → gesperrt, Fehler → gesperrt mit Meldung, „Erneut versuchen“ prüft erneut) | `vue`, `@/crypto`, `services/auth`, `vaultApi` | `useVault`, `vault/index.ts`, `AppLayout`, `VaultGate`, `SidebarNav`, `SettingsView` |
| `services/vault/vaultApi.ts` | Typisierte Aufrufe der Tresor-API (Abschnitt 9): Schlüsselpaket, Tresore, Einträge (seitenweise) | `services/api` | `keyManager`, `encryptedVaultRepository`, `vault/index.ts` |
| `services/vault/vaultRepository.ts` | **Interface `VaultRepository`** (`load`, `getVault`, `createVault`, `updateVault`, `deleteVault`, `getEntry`, `createEntry`, `updateEntry`, `setFavorite`, `deleteEntry`), jede Methode erhält eine `KeySession` | `types/vault`, `keyManager` (Typ) | `encryptedVaultRepository`, `useVault` |
| `services/vault/encryptedVaultRepository.ts` | **Verschlüsselte Implementierung.** Ver-/entschlüsselt Tresornamen, Beschreibungen und Einträge (AES-256-GCM, AAD nach Abschnitt 10), übersetzt Revisionskonflikte (409) und markiert manipulierte oder unlesbare Einträge als beschädigt. `assertCurrent` ist Pflicht: jede Operation prüft vor der ersten Anfrage und nach jedem asynchronen Schritt die `KeySession`; gesperrt geht keine Anfrage an die API | `@/crypto`, `vaultApi`, `types/vault`, `keyManager` (Typ) | `vault/index.ts` |
| `services/vault/index.ts` | `createVaultRepository()`: verschlüsseltes Repository mit `vaultApi` und `keyManager.assertCurrent`. Bewusst kein Ersatz durch Demo-Daten | `encryptedVaultRepository`, `keyManager`, `vaultApi` | `useVault` |

#### Kryptografie (`crypto/`)

| Datei | Aufgabe |
|---|---|
| `kdfParams.ts` | KDF-Version und Standardparameter (Argon2id, m = 32 768 KiB, t = 3, p = 1, 32 Byte), Grenzen, Salt 16–32 Byte (erzeugt: 16), Passwort-Normalisierung |
| `kdf.ts`, `kdfCore.ts`, `kdf.worker.ts` | `deriveKek`: Argon2id über `@noble/hashes` in einem Web Worker (blockiert die Oberfläche nicht) |
| `keyWrap.ts` | `createVaultKey` (zufälliger Vault Key, mit dem KEK verpackt), `unlockVaultKey` (entpacken, nicht extrahierbarer `CryptoKey`), `validateBundle` |
| `aesGcm.ts` | `encrypt`/`decrypt` mit AES-256-GCM über Web Crypto, frische 12-Byte-Nonce je Vorgang |
| `format.ts` | AAD-Aufbau (`buildAad`, Abschnitt 10), Formatversionen, Serialisierung der Blobs |
| `encoding.ts`, `random.ts`, `uuid.ts`, `errors.ts`, `index.ts` | base64url, Zufall, UUIDv4, Fehlerklassen, gemeinsamer Export |

#### Zustand und Typen

| Datei | Aufgabe | Imports | Genutzt von |
|---|---|---|---|
| `composables/useVault.ts` | Zentraler UI-Zustand (`state`: Status, `vaults`, `entries`, `damaged`; `keys`: Zustand des Key-Managers) und Aktionen (`reload`, `createVault`, `updateVault`, `deleteVault`, `createEntry`, `updateEntry`, `setFavorite`, `deleteEntry`, `vaultName`). Jede Aktion läuft über `keyManager.session()`; `reload` lädt nur entsperrt. Über `onLock` werden beim Sperren und Abmelden alle Daten verworfen | `vue`, `services/vault`, `keyManager`, `types/vault` | `AppLayout`, `SidebarNav`, Views |
| `types/vault.ts` | `Vault`, `VaultEntry`, `EntryDraft`, `VaultDraft`, `DamagedEntry` (UI-Sicht auf entschlüsselte Daten) | – | Repository, `useVault`, Komponenten |
| `utils/url.ts` | `parseHttpUrl`, `safeHref`, `hostnameOf` – nur `http(s)` wird als Link/URL akzeptiert | – | `EntryDetail`, `EntryForm`, `EntryListItem` |
| `utils/format.ts` | `formatDateTime`, `formatDate`, `greeting`, `initialOf` (`de-AT`) | – | Views, Komponenten |

#### Views (`views/`)

| Datei | Aufgabe | Wichtige Imports |
|---|---|---|
| `LandingView.vue` | Öffentliche Startseite ohne Anmelde- oder Tresorlogik | `AppLogo`, `authState` |
| `DashboardView.vue` | Übersicht (`/dashboard`): Zähler, zuletzt bearbeitete Einträge, Tresore; verlinkt zur Eintragsverwaltung | `useVault`, `VaultList`, `PageHeader`, `EmptyState`, `AlertBanner` |
| `HomeView.vue` | Passwortverwaltung (`/entries`, `/favorites`): Suche/Filter/Sortierung, Liste, Detail, Formular, Löschdialog, Lade-/Leer-/Fehlerzustände. Filter „Tresor“ liegt in der URL (`?vault=…`) | `useVault`, `EntryToolbar`, `EntryList`, `EntryListSkeleton`, `EntryDetail`, `EntryFormDialog`, `ConfirmDialog` |
| `VaultsView.vue` | Tresore anlegen, umbenennen, löschen (`/vaults`); Name und Beschreibung werden im Browser verschlüsselt | `useVault`, `VaultList`, `VaultFormDialog`, `ConfirmDialog` |
| `SettingsView.vue` | Benutzerinformationen, Server-Status, Farbschema, Stand der Sicherheitsfunktionen, „Tresor jetzt sperren“. Auch gesperrt erreichbar, enthält keine Tresordaten | `authState`, `getHealth`, `preferences`, `keyManager` |
| `LoginView.vue` | Anmeldeformular; **Redirect nur auf interne Pfade** | `AuthLayout`, `ApiError`, `login` |
| `RegisterView.vue` | Registrierung mit clientseitiger Validierung (spiegelt die Backend-Regeln); Hinweis, dass das Masterpasswort separat festgelegt und nie gesendet wird | `AuthLayout`, `ApiError`, `register` |

#### Layout (`components/layout/`)

| Datei | Aufgabe | Imports |
|---|---|---|
| `AppLayout.vue` | Rahmen des geschützten Bereichs: Sidebar (einklappbar), Drawer auf kleinen Bildschirmen, „Zum Inhalt springen“. **Tresorsperre:** `<RouterView>` wird nur gerendert, wenn der Key-Manager `unlocked` meldet oder die Route `availableLocked` trägt; sonst erscheint `VaultGate`. Damit sind Tresoransichten auch über Seitenleiste, direkte URL und Zurück/Vor nicht erreichbar. Solange nach einer Wiederherstellung aus dem Back/Forward-Cache die Session nicht geprüft ist (`restoring`), bleiben auch die Einstellungen verborgen | `SidebarNav`, `VaultGate`, `keyManager`, `preferences`, `vue-router` |
| `SidebarNav.vue` | Navigation (Übersicht, Alle Einträge, Favoriten, Tresore, Einstellungen) mit Zählern, Benutzerkarte (während der Session-Prüfung nach einer Wiederherstellung verborgen), „Sperren“, **Abmelden** (`keyManager.reset()`, dann `logout()` und `/login`) | `useVault`, `authState`, `logout`, `keyManager` |
| `AuthLayout.vue` | Rahmen für Anmeldung und Registrierung | `AppLogo` |

#### Gemeinsame Komponenten (`components/common/`)

| Datei | Aufgabe | Imports |
|---|---|---|
| `icons.ts` | Pfaddaten aller Icons (`ICONS`, Typ `IconName`) | – |
| `AppIcon.vue` | Inline-SVG (kein Inline-Style, CSP-konform) | `icons.ts` |
| `AppLogo.vue` | Logo-SVG und Name | – |
| `AlertBanner.vue` | Hinweisbox (`info`/`warning`/`error`/`success`), `role="alert"` bei Fehlern | `AppIcon` |
| `BaseDialog.vue` | Modaler Dialog auf Basis des nativen `<dialog>` (Fokusfalle, Esc, inerter Hintergrund) | `AppIcon` |
| `ConfirmDialog.vue` | Bestätigungsdialog (Löschen), Fehleranzeige, „Bitte warten“-Zustand | `BaseDialog` |
| `EmptyState.vue` | Leerer Zustand mit Icon, Text, optionaler Aktion | `AppIcon` |
| `PageHeader.vue` | Überschrift, Untertitel, Aktions-Slot | – |
| `CopyButton.vue` | Kopieren mit Rückmeldung (`aria-live`) | `clipboard`, `AppIcon` |
| `PasswordField.vue` | Passwortfeld mit Anzeigen/Verbergen, optional schreibgeschützt + kopierbar, optional Generator | `AppIcon`, `CopyButton`, `PasswordGenerator` |
| `PasswordGenerator.vue` | Kompakter Generator am Passwortfeld (Länge, Zeichenarten, Stärke) | `passwordGenerator`, `StrengthMeter`, `AppIcon` |
| `StrengthMeter.vue` | Stärkeanzeige aus Entropie-Bits | `passwordGenerator` |

#### Tresor-Komponenten (`components/vault/`)

| Datei | Aufgabe | Imports |
|---|---|---|
| `VaultGate.vue` | Masterpasswort einrichten (mit Bestätigung, Stärkehinweis und ausdrücklicher Bestätigung, dass Vergessen Datenverlust bedeutet) bzw. entsperren; Lade- und Fehlerzustand. Zeigt keine Tresordaten | `keyManager`, `PasswordField`, `AlertBanner`, `estimatePasswordBits` |
| `VaultList.vue` | Liste der Tresore mit Eintragsanzahl; Klick öffnet die gefilterte Eintragsliste | `AppIcon`, `vue-router` |
| `VaultFormDialog.vue` | Tresor anlegen oder umbenennen | `BaseDialog` |
| `EntryToolbar.vue` | Suchfeld, Tresor-Filter, Sortierung, „Nur Favoriten“; exportiert Typ `SortMode` | `AppIcon` |
| `EntryList.vue`, `EntryListItem.vue` | Liste der Einträge, eine Zeile mit Avatar, Name, Benutzername, Host, Tresor-Badge, Favoriten-Stern | `AppIcon`, `hostnameOf` |
| `EntryListSkeleton.vue` | Ladeplatzhalter | – |
| `EntryDetail.vue` | Detailansicht: Benutzername und Passwort kopieren, Website nur als sicherer Link (`rel="noopener noreferrer"`), Notizen als reiner Text | `PasswordField`, `CopyButton`, `safeHref`, `formatDateTime` |
| `EntryForm.vue` | Formular (Name, Benutzername, Passwort, URL, Tresor, Notizen) mit Validierung (Längenlimits, nur `http(s)`-URL) | `PasswordField`, `AlertBanner`, `parseHttpUrl` |
| `EntryFormDialog.vue` | `BaseDialog` + `EntryForm`; Zustand entsteht bei jedem Öffnen neu | `BaseDialog`, `EntryForm` |

#### Styles (`assets/styles/`)

| Datei | Inhalt |
|---|---|
| `tokens.css` | Design-Tokens: Farben (dunkel als Standard, `:root[data-theme='light']` für hell), Abstände, Radien, Schatten, Sidebar-Breiten. System-Schriften (keine Web-Fonts wegen CSP) |
| `base.css` | Reset, Typografie, Fokus-Ring (`:focus-visible`), `.sr-only`, `prefers-reduced-motion` |
| `ui.css` | Wiederverwendbare Klassen: `.btn*`, `.field*`, `.input`, `.check`, `.card`, `.badge*`, Auth-Formulare |

Entfernt wurde `assets/auth-form.css` (ersetzt durch `ui.css` und `AuthLayout.vue`).

---

## 6. Import- und Abhängigkeitsgraphen

### 6.1 Backend (Pfeil = „importiert“)

```
main.py ──► api/auth.py ─────► api/deps.py ──► core/security.py ──► core/config.py
   │            │   │             │   │
   │            │   │             │   └────────► db/models.py ──► db/base.py
   │            │   └──────────► core/rate_limit.py
   │            ├──────────────► schemas/auth.py
   │            └──────────────► db/session.py ──► core/config.py
   ├──────────► api/health.py ─► db/session.py
   ├──────────► api/deps.py (verify_same_origin, global)
   ├──────────► core/middleware.py
   └──────────► core/config.py
```

Merkregel: `core/` (Konfiguration, Krypto, Middleware, Limiter) kennt keine Datenbank-Modelle; `deps.py` verbindet
Sicherheitslogik mit der Datenbank; `api/*` enthält die Endpunkte; `db/*` kennt nur `config`.

### 6.2 Frontend

```
index.html ─► main.ts ─┬─► App.vue ─► router/index.ts ─► router/routes.ts ─┬─► services/auth.ts ─► services/api.ts
                       ├─► services/preferences.ts                         ├─► LandingView, LoginView, RegisterView
                       ├─► services/api.ts                                 └─► AppLayout ─┬─► SidebarNav
                       └─► services/auth.ts                                               ├─► VaultGate ─► keyManager
                                                                                          └─► <RouterView> (nur entsperrt
                                                                                               oder availableLocked) ─► Views
Views/Komponenten ─► composables/useVault ─┬─► services/vault/keyManager ─┬─► crypto/ (Argon2id-Worker, Key-Wrapping)
                                           │                              ├─► services/vault/vaultApi ─► services/api.ts
                                           │                              └─► services/auth.ts (authState)
                                           └─► services/vault/index ─► encryptedVaultRepository ─┬─► crypto/ (AES-GCM, AAD)
                                                                                                 └─► vaultApi ─► api.ts
```

Einseitige Abhängigkeiten: Komponenten importieren **nie** `api.ts`, `crypto/` oder das Repository direkt, sondern nur
`useVault` (und für Einrichten, Entsperren und Sperren den `keyManager`). Nur Key-Manager und Repository berühren
Schlüsselmaterial; den Schlüssel selbst hält ausschließlich der Key-Manager.

---

## 7. Ablauf im Browser: Masterpasswort, Sperre, Tresorzugriff

```
Anmeldung ─► keyManager: GET /api/key-bundle
               ├─ kein Paket ─► setup-required ─► VaultGate „Masterpasswort einrichten“ ─► POST /api/key-bundle ─► unlocked
               └─ Paket      ─► locked         ─► VaultGate „Entsperren“ ─► Argon2id + Entpacken ───────────────────► unlocked
unlocked ─► useVault.reload ─► Repository lädt und entschlüsselt Tresore und Einträge
unlocked ─► Sperre (Knopf, 5 min Inaktivität, Rückkehr nach Ablauf in den Vordergrund) ─► locked: Schlüssel und Daten verworfen
jeder Zustand ─► Abmelden oder Benutzerwechsel ─► reset: Schlüssel und Daten verworfen
angemeldet ─► Seite verlassen (pagehide) ─► sofort gesperrt, Daten verworfen, restoring
restoring ─► Rückkehr aus dem Back/Forward-Cache (pageshow, persisted) ─► GET /api/auth/me
               ├─ 401            ─► reset ─► Anmeldung
               ├─ gültig         ─► Schlüsselpaket des (ggf. neuen) Benutzers ─► locked
               └─ nicht erreichbar ─► error „bleibt gesperrt“ ─► „Erneut versuchen“ prüft erneut
```

Die Sperre ist dreifach abgesichert:

1. **Darstellung:** `AppLayout` rendert Tresoransichten nur im Zustand `unlocked`; sonst erscheint `VaultGate`, egal über
   welchen Weg (Seitenleiste, direkte URL, Zurück/Vor, Neuladen) die Route erreicht wurde. Nur Seiten mit
   `meta.availableLocked` (derzeit die Einstellungen) sind gesperrt erreichbar; sie enthalten keine Tresordaten und
   bleiben während der Session-Prüfung nach einer Wiederherstellung ebenso verborgen wie der Benutzername.
2. **Zustand:** `useVault` lädt nur entsperrt und leert über `keyManager.onLock` beim Sperren alle Daten.
3. **Datenzugriff:** Jede Repository-Operation verlangt eine gültige `KeySession` und prüft sie vor der ersten Anfrage und
   nach jedem asynchronen Schritt (`assertCurrent`). Gesperrt erreicht keine Anfrage die Tresor-API; wird während einer
   Operation gesperrt, wird ihr Ergebnis verworfen (Epochenvergleich).

**Back/Forward-Cache:** Browser können eine verlassene Seite samt Arbeitsspeicher einfrieren und bei „Zurück“/„Vor“
wiederherstellen; dabei laufen weder Router-Guard noch Neuladen. Deshalb sperrt der Key-Manager bei `pagehide` synchron
und prüft bei `pageshow` mit `persisted = true` zuerst die Session (Ablauf oben). Interne Navigation über den Vue Router
löst kein `pagehide` aus und sperrt nicht.

Der Router erzwingt nur die Anmeldung, nicht die Tresorsperre: ein Guard sähe einen späteren Sperrzeitpunkt nicht, die
Prüfung in Layout und Repository dagegen schon. Regressionstests dazu: `router/__tests__/vaultLock.test.ts`, `router/__tests__/pageRestore.test.ts`,
`services/vault/__tests__/encryptedVaultRepository.test.ts` und `services/vault/__tests__/keyManager.test.ts`
(`TESTBERICHT.md`, Abschnitt 8).

**Backend** (seit KAN-39, siehe Abschnitt 9): `schemas/vault.py`, `api/keys.py`, `api/vaults.py`, `api/entries.py`,
Registrierung in `main.py`. `UserOut` gibt die Schlüsselfelder weiterhin bewusst **nicht** aus; das Schlüsselpaket gibt
es nur über `/api/key-bundle`. Ob das ER-Modell final ist, steht laut `CLAUDE.md` noch aus.

---

## 8. Bekannte Lücken und Hinweise

| # | Punkt | Auswirkung / Empfehlung |
|---|---|---|
| 1 | **Masterpasswort ändern, Wiederherstellung, 2FA fehlen** | Ein vergessenes Masterpasswort bedeutet Datenverlust. Es gibt keine Wiederherstellung |
| 2 | Keine tabübergreifende Sperre | Andere Tabs sperren erst bei der nächsten Serveranfrage, beim Neuladen oder durch die Auto-Sperre |
| 3 | `users.locked_until` fehlt in `migrations/001…` | Bei einer Datenbank, die vor dieser Spalte angelegt wurde, würde die Anmeldung mit einem SQL-Fehler scheitern. Mit `SHOW COLUMNS` prüfen (Abschnitt 5.2); falls sie fehlt, eine idempotente Migration (`ADD COLUMN IF NOT EXISTS locked_until DATETIME NULL`) ergänzen |
| 4 | HTTP ohne TLS | Die Basis-`compose.yaml` läuft ohne Zertifikat nur über HTTP; Cookie und Login-Passwort sind dann im Netz lesbar, und Web Crypto fehlt außerhalb von `localhost`. Produktiv das Overlay `infra/compose.tailnet.yaml` verwenden (setzt `COOKIE_SECURE=true`) |
| 5 | Rate-Limiter nur im RAM | Zähler gehen beim Neustart verloren und gelten pro Worker (siehe Docstring in `rate_limit.py`) |
| 6 | Client-IP-Vertrauen | `_client_ip` nimmt den **letzten** `X-Forwarded-For`-Eintrag. Das stimmt nur, solange ausschließlich Apache das Backend erreicht |
| 7 | Frontend ist im Image eingebacken | Codeänderungen sind erst nach `docker compose up -d --build frontend` sichtbar |
| 8 | Tests | Backend-Tests brauchen eine MariaDB mit der Datenbank `pivault_test` und brechen sonst absichtlich ab. Frontend: 384 Tests mit Vitest (`npm test`), davon 26 Regressionstests für die Tresorsperre bei Navigation und 17 für Seite verlassen/Back/Forward-Cache |
| 9 | Prüfsumme schützt nur vor Beschädigung | `backup.sh`/`restore.sh` prüfen Integrität, nicht Authentizität |
| 10 | Migration 002 und KAN-41 auf dem Raspberry Pi noch nicht ausgeführt | Geplant für das kontrollierte Abnahme-Deployment (`docs/Infrastruktur-Abnahme.md`); Migration 002 bricht ab, wenn schon Tresordaten oder Schlüsselpakete existieren |
| 11 | Revision schützt nicht vor Rollback durch den Server | Ein bösartiger Server könnte einen älteren, gültigen Chiffretext zurückspielen (das AAD bindet an den Ort, nicht an den Zeitpunkt); Abschnitt 10 |
| 12 | Keine lokale Begrenzung der Entsperrversuche | Jeder Versuch kostet eine Argon2id-Ableitung; gegen Offline-Angriffe hilft eine Begrenzung ohnehin nicht |
| 13 | `vault_entries.is_favorite` ungenutzt | Der Favorit steht verschlüsselt im Eintrag; die Spalte bleibt `NULL` |
| 14 | Netzwerkfehler bei `/api/auth/me` | gelten als abgemeldet (sicherer Fehlerfall, wirkt aber wie ein Logout) |
| 15 | CSP ohne eigene `worker-src` | Chromium nutzt `script-src 'self'` für den KDF-Worker; Firefox und Safari sind noch zu prüfen |
| 16 | Argon2id-Laufzeit | läuft als JavaScript im Worker; die Entsperrdauer auf dem leistungsschwächsten Zielgerät ist noch zu messen |
| 17 | Datenbankverschlüsselung (KAN-41) | Liegen Schlüsseldatei und Daten auf derselben Speicherkarte, schützt sie nur eingeschränkt gegen Datenträgerdiebstahl |
| 18 | Back/Forward-Cache (behoben) | Browser stellten eine verlassene, entsperrte Seite per „Zurück“ samt entschlüsselten Daten wieder her, auch nach dem Abmelden. Behoben durch Sperren bei `pagehide` und Session-Prüfung bei `pageshow` (`TESTBERICHT.md`, Abschnitt 8.3). Verbleibend: Zwischen Einfrieren und Wiederherstellen liegen der verworfene Schlüssel und die Daten nicht mehr im Anwendungszustand, ihre Freigabe im Speicher steuert aber der Browser (wie bei jeder Sperre, Abschnitt 3.4). Ergänzend empfohlen, mit dem Infrastruktur-Team abzustimmen: `Cache-Control: no-store` für das HTML-Dokument; Firefox legt solche Seiten nicht in den Back/Forward-Cache, Chrome nur, solange sich keine Cookies geändert haben (also nicht nach Abmelden oder Anmelden). Allein reicht der Header nicht |

---

## 9. REST-API für Schlüsselpaket, Tresore und Einträge (KAN-39)

Eingeführt mit KAN-39. Das Backend speichert und liefert **ausschließlich Chiffretext**. Es kennt weder das
Masterpasswort noch den entpackten Tresorschlüssel noch unverschlüsselte Einträge. Das Frontend nutzt die API über
`services/vault/vaultApi.ts` (Key-Manager und verschlüsseltes Repository, Abschnitt 7).

### 9.1 Allgemeine Regeln

| Thema | Regel |
|---|---|
| Basis | `/api`, JSON (`Content-Type: application/json`), Routen in `api/keys.py`, `api/vaults.py`, `api/entries.py` |
| Authentifizierung | Session-Cookie `pivault_session` (wie `/api/auth/*`); ohne gültige Session immer `401` |
| CSRF / Origin | `POST`, `PUT`, `DELETE` verlangen den Header `X-CSRF-Token` (aus `/api/auth/login` bzw. `/api/auth/me`), sonst `403`; ein fremder `Origin` führt ebenfalls zu `403` |
| Caching | **Jede** Antwort unter `/api/` trägt `Cache-Control: no-store`, auch `401`, `403`, `404`, `409`, `413`, `422` und `500` (`SecurityHeadersMiddleware`, äußerste Middleware, plus der 500-Handler) |
| IDs | Tresor- und Eintrags-IDs sind **UUIDv4**, vom Client erzeugt, kanonisch: 36 Zeichen, Kleinbuchstaben, Bindestriche, Version `4`, Variante `8/9/a/b`. Nil-UUID, Großbuchstaben, Klammern, Leerzeichen und andere Versionen sind `422`. Die Benutzer-ID bleibt eine Ganzzahl und kommt in der API nicht vor |
| Binärdaten | **base64url ohne Padding** (RFC 4648 §5), nur Zeichen `A–Z a–z 0–9 - _`, **kanonisch** (die Rückkodierung muss exakt den Eingabetext ergeben; gesetzte Restbits, `=`, `+`, `/`, Leerzeichen und Zeilenumbrüche werden abgelehnt). Die Länge der dekodierten Bytes wird je Feld geprüft |
| Strenge Typen | Keine stillschweigende Umwandlung: `"1"`, `1.0` oder `true` sind für Zahlen (`format_version`, `revision`, KDF-Parameter) ungültig; `true` zählt nie als `1`; unbekannte und fehlende Felder sind `422` (`extra="forbid"`) |
| Zeitstempel | `created_at`, `updated_at`: ISO 8601, UTC, Sekundengenauigkeit, Suffix `Z`. Die Container laufen mit `TZ: UTC` (in `compose.yaml` festgelegt), weil `DATETIME` keine Zeitzone speichert |
| Größen | `encrypted_name` 1–1024 B, `encrypted_description` 1–4096 B, `encrypted_data` 1–262144 B (256 KiB, wie `MAX_PLAINTEXT_BYTES` im Frontend; der GCM-Chiffretext ist so lang wie der Klartext), Nonce 12 B, Tag 16 B, Request insgesamt höchstens 1 MiB (`413`; Apache begrenzt auf 10 MB) |
| Limits je Benutzer | 100 Tresore, 10 000 Einträge (alle Tresore zusammen). Konfigurierbar mit `MAX_VAULTS_PER_USER` / `MAX_ENTRIES_PER_USER` (`.env`, `compose.yaml`). Überschreitung: `409 limit_reached` |

**Fehlerformat.** Fachliche Fehler: `{"detail": "<allgemeine Meldung>", "code": "<code>"}`. Validierungsfehler (`422`):
`{"detail": [{"field": "<Feld>", "message": "<feste Meldung>"}]}`. Meldungen enthalten **nie** übermittelte Werte; bei
unbekannten Feldern wird auch der vom Client gewählte Feldname nicht zurückgegeben.

| Status | `code` | Bedeutung |
|---|---|---|
| 401 | – | nicht angemeldet / Session abgelaufen |
| 403 | – | CSRF-Token fehlt oder falsch, Origin nicht erlaubt |
| 404 | `not_found` | gibt es nicht **oder** gehört einem anderen Benutzer (nicht unterscheidbar) |
| 409 | `id_conflict` | ID bereits vergeben (ohne Hinweis, ob beim selben oder einem fremden Benutzer) |
| 409 | `revision_conflict` | erwartete Revision ist veraltet |
| 409 | `limit_reached` | Höchstzahl Tresore/Einträge erreicht |
| 409 | `no_key_bundle` | Tresore/Einträge nur mit eingerichtetem Schlüsselpaket |
| 409 | `key_bundle_exists` | Schlüsselpaket existiert schon (wird nie überschrieben) |
| 413 | – | Request größer als 1 MiB |
| 422 | – | ungültige Eingabe (Pfad, Query, Body) |
| 500 | – | generischer Serverfehler (`{"detail": "Interner Serverfehler."}`), Details nur im Serverlog |

### 9.2 Endpunkte

| Methode und Pfad | Zweck | Erfolg | Fehler |
|---|---|---|---|
| `GET /api/key-bundle` | eigenes Schlüsselpaket lesen | 200 | 404 (noch nicht eingerichtet) |
| `POST /api/key-bundle` | Schlüsselpaket **einmalig** anlegen | 201 | 409 `key_bundle_exists`, 422 |
| `POST /api/vaults` | Tresor anlegen | 201 | 409 (`no_key_bundle`, `limit_reached`, `id_conflict`), 422 |
| `GET /api/vaults` | eigene Tresore (höchstens 100, Reihenfolge `created_at`, `id`) | 200 | – |
| `GET /api/vaults/{id}` | ein Tresor | 200 | 404 |
| `PUT /api/vaults/{id}` | Tresor ersetzen (mit `revision`) | 200 | 404, 409 `revision_conflict`, 422 |
| `DELETE /api/vaults/{id}?revision=N` | Tresor **samt Einträgen** löschen | 204 | 404, 409 `revision_conflict`, 422 |
| `POST /api/vaults/{vault_id}/entries` | Eintrag anlegen | 201 | 404, 409 (`no_key_bundle`, `limit_reached`, `id_conflict`), 422 |
| `GET /api/vaults/{vault_id}/entries` | Einträge eines Tresors (seitenweise) | 200 | 404, 422 |
| `GET /api/entries[?vault_id=…]` | alle eigenen Einträge, optional eines Tresors (seitenweise) | 200 | 404 (fremder `vault_id`), 422 |
| `GET /api/entries/{id}` | ein Eintrag | 200 | 404 |
| `PUT /api/entries/{id}` | Eintrag ersetzen und/oder in anderen Tresor verschieben | 200 | 404, 409 `revision_conflict`, 422 |
| `DELETE /api/entries/{id}?revision=N` | Eintrag löschen (hart, kein Papierkorb) | 204 | 404, 409 `revision_conflict`, 422 |

**Schlüsselpaket** (`POST` Body und `GET` Antwort, alle Felder Pflicht):

```json
{
  "kdf_salt": "<base64url, 16–32 Byte>",
  "kdf_params": {"v": 1, "alg": "argon2id", "m": 32768, "t": 3, "p": 1, "len": 32},
  "encrypted_vault_key": "<base64url, genau 32 Byte>",
  "vault_key_nonce": "<base64url, genau 12 Byte>",
  "vault_key_tag": "<base64url, genau 16 Byte>"
}
```

`kdf_params` wird streng geprüft (nur echte Ganzzahlen, genau diese sechs Schlüssel, Grenzen wie `kdfParams.ts`):
`v = 1`, `alg = "argon2id"`, `m` 19456–262144 (KiB), `t` 2–6, `p` 1–4, `len = 32`. Gespeichert wird die geprüfte,
neu serialisierte Fassung. Das Anlegen ist **atomar** (`UPDATE users … WHERE PK_User_ID = ? AND master_kdf_salt IS NULL`):
bei gleichzeitigen Anfragen gewinnt genau eine, die anderen erhalten `409`. Ein bestehendes Paket wird nie überschrieben
(Masterpasswort ändern ist ein späteres Feature).

**Tresor** (`POST` Body; `PUT` ohne `id`, dafür mit `revision`; Antwort = alle Felder plus `revision`, `created_at`, `updated_at`):

```json
{
  "id": "<UUIDv4>", "format_version": 1,
  "encrypted_name": "<base64url, 1–1024 B>", "name_nonce": "<12 B>", "name_tag": "<16 B>",
  "encrypted_description": "<1–4096 B oder weglassen/null>", "description_nonce": "<12 B oder null>", "description_tag": "<16 B oder null>"
}
```

Die drei Beschreibungsfelder gehören zusammen (alle oder keine, sonst `422`). `format_version` gilt für Name **und**
Beschreibung. Ein `PUT` ersetzt den Tresor vollständig (fehlende Beschreibung = entfernt).

**Eintrag** (`POST` Body; die Tresor-ID steht im Pfad; Antwort enthält zusätzlich `vault_id`, `revision`, `created_at`, `updated_at`):

```json
{"id": "<UUIDv4>", "format_version": 1, "encrypted_data": "<base64url, 1–262144 B>", "nonce": "<12 B>", "auth_tag": "<16 B>"}
```

`PUT` hat zusätzlich `vault_id` (Zieltresor) und `revision`, aber kein `id`. Es gibt **kein** Klartextfeld für Favoriten:
Der Favoriten-Status gehört in den verschlüsselten Block, ein Feld `is_favorite` wird als unbekannt abgelehnt, und die
Datenbank erzwingt `is_favorite IS NULL` per `CHECK`.

**Eintragslisten und Paginierung** (`GET /api/entries`, `GET /api/vaults/{id}/entries`):

- Antwort: `{"items": [<Eintrag>, …], "next_cursor": "<UUID>" | null}`.
- Reihenfolge: **aufsteigend nach Eintrags-ID** (die 16 Bytes; bei kanonischer Kleinschreibung identisch zur Textreihenfolge). Sie ist stabil und unabhängig von Änderungen.
- `?limit=` 1–200 (Standard 100), `?after=<UUID>`: liefert Einträge mit ID **größer** als `after`. `next_cursor` ist die ID des letzten gelieferten
  Eintrags; er fehlt (`null`) bei der letzten Seite. Der nächste Aufruf nutzt ihn als `after`. Ein `after` darf eine gelöschte oder unbekannte ID sein.
- **Byte-Budget:** Eine Seite enthält höchstens 4 MiB Chiffretext (Einstellung `entries_page_max_bytes`), aber **immer mindestens einen** Eintrag. Seiten können
  daher kürzer als `limit` sein; maßgeblich ist allein `next_cursor`.
- Ungültige Werte (`limit=0`, `201`, Text, `after` keine kanonische UUID) sind `422`. Wird zwischen zwei Aufrufen etwas geändert, gilt: Unveränderte Einträge werden nie doppelt oder gar nicht geliefert; neu angelegte, gelöschte oder verschobene können in einem laufenden Durchlauf fehlen oder dazukommen.
- Tresorliste: nicht seitenweise (höchstens 100).

### 9.3 Revision (optimistische Sperre)

Tresore und Einträge starten bei `revision = 1`. Jede erfolgreiche Änderung erhöht sie um 1.
`PUT` und `DELETE` nennen die **erwartete** Revision (`PUT`: im Body, `DELETE`: Query `?revision=N`, nur kanonische positive
Ganzzahl bis 4 294 967 295). Die Änderung ist ein einziges `UPDATE/DELETE … WHERE id = ? AND <Besitz> AND revision = ?`;
trifft sie keine Zeile, entscheidet eine Folgeabfrage zwischen `404` (gibt es nicht oder fremd) und `409 revision_conflict`
(eigen, aber veraltet). Fremde Ressourcen liefern auch bei falscher Revision `404`, nie `409`. Das Ändern oder Löschen von Einträgen
erhöht die Revision des Tresors **nicht**. Der Client holt nach `409` den aktuellen Stand per `GET` und entscheidet selbst.

### 9.4 Besitz, Verschieben, Löschen

- Ein Tresor gehört `vaults.FK_user_id`; ein Eintrag gehört dem Benutzer seines Tresors. Jede Abfrage und jede Änderung ist darauf eingeschränkt.
- **Verschieben** (`PUT /api/entries/{id}` mit anderer `vault_id`): geprüft werden **Quelle** (Eintrag liegt in einem Tresor des Benutzers) **und Ziel**
  (Zieltresor gehört dem Benutzer); sonst `404`, und nichts wird geändert. Weil die Tresor-ID Teil des AAD ist (Abschnitt 10), muss der Client den Eintrag **neu verschlüsseln**.
- **Tresor löschen** löscht seine Einträge über den Fremdschlüssel `ON DELETE CASCADE` (kontrolliert, in einer Transaktion), nie Daten anderer Benutzer.
  Einen Papierkorb gibt es nicht (`deleted_at` bleibt ungenutzt).

### 9.5 Gleichzeitige Anfragen

Jede schreibende Anfrage sperrt zuerst die Benutzerzeile (`SELECT … FROM users WHERE PK_User_ID = ? FOR UPDATE`, `vault_common.begin_user_write`).
Dadurch laufen alle Änderungen **eines** Benutzers nacheinander (Sperrreihenfolge immer Benutzer → Tresor → Eintrag, keine gegenläufigen Sperren);
verschiedene Benutzer blockieren sich nicht. Die Transaktion beginnt dafür neu (`commit` nach der Authentifizierung), und gezählt wird erst **nach** der Sperre, weil ein früher
Lese-Schnappschuss (REPEATABLE READ) sonst bereits festgeschriebene Änderungen übersehen könnte. Daraus folgt: Die Limits halten auch bei gleichzeitigen Anfragen, doppelte IDs
liefern genau einmal `201`, und das Antwortobjekt wird noch **vor** dem `commit` gelesen (sonst könnte ein paralleles Löschen die Zeile dazwischen entfernen). Zusätzlich sind alle Änderungen selbst atomar
(Revision in der `WHERE`-Bedingung) und hängen nicht allein an der Sperre. Belegt durch `tests/test_vault_concurrency.py` (ohne Benutzersperre scheitern dort 13 Tests).

### 9.6 Weitere Sicherheitsentscheidungen

- Kein Tresor und kein Eintrag ohne eingerichtetes Schlüsselpaket (`409 no_key_bundle`).
- UUID-Kollisionen verraten keinen Besitzer: Die Antwort ist für eigene und fremde IDs byte-identisch.
- Keine Nutzdaten in Logs oder Fehlermeldungen: SQLAlchemy läuft mit `hide_parameters=True`, Validierungsfehler enthalten keine Werte, der 500-Handler liefert nur eine feste Meldung.
  (Das Access-Log des Servers enthält naturgemäß die Pfade mit den zufälligen IDs, aber keine Inhalte.)
- Der Datenbankbenutzer hat weiterhin nur `SELECT/INSERT/UPDATE/DELETE`; Migrationen laufen als `root`.

### 9.7 Datenmodell (nach Migration 002)

| Tabelle | Neu / geändert |
|---|---|
| `vaults` | `PK_Vault_ID BINARY(16)` (UUIDv4, kein `AUTO_INCREMENT`), `format_version TINYINT UNSIGNED NOT NULL DEFAULT 1`, `revision INT UNSIGNED NOT NULL DEFAULT 1`; neue `CHECK`s `ck_vaults_format_version`, `ck_vaults_revision` (jeweils `>= 1`) |
| `vault_entries` | `PK_VaultEntry_ID BINARY(16)`, `FK_vault_id BINARY(16)`, `format_version`, `revision` (wie oben); `CHECK`s `ck_vault_entries_format_version`, `ck_vault_entries_revision`, `ck_vault_entries_favorite_unused` (`is_favorite IS NULL`); FK `fk_vault_entries_FK_vault_id_vaults … ON DELETE CASCADE` und Index `ix_vault_entries_FK_vault_id` unverändert |
| `users` | unverändert (die fünf Schlüsselfelder werden nun von `/api/key-bundle` beschrieben) |

`format_version` gehört zum Chiffretext und ist Teil des AAD. Das Schlüsselpaket trägt seine Version in `kdf_params.v`.
Die Spalten `is_favorite`, `sort_order`, `last_accessed_at`, `deleted_at` existieren weiter, werden aber nicht verwendet.

---

## 10. AAD-Format der clientseitigen Verschlüsselung (Version 1, seit KAN-39)

Jede AES-256-GCM-Verschlüsselung bindet den Chiffretext über das **AAD** (Additional Authenticated Data) an seinen Platz. Das AAD wird nicht gespeichert, sondern bei
Ver- und Entschlüsselung aus dem Kontext neu berechnet (`frontend/src/crypto/format.ts`, `buildAad`). Der GCM-Tag deckt es ab: Wer Version, Zweck oder IDs ändert
oder einen Chiffretext an eine andere Stelle kopiert (anderer Benutzer, Tresor, Eintrag, anderer Zweck), erzeugt einen Entschlüsselungsfehler.

**Aufbau, genau 42 Byte, feste Felder, keine Texte:**

| Byte | Länge | Feld | Inhalt |
|---|---|---|---|
| 0–3 | 4 | Magic | `50 56 4C 54` („PVLT“) |
| 4 | 1 | Formatversion | `01` |
| 5 | 1 | Zweck | `01` Tresorschlüssel, `02` Tresorname, `03` Tresorbeschreibung, `04` Eintrag |
| 6–9 | 4 | `userId` | unsigned 32 Bit, **Big Endian**, 1 … 2³²−1 |
| 10–25 | 16 | `vaultId` | die 16 Rohbytes der UUID in **Textreihenfolge von links nach rechts** (Bindestriche entfallen); **16 × `00`**, wenn der Zweck keine Tresor-ID hat |
| 26–41 | 16 | `entryId` | wie `vaultId`; **16 × `00`**, wenn der Zweck keine Eintrags-ID hat |

| Zweck | `userId` | `vaultId` | `entryId` | verschlüsselt wird |
|---|---|---|---|---|
| 1 `vault-key` | Pflicht | verboten (Nullbytes) | verboten (Nullbytes) | der Tresorschlüssel (Key-Wrapping, `keyWrap.ts`) |
| 2 `vault-name` | Pflicht | Pflicht | verboten | Tresorname |
| 3 `vault-description` | Pflicht | Pflicht | verboten | Tresorbeschreibung |
| 4 `entry` | Pflicht | Pflicht | Pflicht | Eintrag (JSON) |

Eine fehlende Pflicht-ID, eine überzählige ID, ein unbekannter Zweck, eine nicht unterstützte Version oder eine ID, die keine kanonische UUIDv4 ist
(Großbuchstaben, ohne Bindestriche, falsche Version/Variante, **Nil-UUID**, Zahl), führt zu `CryptoFormatError`. Die Nil-UUID ist verboten, damit „keine ID“ (Nullbytes) und „ID“ nie verwechselt werden.

**Beispiel** (Zweck `entry`, Benutzer 1, Tresor `11111111-1111-4111-8111-111111111111`, Eintrag `22222222-2222-4222-8222-222222222222`):

```
50564c54 01 04 00000001 11111111111141118111111111111111 22222222222242228222222222222222
```

**Feste Referenzvektoren** (`frontend/src/crypto/__tests__/vectors.test.ts`, `format.test.ts`): AAD-Bytes aus einer **unabhängigen** Python-Berechnung (`struct`, `uuid`), Chiffretext und Tag aus
OpenSSL/Node (`aes-256-gcm`) mit Schlüsselbytes `00…1f`, Nonce `a0…ab`, Klartext `PiVault-KAT: Passwort ✓`. Abgedeckt sind alle vier Zwecke sowie ungleichmäßige Bytes
(Benutzer `0xdeadbeef`, Tresor `01234567-89ab-4cde-8f01-23456789abcd`, Eintrag `fedcba98-7654-4321-a0b1-c2d3e4f5a6b7`), damit Bytereihenfolge und Endianness festgelegt sind.

**Regeln für den Client**

1. Tresor- und Eintrags-ID mit `generateUuid()` (`crypto/uuid.ts`, `crypto.getRandomValues`, Version-/Variantenbits gesetzt) **vor** dem Verschlüsseln erzeugen; dieselbe ID geht ins AAD und in den API-Body.
2. Für **jede** Verschlüsselung eine frische 12-Byte-Zufalls-Nonce (nie wiederverwenden); das erledigt `encrypt()`.
3. Zuordnung Block → API: `EncryptedBlob {version, nonce, ciphertext, tag}` → `format_version`, `nonce`/`name_nonce`/`description_nonce`/`vault_key_nonce`, `encrypted_data`/`encrypted_name`/`encrypted_description`/`encrypted_vault_key`, `auth_tag`/`name_tag`/`description_tag`/`vault_key_tag`, jeweils base64url ohne Padding.
4. **Verschieben** eines Eintrags in einen anderen Tresor: neu verschlüsseln (neue Nonce, neues AAD mit der Ziel-Tresor-ID), sonst scheitert die Entschlüsselung.
5. Das AAD schützt nicht vor **Löschen** oder dem Zurückspielen eines **älteren Stands** desselben Eintrags (Rollback); die Revision der API ist dafür kein kryptografischer Schutz.

**Änderung gegenüber der ersten Fassung (KAN-44).** Das alte AAD hatte 18 Byte (`PVLT`, Version, Zweck, dann `userId`, `vaultId`, `entryId` als je 4 Byte). Mit KAN-39 sind Tresor- und Eintrags-ID UUIDs (je 16 Byte); die Benutzer-ID
bleibt 4 Byte. Die Formatversion bleibt **1**, weil nachweislich keine Daten im alten Format existieren: Kein Code hat je ein Schlüsselpaket, einen Tresor oder einen Eintrag gespeichert
(die Tresor-API gab es damals nicht, das Frontend nutzte ein Demo-Repository im RAM); die Entwicklungsdatenbank hatte 0 Tresore, 0 Einträge und keine Schlüsselpakete; und die Migration 002 **bricht ab**,
falls doch Tresore, Einträge oder ein Schlüsselpaket vorhanden sind (Abschnitt 11). Das alte Format wird nirgends mehr gelesen. Alle Tests und Referenzvektoren wurden auf das neue AAD umgestellt.

---

## 11. Migration 002 – UUID-IDs, Formatversion, Revision

Datei: `database/migrations/002_uuid_ids_revision.sql`; Zielzustand: `database/schema.sql` (frische Installationen brauchen die Migration nicht).
Bringt eine Datenbank im Stand von Schema/Migration 001 auf den Stand von Abschnitt 9.7.

**Sicherheitsprüfung vor jeder Änderung** (ein Block, alles oder nichts, auch mit `mariadb --force`): Das Skript bricht mit einer Fehlermeldung ab, **bevor** eine Änderung passiert, wenn
`vaults` oder `vault_entries` Zeilen enthalten oder irgendein Benutzer ein Schlüsselpaket hat (`users.master_kdf_salt IS NOT NULL`). Grund: Die ID-Typen ändern sich (alte Zeilen ließen sich nicht verlustfrei umwandeln), und deren Chiffretext
wäre an das alte AAD gebunden. Ist die Datenbank schon vollständig migriert, meldet das Skript „bereits vollständig migriert“ und ändert nichts (auch nicht bei vorhandenen Daten).

**Reihenfolge der Änderungen:** Fremdschlüssel von `vault_entries` lösen → `vaults.PK_Vault_ID` auf `BINARY(16)` → Spalten `format_version`, `revision` (an derselben Stelle wie im frischen Schema) und ihre `CHECK`s →
`vault_entries.PK_VaultEntry_ID`/`FK_vault_id` auf `BINARY(16)`, Spalten und `CHECK`s (inkl. `is_favorite IS NULL`) → Fremdschlüssel mit `ON DELETE CASCADE` neu anlegen. Die bestehenden Indizes, `CHECK`s und Fremdschlüssel wurden geprüft; nur die ID-Spalten und der FK ändern sich.

**DDL ist in MariaDB nicht transaktional.** Bricht der Server mitten in den `ALTER`-Anweisungen ab, bleibt ein Zwischenzustand. Das Skript ist deshalb **wiederholbar** (`IF [NOT] EXISTS`, `MODIFY` ist idempotent): erneut ausführen, dann wird es vollständig abgeschlossen
(die Prüfung läuft dabei erneut). Ein „Zurück“-Skript gibt es nicht; Rückweg = Backup einspielen (`scripts/restore.sh`).

**Test:** `database/tests/test_migration_002.sh` (48 Prüfungen, nur gegen einen Wegwerf-Container, eigene Datenbanken mit Präfix `mig_`): baut eine Datenbank aus dem eingefrorenen Schema 001 (`database/tests/fixtures/schema_001.sql`) und migriert sie, baut eine zweite aus `schema.sql` und
**vergleicht** beide über `information_schema` (Spalten inkl. Reihenfolge, Typen, Defaults, Indizes, Constraints, Fremdschlüssel inkl. Regeln, `CHECK`-Klauseln, Engine/Collation); prüft den Abbruch (Tresor, Eintrag, Schlüsselpaket vorhanden: Exit-Code ≠ 0, Meldung, Schema und Zeilenzahlen unverändert, auch mit `--force`),
die Wiederholung (bereits migriert, auch mit Daten), die Fortsetzung nach einem Abbruch hinter **jeder** der 8 DDL-Anweisungen und das Verhalten des Zielschemas (Standardwerte, `CHECK`s, Fremdschlüssel, Kaskaden).

```bash
docker run -d --name pivault-test-db -p 127.0.0.1:33306:3306 -e MARIADB_DATABASE=pivault_test -e MARIADB_USER=pivault_test \
  -e MARIADB_PASSWORD=testpass -e MARIADB_ROOT_PASSWORD=rootpass \
  -v "$PWD/database/schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" mariadb:11.4
bash database/tests/test_migration_002.sh pivault-test-db rootpass
docker rm -f pivault-test-db
```

**Ausführung auf einer bestehenden Datenbank (Entwicklungsrechner oder später Raspberry Pi)** – auf dem Raspberry Pi **erst nach Freigabe** und nach einem erfolgreichen Test auf dem Entwicklungsrechner:

```bash
# 1. Backend stoppen (keine parallelen Schreibzugriffe) und Backup anlegen
docker compose stop backend
bash scripts/backup.sh
# 2. Zustand prüfen: beide Zahlen müssen 0 sein (sonst bricht das Skript ohnehin ab)
docker compose exec -T database sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" -e "SELECT (SELECT COUNT(*) FROM vaults), (SELECT COUNT(*) FROM vault_entries), (SELECT COUNT(*) FROM users WHERE master_kdf_salt IS NOT NULL)"'
# 3. Migration (als root)
docker compose exec -T database sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' < database/migrations/002_uuid_ids_revision.sql
# 4. Ergebnis prüfen (erwartet: binary(16), format_version, revision) und neues Backend starten
docker compose exec -T database sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" -e "SHOW CREATE TABLE vaults\G"'
docker compose up --build -d
```

Die Reihenfolge Migration → neues Backend ist wichtig: Das neue Backend erwartet das neue Schema. Das alte Backend greift nie auf `vaults`/`vault_entries` zu und läuft mit beiden Ständen.
Bei einer Fehlermeldung des Skripts: nichts ändern, Ursache lesen (Meldung nennt den Grund), bei Teilzustand das Skript einfach erneut ausführen.

---

*Ende der Dokumentation. Pflege-Hinweis: Wenn sich Dateien, Imports oder Sicherheitsmechanismen ändern, bitte die
Abschnitte 3 (Matrix), 5 (Dateien) und 6 (Graphen) mitpflegen.*
