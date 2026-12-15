# PiVault – Testbericht (Backend-Unittests)

| | |
|---|---|
| **Datum der Ausführung** | 24.11.2026 |
| **Ausgeführt auf** | Raspberry Pi 5 (ARM64), Docker |
| **Testumgebung** | `python:3.13-slim` (Wegwerf-Container), `pytest 9.2.0`, `httpx 0.28.1` (aus `backend/requirements-dev.txt`) |
| **Datenbank** | MariaDB 11.4.13 im Wegwerf-Container `pivault-test-db`, Datenbank `pivault_test`, Schema aus `database/schema.sql` (keine Mocks) |
| **Befehl** | `pytest -q -p no:cacheprovider` in `backend/` |
| **Ergebnis** | **149 bestanden, 0 fehlgeschlagen, 0 übersprungen, 1 Warnung** |
| **Laufzeit** | 30,37 Sekunden |

> **Quelle der Angaben:** Das Gesamtergebnis (`149 passed, 1 warning in 30.37s`) stammt aus der tatsächlichen Ausführung
> auf dem Pi. Die Beschreibung der einzelnen Tests stammt aus dem Quelltext in `backend/tests/`. Weil `pytest -q` keine
> Einzelergebnisse ausgibt, gilt „bestanden“ für jeden einzelnen Test, weil kein Test als fehlgeschlagen gemeldet wurde.

## 1. Zusammenfassung

Alle 149 Testfälle des Backends laufen fehlerfrei durch. Die Tests prüfen gegen eine **echte MariaDB** (nicht gemockt) die
Registrierung, die Anmeldung, die Sessions, Logout, den CSRF- und Origin-Schutz, Rate-Limiting, die Brute-Force-Bremse
ohne Aussperr-DoS, Request-Limits, Sicherheitsheader, Host-Validierung, das Laden des DB-Passworts aus einer Datei sowie
den Health-Endpunkt.

| Testdatei | Testfunktionen | Testfälle (inkl. Parametrisierung) | Schwerpunkt |
|---|---:|---:|---|
| `tests/test_auth.py` | 63 | **118** | Registrierung, Anmeldung, Sessions, `/me`, Logout, CSRF/Origin, Krypto-Helfer |
| `tests/test_lockout_dos.py` | 15 | **15** | Schutz vor Aussperr-DoS, IP-Normalisierung, Speicher des Limiters |
| `tests/test_security_hardening.py` | 14 | **14** | Rate-Limits, Größenlimit, Fehlerbehandlung, Header, Host, DB-Passwort, Hash-Parallelität |
| `tests/test_health.py` | 2 | **2** | Health-Endpunkt (DB erreichbar / nicht erreichbar) |
| **Summe** | **94** | **149** | |

Die Differenz zwischen 94 Funktionen und 149 Testfällen entsteht durch `@pytest.mark.parametrize`: Ein Test läuft dann
einmal je Parameterwert (z. B. 17 ungültige Registrierungs-Eingaben, 12 Origin-Kombinationen).

### Wichtigste Aussagen

- Passwörter werden nur als **Argon2id-Hash** gespeichert; das Klartextpasswort steht in keiner Spalte und in keiner Antwort.
- Das **Session-Token** steht nie in der Datenbank, nur sein SHA-256-Hash; Ablauf (absolut) und Inaktivität werden erzwungen.
- **CSRF-Schutz** gilt für alle schreibenden Methoden (`POST`, `PUT`, `PATCH`, `DELETE`); fremde Origins werden abgewiesen.
- Ein Angreifer kann ein **fremdes Konto nicht sperren**: Fehlversuche bremsen nur die Kombination aus eigener IP und Benutzername.
- Fehlermeldungen verraten **nicht**, ob ein Konto existiert, welches Feld vergeben ist oder ob ein Konto gesperrt ist.
- Fehler und Validierungsmeldungen geben **keine eingegebenen Werte** (z. B. Passwörter) zurück.

## 2. Warnung

```
fastapi/testclient.py:1: StarletteDeprecationWarning: Using `httpx` with `starlette.testclient`
is deprecated; install `httpx2` instead.
```

