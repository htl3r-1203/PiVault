# PiVault – Testbericht

Abschnitte 1–6: Backend-Unittests vom 24.11.2026 (historisch). Abschnitt 7: KAN-39 (15.12.2026). Abschnitt 8: Passwortverwaltung und Integration (22.12.2026).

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

> **Hinweis (Ergänzung KAN-39):** Die Abschnitte 1–6 dokumentieren unverändert den historischen Lauf vom 24.11.2026 mit
> 149 Testfällen. Die Ergebnisse nach der Tresor-API (KAN-39, 15.12.2026) stehen getrennt in **Abschnitt 7** und ersetzen
> diesen Bericht nicht.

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

---

## 7. Ergänzung KAN-39 – Tresor-API, Migration 002, Integrationsprüfung (15.12.2026)

Ausgeführt auf dem **Fedora-Entwicklungsrechner** (nicht auf dem Raspberry Pi), Branch `feature/KAN-39-rest-api`. Alle automatisierten Tests liefen gegen
Wegwerf-Datenbanken (MariaDB 11.4.13, Datenbank `pivault_test`, keine Mocks), nie gegen die Entwicklungsdatenbank.
Die Abschnitte 1–6 oben (149 Testfälle, Lauf vom 24.11.2026) bleiben unverändert; diese 149 Tests laufen im neuen Gesamtlauf unverändert mit.

### 7.1 Gesamtergebnis

| Prüfung | Ergebnis |
|---|---|
| Backend `pytest` (gesamt) | **453 bestanden**, 0 fehlgeschlagen (108,7 s; 149 bestehende + 304 neue) |
| Migrationstest `database/tests/test_migration_002.sh` | **48 bestanden**, 0 fehlgeschlagen |
| Frontend `npm test` (Vitest) | **306 bestanden**, 1 übersprungen (vorher 267) |
| Frontend `npm run type-check`, `npm run build`, `npm audit` | fehlerfrei, 0 Schwachstellen |
| Integrationsszenario über Apache → Backend → Datenbank (separater Teststack) | **34 von 34** Prüfungen bestanden |

### 7.2 Neue Backend-Testdateien (Tresor-API)

| Datei | Testfälle | Schwerpunkt |
|---|---:|---|
| `test_key_bundle.py` | 62 | Anlegen/Lesen, nie überschreiben (409), byte-genaue Speicherung, Längen und Kanonizität von base64url, strenge KDF-Parameter (kein `true`/`"1"`/`1.0`), unbekannte/fehlende Felder |
| `test_vaults_api.py` | 79 | CRUD, Revision (409 bei veraltet), Limit, ungültige IDs/Felder/Revisionen, Beschreibung nur vollständig, ID-Kollision ohne Besitzerhinweis, Kaskadenlöschen mit Benutzertrennung |
| `test_entries_api.py` | 83 | CRUD, Verschieben zwischen Tresoren, Limit über alle Tresore, Größenlimits (256 KiB, 413), kein Klartext-Favorit, Paginierung (Reihenfolge, Cursor, Byte-Budget, ungültige Parameter) |
| `test_vault_security.py` | 42 | 401 ohne Anmeldung für alle Routen, CSRF/Origin, Zugriff fremder Benutzer auf jedem Endpunkt (immer 404, Daten unverändert), `no-store` bei jedem Statuscode, keine Werte in Fehlern und Logs, Wächtertest für neue Routen |
| `test_vault_concurrency.py` | 38 | Threads mit Barriere: Bundle-Anlegen (genau ein Gewinner), gleiche ID, Anlegen am Limit, gleiche Revision, Löschen gegen Ändern, Tresor-Löschen gegen Anlegen, Verschieben gegen Zieltresor-Löschen, Benutzer unabhängig |