Das ist eine Hinweis-Warnung der Test-Bibliothek (Starlette/FastAPI) auf ein künftiges Test-HTTP-Paket. Sie betrifft nur den
Testaufbau, nicht den PiVault-Code, und beeinflusst kein Ergebnis. Empfehlung: bei einem späteren Abhängigkeits-Update
beobachten.

## 3. Ergebnisse im Detail

Legende: ✅ bestanden. Die Zahl in Klammern ist die Anzahl der Testfälle bei Parametrisierung.

### 3.1 `test_auth.py` – 118 Testfälle

#### Registrierung (`TestRegister`, 37 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_success` | `201`; Antwort enthält genau `id, username, first_name, last_name, email, email_verified`; `email_verified=false`; Konto `active`; Tresor-Schlüsselfelder bleiben `NULL`; `Cache-Control: no-store` | ✅ |
| `test_registration_creates_no_session` | Registrierung setzt kein Cookie und legt keine Session an | ✅ |
| `test_password_stored_only_as_argon2id_hash` | `password_hash` beginnt mit `$argon2id$`; Klartextpasswort steht in keiner Spalte | ✅ |
| `test_response_never_contains_password_or_hash` | Antwort enthält weder Passwort noch Hash noch das Wort „password“ | ✅ |
| `test_duplicate_email_or_username` (2) | Doppelte E-Mail bzw. doppelter Benutzername (auch in anderer Groß-/Kleinschreibung) → `409`; Meldung verrät nicht, welches Feld vergeben ist; nur 1 Benutzer in der DB | ✅ ✅ |
| `test_invalid_input_rejected` (17) | `422` und kein Benutzer angelegt bei: Passwort zu kurz (`kurz`, 11 Zeichen), zu lang (129), mit NUL-Zeichen; E-Mail `keine-email`, `a@b`, zu lang; Benutzername zu kurz/zu lang (51), mit Leerzeichen, mit `@`, mit Punkt am Anfang, `<script>`; Vorname leer bzw. nur Leerzeichen, mit Steuerzeichen; Nachname zu lang (101). Eingegebene Werte werden nicht zurückgespiegelt; Fehler haben genau die Felder `field` und `message` | ✅ ×17 |
| `test_validation_error_does_not_echo_password` | Fehlermeldung enthält das eingegebene Passwort nicht; Feld ist `password` | ✅ |
| `test_missing_field` (5) | Fehlt `username`, `first_name`, `last_name`, `email` oder `password` → `422` mit passendem Feldnamen | ✅ ×5 |
| `test_unknown_field_rejected` | Unbekanntes Feld (z. B. `account_status="admin"`) → `422` (kein Einschleusen von Rechten) | ✅ |
| `test_master_password_fields_cannot_be_set_via_register` | `master_password`/`master_kdf_salt` lassen sich über die Registrierung nicht setzen | ✅ |
| `test_malformed_body` (3) | Kein JSON, `[]` und leerer Body → `422` | ✅ ×3 |
| `test_non_json_content_type_rejected` | `text/plain` → `422` | ✅ |
| `test_email_is_normalized` | `"  Anna@EXAMPLE.org "` wird zu `anna@example.org` gespeichert | ✅ |
| `test_unicode_names_and_password` | Umlaute und Sonderzeichen in Namen und Passwort funktionieren bis zur Anmeldung | ✅ |

#### Anmeldung (`TestLogin`, 22 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_login_with_email_or_username` (5) | Anmeldung per E-Mail oder Benutzername, auch in anderer Schreibweise und mit Leerzeichen; Antwort ohne Passwort/Hash; CSRF-Token hat 64 Zeichen | ✅ ×5 |
| `test_wrong_password_and_unknown_user_have_identical_response` | Falsches Passwort und unbekannter Benutzer liefern **dieselbe** Antwort (`401`), kein Cookie (kein Hinweis auf vorhandene Konten) | ✅ |
| `test_failed_login_creates_no_session` | Fehlgeschlagene Anmeldung legt keine Session an | ✅ |
| `test_login_updates_last_login_at` | Erfolgreiche Anmeldung setzt `last_login_at` auf die aktuelle Zeit | ✅ |
| `test_failed_login_does_not_update_last_login_at` | Fehlgeschlagene Anmeldung ändert `last_login_at` nicht | ✅ |
| `test_invalid_login_input` (6) | Leerer Body, fehlendes Feld, leere Felder, Passwort mit 129 Zeichen → `422` | ✅ ×6 |
| `test_password_hash_cannot_be_used_as_password` | Der gespeicherte Hash taugt nicht als Passwort (`401`) | ✅ |
| `test_inactive_account_blocked` (3) | Kontostatus `locked`, `disabled`, beliebiger anderer Wert → `403`, kein Cookie, keine Session | ✅ ×3 |
| `test_locked_until_in_future_blocks_login` | `locked_until` in der Zukunft → `403`, keine Session | ✅ |
| `test_locked_until_in_past_allows_login` | `locked_until` in der Vergangenheit → Anmeldung möglich | ✅ |
| `test_locked_account_with_wrong_password_looks_like_wrong_password` | Gesperrtes Konto mit falschem Passwort → `401` (Sperrstatus wird ohne korrektes Passwort nicht verraten) | ✅ |