Gegenprobe: Ohne die Benutzersperre (`SELECT … FOR UPDATE`) scheitern 13 der Nebenläufigkeitstests, sie sind also wirksam.
Frontend: `uuid.test.ts` sowie erweiterte AAD-/Referenzvektor-Tests (alle vier Zwecke, manipulierte und ungültige UUIDs, Bytereihenfolge).

### 7.3 Migration 002 auf der lokalen Entwicklungsdatenbank

| Schritt | Ergebnis |
|---|---|
| Vorabprüfung | Tresore 0, Einträge 0, Schlüsselbundles 0 (Benutzer 2, Sessions 1) |
| Backup | `scripts/backup.sh` nach `~/pivault-backups/…` (außerhalb des Repositorys), Rechte `700`/`600`, 2 448 Byte, SHA-256 geprüft (OK) |
| Wiederherstellungstest | Einspielen in eine temporäre Datenbank im Wegwerf-Container: gleiche Zeilenzahlen, gleicher Hash über alle Benutzerdaten inkl. Passwort-Hashes; Datenbank danach gelöscht |
| Migration | „Migration 002 erfolgreich abgeschlossen.“, Exit-Code 0 |
| Schema-Vergleich | `information_schema` (Spalten inkl. Reihenfolge, Indizes, Constraints, Fremdschlüssel, CHECKs, Engine): **identisch** mit einem frisch aus `schema.sql` gebauten Schema |
| Benutzerdaten danach | Hash über alle Benutzerdaten **identisch** zu vorher (2 Benutzer, 1 Session) |

Wiederanlauf: Der Migrationstest bricht die Migration nach **jeder** der 8 DDL-Anweisungen ab und führt sie erneut aus; jedes Mal entsteht das frische Schema. Außerdem getestet: Abbruch ohne Änderung bei vorhandenem Tresor, Eintrag oder Schlüsselbundle (auch mit `--force`), Wiederholung bei bereits migrierter Datenbank (auch mit Daten).

### 7.4 Integrationsprüfung des Docker-Stacks

- Images neu gebaut, Stack gestartet (`docker compose up --build -d`, keine Volumes gelöscht): `frontend`, `backend`, `database` alle **healthy**; `/api/health` liefert `{"status":"ok","database":"ok"}` mit `Cache-Control: no-store`.
- Registrierung, Anmeldung, `/api/auth/me` und Abmeldung gegen das migrierte Schema: erfolgreich (nach Abmeldung 401).
- Separater Teststack (eigener Compose-Projektname, andere Ports, Datenbank im RAM, frische Installation aus `schema.sql` mit den eingeschränkten Rechten aus `privileges.sh`): Szenario mit synthetischen Daten über Apache (`PUT`/`DELETE`, 256-KiB-Eintrag, 413, Paginierung, Verschieben, Mandantentrennung, Fehlerheader) **34/34**. Stack danach abgebaut.
- Browser (Anmeldung, Dashboard, Eintragsformular mit **Passwortgenerator**): Generator liefert ein 20-stelliges Passwort („Sehr stark“), das Dashboard zeigt weiterhin den Demo-Modus. Alle Netzwerkanfragen des Browsers waren erfolgreich (einzige 401: die erwartete Sitzungsabfrage vor der Anmeldung).
- Container-Logs (Backend, Frontend, Datenbank): keine Fehler; die Datenbank meldet nur bekannte Umgebungswarnungen (`io_uring`, `memory.pressure`).
- Zeitzone: Backend- und Datenbank-Container laufen in UTC; `compose.yaml` legt dies jetzt mit `TZ: UTC` ausdrücklich fest.

### 7.5 Grenzen dieser Ergänzung

- ~~Die REST-API ist nicht mit einer produktiven clientseitigen Passwortverwaltung verbunden.~~ **Erledigt durch Abschnitt 8** (verschlüsselte Passwortverwaltung, Ende-zu-Ende-Prüfungen).
- Eine Browser-**Konsole** wurde nicht separat aufgezeichnet; geprüft wurden Netzwerkanfragen, Oberfläche und Container-Logs.
- Migration 002 und die Tresor-API wurden **nicht auf dem Raspberry Pi** ausgeführt oder getestet.
- Lasttests mit vielen gleichzeitigen Benutzern und Messungen auf dem Pi stehen aus. Ein einzelner Benutzer kann mit sehr vielen gleichzeitigen schreibenden Anfragen den Verbindungspool (15 Verbindungen) kurzzeitig auslasten.

---

## 8. Ergänzung Passwortverwaltung und Integration (22.12.2026)

Geprüfter Stand: Branch `integration/abschluss` = `feature/vault-integration` (1a315a2) + `feature/infrastructure`
(88ab828) + `mark` (a630e5c), dazu die noch nicht committete Sicherheitskorrektur aus Abschnitt 8.3. Ausgeführt auf dem
Fedora-Entwicklungsrechner (x86_64, Docker). Ausschließlich synthetische Testdaten.

**Nachweisstufen:** *umgesetzt* (Code vorhanden) · *automatisiert getestet* (Vitest/pytest) · *im Labor nachgewiesen*
(Laborprüfung: isolierter Docker-Stack bzw. Pi-Labor) · *produktiv abgenommen* (Endabnahme mit KAN-47 im kontrollierten
Abnahme-Deployment auf dem Pi; Voraussetzung für die allgemeine Benutzerfreigabe). Die Stufe „produktiv abgenommen“
erreicht **kein** Punkt dieses Abschnitts; KAN-47 und die produktive Sicherheitsabnahme stehen aus (Testplan
`docs/KAN-47-Testplan.md`).

### 8.1 Gesamtergebnis

| Prüfung | Ergebnis |
|---|---|
| Frontend `npm test` (Vitest, 15 Dateien) | **384 bestanden, 1 übersprungen** (KDF-Benchmark, nur mit `KDF_BENCH=1`) |
| Frontend `npm run type-check`, `npm run build` | fehlerfrei |
| `npm audit` | 0 Schwachstellen |
| Backend `pytest -q -p no:cacheprovider` (Wegwerf-MariaDB 11.4) | **453 bestanden**, 3 Warnungen (doppelte OpenAPI-ID der Testroute) |
| `bash database/tests/test_migration_002.sh` gegen `pivault-test-db` | **48 bestanden, 0 fehlgeschlagen** |
| derselbe Test gegen die verschlüsselte Integrations-DB (Abschnitt 8.4) | **48 bestanden, 0 fehlgeschlagen** |
| `docker compose config -q`: Basis, +Tailnet, +Verschlüsselung, beide Overlays, `infra/compose.lab.yaml` | alle gültig |
| `git diff --check` (Arbeitsbaum und Integrationsdiff) | keine Fehler |

Frontend-Tests je Datei: `aesGcm` 57, `argon2` 34 (+1 übersprungen), `encoding` 25, `format` 48, `kdfFailure` 2,
`kdfParams` 54, `keyWrap` 23, `random` 10, `uuid` 24, `vectors` 11, `passwordGenerator` 18,
`encryptedVaultRepository` 20, `keyManager` 25, `vaultLock` 26, `pageRestore` 7. Backend je Datei: `test_auth` 118, `test_entries_api`
83, `test_health` 2, `test_key_bundle` 62, `test_lockout_dos` 15, `test_security_hardening` 14,
`test_vault_concurrency` 38, `test_vault_security` 42, `test_vaults_api` 79.

### 8.2 Ende-zu-Ende-Prüfungen der Passwortverwaltung (Stand 1a315a2, Entwicklungsstack)

Vor der Integration auf dem Docker-Stack des Entwicklungsrechners mit Chromium durchgeführt (*im Labor nachgewiesen*):