#### Sessions und Cookie (`TestSession`, 7 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_session_created_with_token_hash_only` | Gespeichert ist nur der SHA-256-Hash (32 Byte); rohes Token steht weder in der DB noch in der Antwort; `user_agent` und `ip_address` werden erfasst; Ablaufzeit = konfigurierte Lebensdauer | ✅ |
| `test_token_has_at_least_32_bytes_and_is_unique` | Tokens sind eindeutig und mindestens 43 Zeichen (32 Byte, base64url) | ✅ |
| `test_cookie_flags` | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` = Sessiondauer, ohne `Domain`; lokal ohne `Secure` | ✅ |
| `test_cookie_secure_flag_configurable` | Mit `cookie_secure=true` wird das Cookie mit `Secure` gesetzt | ✅ |
| `test_relogin_replaces_previous_session_of_same_browser` | Erneutes Anmelden ersetzt die alte Session; das alte Token ist ungültig | ✅ |
| `test_login_cleans_up_expired_sessions` | Beim Anmelden werden abgelaufene Sessions gelöscht | ✅ |
| `test_sessions_of_two_users_are_independent` | Sessions zweier Benutzer sind voneinander getrennt | ✅ |

#### Aktueller Benutzer (`TestMe`, 15 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_without_session` | Ohne Session `401` „Nicht angemeldet.“ | ✅ |
| `test_with_valid_session` | `200`; enthält Benutzerdaten und das gleiche CSRF-Token wie beim Login; **keine** Felder `password`, `argon2`, `vault_key`, `kdf`; `no-store` | ✅ |
| `test_invalid_cookie_is_rejected_and_cleared` | Ungültiges Cookie → `401` und Cookie wird gelöscht (`Max-Age=0`) | ✅ |
| `test_garbage_cookie_values` (4) | Leerer, kurzer, nicht-ASCII- und 5000 Zeichen langer Cookiewert → `401` | ✅ ×4 |
| `test_non_ascii_variant_of_valid_token_is_rejected` | Gültiges Token plus ein Nicht-ASCII-Zeichen wird abgewiesen | ✅ |
| `test_expired_session_rejected_and_deleted` | Abgelaufene Session → `401`, Cookie gelöscht, Zeile in der DB gelöscht | ✅ |
| `test_session_expiring_in_future_is_valid` | Noch nicht abgelaufene Session ist gültig | ✅ |
| `test_idle_timeout` | Nach Überschreiten des Inaktivitäts-Timeouts `401` und Session gelöscht | ✅ |
| `test_activity_within_idle_timeout_extends_activity_but_not_expiry` | Aktivität verlängert `last_activity`, **nicht** die feste Ablaufzeit | ✅ |
| `test_absolute_expiry_cannot_be_extended_by_activity` | Die absolute Lebensdauer lässt sich durch Aktivität nicht verlängern | ✅ |
| `test_blocked_account_loses_access` | Wird das Konto gesperrt, verliert die bestehende Session den Zugriff | ✅ |
| `test_deleted_user_invalidates_session` | Wird der Benutzer gelöscht, ist die Session ungültig | ✅ |