| Prüfung | Ergebnis |
|---|---|
| Keine Klartexte in API-Requests (Request-Bodies) | 26 synthetische Geheimnisse, 0 Treffer |
| Keine Klartexte in Datenbank (Dump roh und hexadezimal) und Container-Logs | 0 Treffer, Positivkontrolle bestanden |
| Persistenter Browser-Speicher (localStorage, sessionStorage, IndexedDB, für JS lesbare Cookies, Cache Storage) | keine sensiblen Daten |
| Manipulationserkennung (Nonce bzw. Tag in der DB um ein Byte geändert) | Eintrag bzw. Tresor als nicht lesbar markiert |
| Benutzertrennung (fremde IDs 404, Schreiben ohne passendes CSRF-Token 403, Benutzerwechsel in anderem Tab) | Schlüssel und Daten verworfen |
| Automatische Sperre (simulierte Uhr) und Sperre bei Rückkehr in den Vordergrund | gesperrt nach ca. 9 s bzw. 14 ms |
| Parallele Einrichtung (201/409) und Revisionskonflikte | nichts überschrieben |

### 8.3 Fehlermeldung „Masterpasswort-Sperre bei interner Navigation“ und Back/Forward-Cache

**Meldung:** Nach Login → Dashboard ohne Masterpasswort sei über die Seitenleiste „Tresore“ die Tresoroberfläche nutzbar
gewesen; nach Neuladen sei die Abfrage wieder erschienen (localhost:8020, Chrome).

Es sind zwei Befunde zu unterscheiden.

**Befund A – gemeldeter Navigationsfehler innerhalb einer geladenen Seite: nicht reproduzierbar.** Geprüft wurden
Seitenleiste, direkte URLs, Zurück/Vor innerhalb desselben Dokuments, schnelle Routenwechsel, Neuladen, Einstellungen →
Tresorrouten, manuelle und automatische Sperre, Abmelden/Anmelden und Benutzerwechsel, in Tests und im Browser; in keinem
Fall erschien eine Tresoransicht oder ein Tresorinhalt. Auf localhost:8020 lief zum Zeitpunkt der Meldung der Stand
1a315a2 mit Masterpasswort-Dialog und Ansichtssperre. Die Zugriffslogs des gemeldeten Kontos zeigen zwischen Anmeldung
und Einrichtung des Masterpassworts keine einzige Anfrage an `/api/vaults` (die nachgeladenen Ansichtsmodule lädt der
Router, auch wenn die Ansicht gesperrt bleibt). Sie zeigen aber einzelne `/api/auth/me`-Aufrufe ohne Seitenabruf, also
Dokumente, die aus dem Browser-Cache wiederhergestellt wurden.

**Befund B – Back/Forward-Cache: reproduziert und behoben.** Verlässt man eine *entsperrte* Seite in ein neues Dokument
(Adresszeile, Seitenaufruf, Abmelden mit anschließender Seite) und kehrt mit „Zurück“ oder „Vor“ zurück, stellen Chrome
und Firefox das alte Dokument samt JavaScript-Zustand wieder her (`pageshow` mit `persisted = true`). Der Key-Manager war
weiter entsperrt, die entschlüsselten Daten sichtbar, auch nach dem Abmelden, nach Ablauf der Session, nach einem
Benutzerwechsel und offline. Erst ein Neuladen erzeugte ein frisches, gesperrtes Dokument. Das passt zum Muster „nach
Reload wieder gesperrt“ und zu den Logs, setzt aber ein zuvor entsperrtes Dokument im Verlauf des Tabs voraus. Ob es die
alleinige Ursache der Meldung war, lässt sich nachträglich nicht belegen; Befund A bleibt deshalb gesondert geführt
(manueller Nachtest: Abschnitt 8.5).