#### Abmeldung (`TestLogout`, 6 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_logout_deletes_session_and_cookie` | `204`, Cookie gelöscht, Session gelöscht, danach `401` | ✅ |
| `test_old_token_is_invalid_after_logout` | Das alte Token ist nach dem Logout unbrauchbar | ✅ |
| `test_logout_requires_csrf_token` | Ohne CSRF-Token `403`; Session bleibt bestehen | ✅ |
| `test_logout_with_wrong_csrf_token` | Falsches oder abgeschnittenes CSRF-Token → `403` | ✅ |
| `test_logout_without_session_is_idempotent` | Logout ohne Session → `204`, Cookie wird entfernt | ✅ |
| `test_logout_only_ends_own_session` | Logout beendet nur die eigene Session | ✅ |

#### CSRF und Origin (`TestCsrf`, 28 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_csrf_token_is_bound_to_session` | CSRF-Token gehört zu genau einer Session; das einer anderen Session gilt nicht | ✅ |
| `test_protected_write_routes_require_csrf` (4) | Schreibende Methoden `POST/PUT/PATCH/DELETE` auf einer geschützten Route: ohne oder mit falschem Token `403`, mit richtigem Token `200` | ✅ ×4 |
| `test_protected_read_route_needs_no_csrf_token` | Lesender Zugriff (`GET`) braucht kein CSRF-Token | ✅ |
| `test_protected_routes_require_authentication` (5) | Alle fünf Methoden ohne Anmeldung → `401` | ✅ ×5 |
| `test_protected_route_rejects_invalid_session_even_with_csrf_header` | Ungültige Session wird trotz CSRF-Header abgewiesen (`401`) | ✅ |
| `test_foreign_origin_is_rejected` (12) | Login, Registrierung und Logout (3 Pfade) mit fremden Origins (`evil.example`, Subdomain-Trick, `null`, falscher Port) → `403` | ✅ ×12 |
| `test_foreign_origin_cannot_use_session_even_with_valid_csrf_token` | Auch mit gültigem CSRF-Token wird ein fremder Origin abgewiesen; Session bleibt | ✅ |
| `test_same_origin_is_allowed` | Gleicher Origin wird akzeptiert | ✅ |
| `test_configured_cors_origin_is_allowed` | In `CORS_ORIGINS` konfigurierter Origin wird akzeptiert | ✅ |
| `test_origin_not_checked_for_safe_methods` | Lesende Anfragen (`GET`) werden nicht per Origin geprüft | ✅ |