**Korrektur B** (`fix(security): Tresor beim Verlassen der Seite sperren (Back/Forward-Cache)`):
- `keyManager.ts`: `pagehide` sperrt synchron, bevor der Browser die Seite einfriert: Epoche erhöhen (laufende Vorgänge
  und Sessions ungültig), Schlüssel verwerfen, `onLock` (entschlüsselte Daten), Status `checking`, `restoring = true`.
  `pageshow` mit `persisted = true` prüft die Server-Session: ungültig → Benutzer verworfen, Weiterleitung zur Anmeldung;
  gültig → Schlüsselpaket des (ggf. neuen) Benutzers, Status `locked`, Masterpasswort nötig; Fehler → Status `error`
  „… Der Tresor bleibt gesperrt.“, „Erneut versuchen“ prüft die Session erneut. Normale Navigation über den Vue Router
  löst kein `pagehide` aus.
- `auth.ts`: `revalidateUser()` (`GET /api/auth/me`; 401 → abmelden und Anmeldung; Netzwerk- oder Serverfehler werden
  weitergereicht, nichts wird freigegeben).
- `AppLayout.vue`, `SidebarNav.vue`: Solange `restoring` gilt, sind auch Einstellungen und Benutzername verborgen.
- Sensible Formularzustände: Die Eingabefelder des Masterpasswort-Dialogs werden beim Zustandswechsel geleert; Tresor-
  und Eintragsformulare werden mit der Ansicht entfernt.

**Unit- und Komponententests B:** `keyManager.test.ts` (10 neue Tests: synchrone Sperre, gültige und ungültige Session,
Benutzerwechsel, Netzwerkfehler mit erneutem Versuch, Entsperren und Paketladen während `pagehide`, laufende
Tresoroperationen während `pagehide`, `pageshow` ohne `persisted` und andere Ereignisse, abgemeldeter Zustand) und
`router/__tests__/pageRestore.test.ts` (7 Tests: Layout während der Prüfung, `revalidateUser` bei 200/401/Netzwerk/500).
Gegenproben: ohne `pagehide`-Listener 7 von 25 Key-Manager-Tests fehlgeschlagen; ohne `restoring` in Layout und Sidebar 3
von 7; mit „nach gültiger Prüfung entsperrt“ statt gesperrt 4 von 25. Die Änderungen wurden danach zurückgenommen.

**Browsertests B** auf localhost:8020 mit zwei synthetischen Konten (`pv_bfc_a_…`, `pv_bfc_b_…`), Chromium 156 (Playwright,
neuer Headless-Modus), Google Chrome 158 und Firefox 161 (installiert, WebDriver BiDi). Playwright schaltet den
Back/Forward-Cache in Chromium per Startparameter und in seinem Firefox-Build per Voreinstellung ab; deshalb lief Chromium
ohne `--disable-back-forward-cache` und Firefox als installierter Browser. Jede Wiederherstellung ist über
`pageshow.persisted = true` und eine Dokument-ID belegt, die nur im Back/Forward-Cache erhalten bleibt. Geprüft wurde
sofort nach `pageshow` und 2,5 s später. Vorher: Stand e2c1ec1 mit Repository-Korrektur, ohne Korrektur B. Nachher: mit
Korrektur B (Bundle `index-sSOuYedJ.js`).

| Szenario | Chromium 156 vorher → nachher | Chrome 158 vorher → nachher | Firefox 161 vorher → nachher |
|---|---|---|---|
| 1 Entsperren, Seite verlassen, Zurück | Daten sichtbar → gesperrt, `/api/auth/me` geprüft | Daten sichtbar → gesperrt | Daten sichtbar → gesperrt |
| 2 Abmelden, Zurück | Daten und Benutzer sichtbar → Anmeldung | Daten sichtbar → Anmeldung | Daten sichtbar → Anmeldung |
| 3 Erneut entsperren, Vor, wieder Zurück | Daten sichtbar → gesperrt | Daten sichtbar → gesperrt | Daten sichtbar → gesperrt |
| 4 Session serverseitig abgelaufen | Daten sichtbar → Anmeldung | Daten sichtbar → Anmeldung | Daten sichtbar → Anmeldung |
| 5 Abmelden, als B anmelden, Zurück | Daten von A unter A → B gesperrt, keine Daten von A | ebenso | ebenso |
| 6 Offline wiederhergestellt | Daten sichtbar → gesperrt mit Fehler; nach Verbindung „Erneut versuchen“ → gesperrt → entsperrbar | ebenso | ebenso |
| 7a Entsperren läuft beim Verlassen | danach entsperrt mit Daten → gesperrt, keine Tresoranfrage | ebenso | nicht prüfbar: Firefox legt die Seite währenddessen nicht in den Cache |
| 7b Masterpasswort eingetippt, nicht abgeschickt | Feld gefüllt → leer | ebenso | ebenso |
| 8 Interne Navigation entsperrt (6 Seitenleisten-Wechsel, 3× Zurück, 2× Vor) | entsperrt, kein `pagehide` → unverändert | ebenso | ebenso |
| 9 Fremde Origin verlassen, Zurück (informativ) | nicht aus dem Cache (`IgnoreEventAndEvict`) → gesperrt | ebenso | Daten sichtbar → gesperrt |

Ergebnis vorher: in jedem Browser 7 bzw. 8 der 9 Sicherheitsszenarien unsicher; nachher alle prüfbaren Szenarien
bestanden. Ein Messfehler im Firefox-Skript bei Szenario 3 (Zählung der `pageshow`-Ereignisse) wurde korrigiert und das
Szenario wiederholt.

**HTTP-Header als Ergänzung (geprüft mit einem lokalen Testserver):** `Cache-Control: no-cache` verhindert die
Wiederherstellung weder in Chrome 158 noch in Firefox 161. Mit `no-store` legt Firefox die Seite nie in den
Back/Forward-Cache; Chrome tut es weiterhin, außer es hat sich zwischendurch ein Cookie geändert (Abmelden, Anmelden).
`no-store` für das HTML-Dokument (nicht für die gehashten Assets) ist damit eine sinnvolle Ergänzung, ersetzt die
Korrektur im Key-Manager aber nicht. Die Apache-Konfiguration gehört zum Infrastruktur-Strang und wurde nicht geändert;
Vorschlag: in `frontend/apache.conf` und `infra/tailnet.conf` für `index.html` `Cache-Control: no-store` statt bisher
keinem Header bzw. `no-cache`.

**Zusätzlich gefundene Lücke (Defense in Depth):** Die lesenden Repository-Operationen `load`, `getVault` und `getEntry` sendeten im
gesperrten Zustand je eine Anfrage an die API, bevor die Sitzung geprüft wurde. Übertragen wurde nur Chiffretext, das
Ergebnis wurde verworfen; die Sperre hing für diese Operationen aber an der vorgelagerten Prüfung in `useVault`.

**Korrektur der Repository-Lücke:**
- `encryptedVaultRepository.ts`: `assertCurrent` ist Pflichtparameter; jede Operation prüft die `KeySession` vor der
  ersten Anfrage und nach jedem asynchronen Schritt.
- `services/vault/index.ts`: übergibt `vaultApi` und `keyManager.assertCurrent` ausdrücklich.
- `router/routes.ts` (neu) und `router/index.ts`: Routentabelle und Guard ohne Verhaltensänderung ausgelagert, damit die
  Regressionstests die echte Routentabelle verwenden.

**Regressionstests der Repository-Lücke:**
- `encryptedVaultRepository.test.ts`, „gesperrt: keine Operation erreicht die API, auch nicht lesend“: vor der Korrektur
  **fehlgeschlagen** (5 statt 2 Anfragen), danach bestanden.