#### Sicherheitsfunktionen (`TestSecurityHelpers`, 3 Testfälle)

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_hash_is_argon2id_and_salted` | Argon2id, zufälliges Salt (gleiches Passwort → verschiedene Hashes), korrekte/falsche Prüfung, ungültiger Hash wird abgelehnt | ✅ |
| `test_unicode_normalization` | Zusammengesetzte und zerlegte Unicode-Schreibweise (`é`) ergeben dasselbe Ergebnis (NFKC) | ✅ |
| `test_session_token_properties` | Token ≥ 43 Zeichen, eindeutig; Hash ist SHA-256 mit 32 Byte | ✅ |

### 3.2 `test_lockout_dos.py` – 15 Testfälle

Ziel: Ein Angreifer darf fremde Konten nicht aussperren. (Client-IPs werden über `X-Forwarded-For` simuliert.)

| Klasse / Test | Prüft | Ergebnis |
|---|---|:---:|
| **Angreifer kann Besitzer nicht aussperren** | | |
| `test_failed_logins_from_other_ip_do_not_block_owner` | 20 Fehlversuche einer fremden IP; der Besitzer kann sich von seiner IP anmelden; `locked_until` bleibt `NULL` | ✅ |
| `test_failed_logins_do_not_end_existing_session` | Fehlversuche beenden eine bestehende Session nicht | ✅ |
| `test_failed_logins_never_set_locked_until` | Fehlversuche setzen nie `locked_until` | ✅ |
| `test_manual_lock_is_not_extended_by_failed_logins` | Eine manuelle Sperre wird durch Fehlversuche nicht verlängert | ✅ |
| **Brute-Force-Bremse** | | |
| `test_same_ip_and_identifier_is_blocked_after_max_failures` | Nach 5 Fehlversuchen: `429` mit `Retry-After`, auch mit richtigem Passwort | ✅ |
| `test_block_applies_to_identifier_variants_of_same_text` | Die Bremse gilt auch für Schreibvarianten (Groß-/Kleinschreibung, Leerzeichen) | ✅ |
| `test_unknown_identifier_behaves_identically` | Bekannte und unbekannte Benutzer verhalten sich identisch (`401` ×5, dann `429`) | ✅ |
| `test_successful_login_resets_counter` | Erfolgreiche Anmeldung setzt den Zähler zurück | ✅ |
| `test_block_expires_after_window` | Nach Ablauf des Zeitfensters ist die Sperre aufgehoben | ✅ |
| `test_old_failures_do_not_accumulate` | Alte Fehlversuche außerhalb des Fensters werden nicht mitgezählt | ✅ |
| `test_other_account_from_same_ip_is_not_blocked` | Ein anderes Konto von derselben IP bleibt nutzbar | ✅ |
| **IP-Normalisierung** | | |
| `test_ipv6_addresses_in_same_64_share_limits` | IPv6-Adressen im selben /64-Präfix teilen sich das Limit (kein Umgehen durch Adresswechsel) | ✅ |
| `test_different_ipv6_prefixes_are_independent` | Verschiedene IPv6-Präfixe sind voneinander unabhängig | ✅ |
| `test_forged_leading_forwarded_for_entries_are_ignored` | Vom Client vorangestellte `X-Forwarded-For`-Einträge werden ignoriert (maßgeblich ist der letzte, von Apache gesetzte) | ✅ |
| **Speicher des Limiters** | | |
| `test_idle_keys_are_pruned` | 1000 Schlüssel werden nach Ablauf automatisch bereinigt (kein unbegrenztes Wachstum) | ✅ |

### 3.3 `test_security_hardening.py` – 14 Testfälle

| Klasse / Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_login_rate_limiting_ip` | 5 Logins/Minute erlaubt, der 6. → `429` mit `Retry-After` | ✅ |
| `test_register_rate_limiting_ip` | 3 Registrierungen/5 Minuten erlaubt, die 4. → `429` | ✅ |
| `test_failed_logins_block_only_the_attacking_ip_not_the_account` | Fehlversuche bremsen nur IP + Benutzername; das Konto bleibt von anderer IP nutzbar | ✅ |
| `test_manually_locked_account_is_rejected_with_403` | Manuelle Sperre (`locked_until`) → `403` nach korrektem Passwort | ✅ |
| `test_successful_login_resets_failed_attempts` | Erfolgreiche Anmeldung nach einem Fehlversuch funktioniert | ✅ |
| `test_oversized_payload_rejected` | Body über dem Limit (1 MB) → `413` | ✅ |
| `test_streamed_oversized_payload_without_content_length_rejected` | Auch gestreamte Bodys ohne `Content-Length` → `413` statt `400` | ✅ |
| `test_unhandled_exception_returns_generic_500_without_internals` | Unerwarteter Fehler → `500` „Interner Serverfehler.“; keine Fehlermeldung, kein Stacktrace, kein Passwort in der Antwort | ✅ |
| `test_security_headers_present_on_api` | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` | ✅ |
| `test_docs_endpoints_disabled_in_production` | `/api/docs` und `/api/openapi.json` sind in Produktion `404` | ✅ |
| `test_disallowed_host_header_rejected` | Nicht erlaubter `Host`-Header → `400` | ✅ |
| `test_db_password_file_resolution` | DB-Passwort wird aus einer Datei gelesen (Docker Secret) | ✅ |
| `test_db_password_fallback_when_file_unset` | Ohne Datei gilt das Passwort aus der Umgebung | ✅ |
| `test_concurrent_argon2_operations_are_limited` | Gleichzeitige Hash-Operationen sind auf das Limit begrenzt (RAM-Schutz auf dem Pi) | ✅ |

### 3.4 `test_health.py` – 2 Testfälle

| Test | Prüft | Ergebnis |
|---|---|:---:|
| `test_health_ok` | `GET /api/health` → `200` `{"status":"ok","database":"ok"}` | ✅ |
| `test_health_reports_database_failure` | Fällt die DB aus → `503` `{"status":"error","database":"unavailable"}` | ✅ |

## 4. Abdeckung der Sicherheitsmaßnahmen durch Tests

| Maßnahme | Durch Tests abgesichert? | Wo |
|---|:---:|---|
| Argon2id-Hashing des Login-Passworts | ✅ | `test_auth.py` (`TestRegister`, `TestSecurityHelpers`) |
| Kein Klartext in DB und Antworten | ✅ | `TestRegister`, `TestLogin`, `TestMe` |
| Session-Token nur als Hash gespeichert | ✅ | `TestSession` |
| Session-Ablauf und Inaktivität | ✅ | `TestMe` |
| Cookie-Flags (`HttpOnly`, `SameSite`, `Secure`) | ✅ | `TestSession` |
| CSRF-Schutz | ✅ | `TestCsrf`, `TestLogout` |
| Origin-Prüfung | ✅ | `TestCsrf` |
| Rate-Limiting Login/Registrierung | ✅ | `test_security_hardening.py`, `test_lockout_dos.py` |
| Kein Aussperren fremder Konten | ✅ | `test_lockout_dos.py` |
| Schutz vor Benutzer-Enumeration | ✅ | `TestLogin`, `test_lockout_dos.py` |
| Eingabevalidierung | ✅ | `TestRegister`, `TestLogin` |
| Request-Größenlimit | ✅ | `test_security_hardening.py` |
| Generische Fehlerantworten ohne Interna | ✅ | `test_security_hardening.py` |
| Sicherheitsheader der API | ✅ | `test_security_hardening.py` |
| Host-Validierung, deaktivierte Docs | ✅ | `test_security_hardening.py` |
| Begrenzung gleichzeitiger Hash-Operationen | ✅ | `test_security_hardening.py` |
| DB-Passwort aus Datei | ✅ | `test_security_hardening.py` |

## 5. Nicht abgedeckt (Grenzen dieses Berichts)

- **Clientseitige Verschlüsselung, Masterpasswort und Tresor-API** sind nicht implementiert und daher nicht getestet. Dass die
  Tresor-Spalten bei der Registrierung `NULL` bleiben und nicht über die API setzbar sind, ist dagegen getestet.
- **Frontend:** Es gibt keine automatischen Tests. Geprüft werden dort `npm run type-check` und `npm run build`
  sowie manuelle Browser-Prüfungen (nicht Teil dieses Berichts).
- **Infrastruktur:** Die Konfiguration von Apache (TLS, CSP, HTTP→HTTPS-Redirect), die Docker-Netzsegmentierung, die
  Container-Härtung sowie `backup.sh`/`restore.sh` werden von diesen Tests nicht ausgeführt.
- **Testdatenbank:** Die Tests laufen gegen eine frisch aus `database/schema.sql` angelegte Datenbank. Ein Upgrade einer
  bestehenden Datenbank über `database/migrations/` wird nicht getestet.
- **Rate-Limiter:** Er arbeitet im Arbeitsspeicher eines Prozesses; Verhalten mit mehreren Uvicorn-Workern ist nicht Teil der Tests.
- **Last-/Penetrationstests:** Nicht durchgeführt. Die Tests belegen das erwartete Verhalten, ersetzen aber keine
  Sicherheitsprüfung durch Dritte.

## 6. Ausführung wiederholen

```bash
# 1. Test-Datenbank starten (Schema aus database/schema.sql, eigener Container)
docker run -d --name pivault-test-db -p 127.0.0.1:33306:3306 \
  -e MARIADB_DATABASE=pivault_test -e MARIADB_USER=pivault_test \
  -e MARIADB_PASSWORD=testpass -e MARIADB_ROOT_PASSWORD=rootpass \
  -v "$PWD/database/schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" \
  mariadb:11.4

# 2. Tests ausführen (Code nur lesend eingebunden)
docker run --rm --network host -v "$PWD/backend:/srv:ro" -w /srv \
  -e PYTHONDONTWRITEBYTECODE=1 \
  -e DB_HOST=127.0.0.1 -e DB_PORT=33306 -e DB_NAME=pivault_test \
  -e DB_USER=pivault_test -e DB_PASSWORD=testpass \
  python:3.13-slim sh -c "pip install -q -r requirements-dev.txt && pytest -q -p no:cacheprovider"

# 3. Aufräumen (entfernt nur den Test-Container)
docker rm -f pivault-test-db
```

Die Tests brechen absichtlich ab, wenn die Datenbank nicht `pivault_test` heißt: Sie löschen Benutzer und dürfen nie gegen die
Entwicklungsdatenbank laufen. Ausführliche Ausgabe mit allen Testnamen: `pytest -v`.