- `router/__tests__/vaultLock.test.ts` (26 Tests, echte Routen, `AppLayout`, `VaultGate`, Views und `useVault`):
  Login → Dashboard → Tresore, Dashboard → Alle Einträge/Favoriten, direkte Aufrufe, Einstellungen erreichbar,
  manuelle und automatische Sperre samt Zurück/Vor, schnelle Wechsel, Neuladen, Abmelden/Anmelden, Benutzerwechsel,
  alle Tresoroperationen in sechs nicht entsperrten Zuständen (kein `fetch`).
- Gegenprobe: Mit testweise abgeschalteter Ansichtssperre in `AppLayout.vue` schlugen 19 der 26 Tests fehl (erwartet:
  nur Positivkontrolle und die sechs Repository-Tests bleiben grün). Die Änderung wurde danach zurückgenommen.

### 8.4 Isolierter Integrationsstack mit beiden Overlays

Eigenes Compose-Projekt `pivault-int` mit `compose.yaml`, `infra/compose.encrypted.yaml` und `infra/compose.tailnet.yaml`,
eigener Env-Datei mit Zufallspasswörtern, eigenem Zufallsschlüssel (privates Verzeichnis 0700, Datei 0444, wie im
Laborskript) und eigenem externem Volume. Die Root-`.env` und der Entwicklungsstack blieben unberührt. HTTPS über
Tailscale war nicht Teil dieser Prüfung; der Stack lief auf `127.0.0.1:8080` (Secure Context über `localhost`).

| Prüfung | Ergebnis |
|---|---|
| Start mit beiden Overlays | alle drei Container healthy; Apache startet ohne `ssl/`; nur `127.0.0.1:8080` veröffentlicht |
| Zusammengeführte Konfiguration | Backend `COOKIE_SECURE=true`, `CORS_ORIGINS` nur `https://${TAILNET_FQDN}`; DB mit externem Volume und Schlüssel nur lesend |
| MariaDB-Verschlüsselung | `users`, `vaults`, `vault_entries`, `sessions` mit `CURRENT_KEY_VERSION=1`; `innodb_encrypt_tables=FORCE`, Redo, temporäre Dateien/Tabellen und Aria aktiv |
| Header hinter `tailnet.conf` | HSTS, CSP, `no-cache` auf `/`, `no-store` auf `/api`, `immutable` auf dem gehashten JS-Asset |
| Browser (Chromium): Login → Dashboard → Seitenleiste ohne Masterpasswort | in Einrichtung und gesperrtem Zustand jede Tresorroute gesperrt; Einstellungen erreichbar |
| Direkte URLs `/vaults`, `/favorites`, `/entries` (vollständiger Seitenaufruf) | gesperrt, kein Tresorinhalt |
| 20 Navigationsschritte inkl. schneller Wechsel und 5× Zurück/Vor (innerhalb desselben Dokuments) | 0 ungesperrte Tresorrouten, 0 Treffer des synthetischen Tresornamens |
| Einrichten, Tresor und Eintrag anlegen, Abmelden, erneut anmelden | gesperrt bis zur Eingabe des Masterpassworts, danach Daten entschlüsselt |
| Manuelle Sperre → alle Tresorrouten, 4× Zurück | gesperrt |
| Automatische Sperre (Uhr +6 min, `visibilitychange`) | nach ca. 50 ms gesperrt, alle Tresorrouten gesperrt |
| Benutzerwechsel (zweites synthetisches Konto) | Einrichtungsdialog, keine Daten des ersten Kontos |
| Browser-Speicher nach Benutzerwechsel | localStorage, sessionStorage, IndexedDB, Cache Storage leer; keine für JS lesbaren Cookies |
| Datenbank | 1 Tresor, 1 Eintrag, 0 Klartexttreffer; Nonce 12 Byte, Tag 16 Byte |
| Backend- und Apache-Logs | 0 Treffer für synthetische Klartexte und Masterpasswort |
| `scripts/backup.sh` mit `COMPOSE_PROJECT_NAME`/`COMPOSE_FILE`/`COMPOSE_ENV_FILES` | Backup erstellt, `sha256sum -c` OK, `gzip -t` OK, Datei 0600, Verzeichnis 0700 |
| Restore in frische Datenbank `restore_test` | Import fehlerfrei, vollständige Dumps identisch, wiederhergestellte Tabellen ebenfalls verschlüsselt |

### 8.5 Manuelle lokale Sicherheitsabnahme (22.12.2026)

Durchgeführt vom Entwickler im eigenen Browser auf localhost:8020 (Fedora, Entwicklungsstack) mit dem bereitgestellten
Stand inklusive beider Korrekturen (Bundle `index-sSOuYedJ.js`), nachdem alle PiVault-Tabs geschlossen waren.

| Nr. | Test | Ergebnis |
|---|---|---|
| 1 | Anmeldung | bestanden |
| 2 | Tresore (ohne Masterpasswort über die Seitenleiste) | bestanden: gesperrt |
| 3 | Alle Einträge | bestanden: gesperrt |
| 4 | Favoriten | bestanden: gesperrt |
| 5 | Entsperren | bestanden |
| 6 | Interne Navigation im entsperrten Zustand | bestanden: keine unnötige Sperre |
| 7 | Back/Forward-Cache (Seite verlassen bzw. abmelden, „Zurück“) | bestanden |
| 8 | Neuladen | bestanden: gesperrt |
| 9 | Manuelle Sperre | bestanden |
| 10 | Abmelden | bestanden |
| 11 | Automatische Sperre | bestanden |

**Einordnung:** Damit ist die *lokale* Sicherheitsabnahme auf dem Entwicklungsstack bestanden (Nachweisstufe *im Labor
nachgewiesen*). Sie ersetzt **nicht** die Endabnahme KAN-47 im kontrollierten Abnahme-Deployment auf dem Raspberry Pi
(echtes HTTPS über Tailscale, Migration 002, KAN-41, T1–T11 und Checkliste in `docs/KAN-47-Testplan.md`); die allgemeine
Benutzerfreigabe bleibt bis dahin gesperrt.

**Ursprünglich gemeldeter Navigationsfehler (Abschnitt 8.3, Befund A):** Beim erneuten manuellen Test nicht aufgetreten.
Seine ursprüngliche Ursache ist nicht eindeutig nachgewiesen; der reproduzierte und behobene Back/Forward-Cache-Befund B
ist eine plausible, aber nicht belegte Erklärung.

### 8.6 Grenzen dieser Ergänzung

- Der gemeldete Navigationsfehler innerhalb einer geladenen Seite (Abschnitt 8.3, Befund A) ist weder automatisiert
  noch beim manuellen Test (Abschnitt 8.5) aufgetreten, seine Ursache aber nicht eindeutig nachgewiesen; der
  reproduzierte Back/Forward-Cache-Befund B ist behoben. `Cache-Control: no-store` für das HTML ist empfohlen,
  aber mit dem Infrastruktur-Team abzustimmen.
- Kein Punkt ist *produktiv abgenommen*. Ausstehend auf dem Pi: echtes HTTPS mit Zertifikat, Secure-Cookie im Browser,
  Migration 002 und KAN-41 auf der produktiven Datenbank, KAN-47 vollständig.
- Mixed-Content- und Firefox-Zertifikatsnachweis werden bei der integrierten HTTPS-Abnahme nachgeholt
  (`docs/Infrastruktur-Abnahme.md`).
- Back/Forward-Cache in Chromium, Chrome und Firefox geprüft; die übrigen Browserprüfungen nur mit Chromium. Safari
  (Back/Forward-Cache, KDF-Worker unter der CSP) steht aus.
- Argon2id-Laufzeit auf dem leistungsschwächsten Zielgerät ist noch nicht gemessen.
- Der Integrationsstack lief auf x86_64; die Pi-Labortests (ARM64) stehen in `docs/Infrastruktur-Abnahme.md`.
