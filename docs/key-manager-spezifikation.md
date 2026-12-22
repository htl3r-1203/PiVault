# Technische Spezifikation: Masterpasswort und Key-Manager

Status: Architekturentwurf, keine implementierte Schnittstelle. Stand: 15.12.2026.

> **Umsetzungsvermerk (22.12.2026).** Übernommen auf dem Branch `integration/abschluss` laut Teamentscheidung vom
> 22.12.2026. Umgesetzt mit Commit 1a315a2 („Masterpasswort, Key-Manager und verschluesselte Passwortverwaltung
> implementiert“) in `frontend/src/services/vault/keyManager.ts`, `encryptedVaultRepository.ts`, `useVault.ts`,
> `components/vault/VaultGate.vue` und `components/layout/AppLayout.vue`; die Sperre wurde mit der Korrektur
> „fix(security): Tresorzugriffe bei gesperrtem Key-Manager verhindern“ zusätzlich im Repository verankert (jede
> Operation verlangt eine gültige `KeySession`) und mit „fix(security): Tresor beim Verlassen der Seite sperren
> (Back/Forward-Cache)“ um das Sperren bei `pagehide` und die Session-Prüfung nach einer Wiederherstellung ergänzt
> (Zustandsfeld `restoring`, `TESTBERICHT.md`, Abschnitt 8.3). Die Umsetzung erfüllt die
> Abnahmekriterien am Ende dieses Dokuments mit folgenden Abweichungen:
>
> - **Unklares Ergebnis beim Einrichten:** kein feldweiser Abgleich. Ein erneuter Versuch erhält 409, lädt das gespeicherte
>   Paket und entsperrt mit demselben Passwort; nichts wird überschrieben.
> - **Keine tabübergreifende Sperrmeldung** (z. B. `BroadcastChannel`). Andere Tabs bemerken ein Abmelden erst bei der
>   nächsten Serveranfrage, beim Neuladen oder durch die Auto-Sperre.
> - **Keine lokale Begrenzung der Entsperrversuche.** Jeder Versuch kostet eine Argon2id-Ableitung; gegen Offline-Angriffe
>   hilft eine Begrenzung ohnehin nicht.
> - **Laufende Requests werden nicht abgebrochen;** ihre Ergebnisse werden über die Epoche verworfen.
> - **Andere Zustandsnamen:** `uninitialized`/`checking` statt `unknown`, `setup-required` statt `not-configured`,
>   `unlocking` statt `busy`, zusätzlich `error`.
>
> Die Tresorsperre setzt nicht ein Router-Guard durch, sondern `AppLayout` (Ansicht) und das Repository (Datenzugriff).
> Abschnitte „Bestand“ und „Kryptografie-Kern: Ist-Zustand“ unten beschreiben den Stand vom 15.12.2026 vor der Umsetzung.
Der Entwurf beschreibt benötigtes Verhalten; Namen und Aufteilung der Komponenten sind Vorschläge. Er ändert weder KAN-39 noch Frontend, Kryptografie oder Datenbank.

## Ziel und Grenzen

Das Login authentifiziert eine Sitzung gegenüber dem Server. Das davon unabhängige Masterpasswort entsperrt ausschließlich im Browser einen zufälligen Vault-Key. Dieser eine benutzerbezogene Schlüssel verschlüsselt nach dem bestehenden Modell die Daten mehrerer Tresore. Der Server erhält weder Masterpasswort noch KEK oder unverschlüsselten Vault-Key. Er speichert nur das verschlüsselte Schlüsselpaket und dessen zum Entsperren nötige öffentliche Parameter. Ein angemeldeter Benutzer ist nicht automatisch entsperrt.

Das Dokument legt keine REST-Pfade oder bereits existierende Endpunkte fest. Masterpasswortwechsel, Wiederherstellung und Schlüsselrotation sind nicht implementiert und benötigen eigene abgestimmte Konzepte.

## Bestand und betroffene Stellen

| Bereich | Vorhanden und für den Entwurf relevant |
| --- | --- |
| Kryptografie | `frontend/src/crypto/index.ts` exportiert `createVaultKey`, `unlockVaultKey`, `validateBundle`, `encrypt` und `decrypt`. `keyWrap.ts` implementiert Erzeugung und Entsperrung, aber keinen zustandsbehafteten Key-Manager, keine Sperre und keine API-Anbindung. |
| Schlüsselpaket | `VaultKeyBundle`: `kdfSalt`, `kdfParams`, `encryptedVaultKey`, `nonce`, `tag`. Das Users-Schema und die vorhandene Migration enthalten entsprechende Felder; die fünf Felder sind gemeinsam null oder gemeinsam gesetzt. |
| Authentifizierung | `services/auth.ts` verwaltet den Benutzer und CSRF-Token im Speicher; `main.ts` behandelt 401 geschützter Nicht-Auth-Anfragen. `loadUser` behandelt derzeit auch Netzwerkfehler wie eine fehlende Anmeldung. Logout löscht den lokalen Auth-Zustand im `finally`, also erst nach Abschluss der Anfrage. |
| Session | Das Backend prüft Ablauf und Inaktivität beim nächsten authentifizierten Request; Standardwerte sind 480 bzw. 30 Minuten. Ein Client erhält ohne Anfrage keine automatische Mitteilung über einen serverseitigen Ablauf. |
| Vault-Zugriff | `useVault.ts` hält Vaults und entschlüsselte Einträge reaktiv im RAM und löscht sie bisher bei Verlust des Benutzers. `services/vault/index.ts` verwendet derzeit das Demo-Repository; das Interface kennt noch kein Vault-CRUD. |
| Ansichten | `AppLayout` startet das Laden; Dashboard und Tresoransicht zeigen die Daten, das Dashboard filtert lokal. Formulare, Detailansicht, Dialoge und Kopierfunktionen können ebenfalls Klartext halten. Router-Guards prüfen bisher die Login-Session, nicht den Entsperrzustand. |
| Persistenz und API | Schema/ORM enthalten Felder für das Paket, Auth-Routen lassen sie bewusst unangetastet. Registriert sind Auth- und Health-Routen; ein Bundle- oder Vault-API-Vertrag ist im Repository nicht implementiert. |

Das Masterpasswort wird nur beim Einrichten und Entsperren benötigt, später gegebenenfalls beim gesondert zu spezifizierenden Passwortwechsel. Der Vault-Key wird zum Ver- und Entschlüsseln von Tresornamen und optionalen Beschreibungen sowie vollständigen Einträgen benötigt. Suche und Favoritenfilter arbeiten nach der Entschlüsselung lokal. Login, Routing und Backend dürfen den Schlüssel nicht benötigen. Ein späterer Export/Import oder Schlüsselwechsel müsste ebenfalls die Schlüsselverwaltung integrieren.

## Kryptografie-Kern: Ist-Zustand

* `createVaultKey(masterPassword, userId)` erzeugt Salt und zufälligen AES-256-Vault-Key, leitet mit Argon2id den KEK ab, verpackt den Vault-Key mit AES-GCM und liefert Paket plus nicht extrahierbaren Betriebs-`CryptoKey`. Der kurzfristig extrahierbare Schlüssel wird für `wrapKey` benötigt; der Kern entpackt ihn anschließend für den Betrieb erneut nicht extrahierbar.
* `unlockVaultKey(masterPassword, userId, bundle)` validiert das Paket, leitet den KEK ab und entpackt den Schlüssel standardmäßig nicht extrahierbar. Der KEK ist nicht extrahierbar und ausschließlich für `wrapKey`/`unwrapKey` zugelassen. `extractable: true` ist eine Sonderoption für einen zukünftigen Passwortwechsel und darf im normalen Entsperrpfad nicht benutzt werden. Eine vollständige öffentliche Rewrap-Funktion ist nicht vorhanden.
* Aktueller Standard: Argon2id mit 16 Byte zufälligem Salt, `m=32768` KiB, `t=3`, `p=1`, 32 Byte Ausgabe. Der Kern validiert Parameter und Salt vor der Ableitung, normalisiert das Passwort mit NFKC und nutzt normalerweise einen kurzlebigen Web Worker. Die aktuelle Fallback-Implementierung ohne Worker rechnet im Hauptthread. Standardwerte müssen auf Zielgeräten gemessen werden.
* Paketfelder: Salt 16–32 Byte, verschlüsselter Schlüssel 32 Byte, Nonce 12 Byte, Tag 16 Byte. `kdfParams.v=1` bezeichnet auch die Verpackungsversion. AAD bindet Formatversion, Zweck `vault-key` und positive numerische Benutzer-ID. Für Tresornamen und Einträge bindet das bestehende AAD zusätzlich die jeweiligen IDs.
* Authentifizierungsfehler beim Entpacken unterscheiden bewusst nicht zwischen falschem Passwort, falschem Kontext und Manipulation. Der Kern bietet formatierte Fehler für ungültige Daten, nicht verfügbare Kryptografie und technische KDF-Fehler. Web Crypto benötigt HTTPS oder localhost.
* Vorhandene Kryptografie-Tests decken unter anderem Rundlauf, falsches Passwort, Manipulation, Benutzerbindung und Nichtextrahierbarkeit ab. Das belegt keine implementierte Lebenszyklus- oder API-Integration.

## Vorgeschlagene Komponenten und Schnittstellen

| Komponente | Verantwortung und Vertrag |
| --- | --- |
| `KeyManager` im Browser | Besitzt die einzige langlebige Referenz auf den Betriebs-`CryptoKey`, gebunden an Benutzer-ID und lokale Generation. Operationen: `initialize(masterPassword)`, `unlock(masterPassword)`, `lock(reason)` und schreibgeschützter Status. Kein Passwort oder Schlüssel in reaktivem Store oder Ereignis. Entsperren/Einrichten sind pro Instanz serialisiert. |
| `KeyBundleRepository` im Browser | Authentifiziertes Lesen des vollständigen Pakets bzw. expliziter Status „nicht eingerichtet“; einmaliges atomar bedingtes Anlegen. Wandelt ein mit KAN-39 abgestimmtes JSON-Transportformat in `VaultKeyBundle` um und validiert es. Gibt Netzwerk-, Auth-, Konflikt- und Formatfehler unterscheidbar weiter. Kein geheimer Klartext als Request-Daten. |
| Krypto-Fassade | Bestehende öffentliche Exporte aus `@/crypto`, insbesondere `createVaultKey`, `unlockVaultKey`, `validateBundle`, `encrypt`, `decrypt`. Keine eigene Kryptoimplementierung. |
| Vault-Repository | Nutzt den Key-Manager nur für notwendige Kryptooperationen. Bevorzugt eine enge Operationen-Schnittstelle für Ver-/Entschlüsseln statt öffentlicher Schlüsselreferenz; Ergebnisse werden vor Veröffentlichung auf gültige Generation geprüft. IDs und revisionierte CRUD-Verträge stammen aus KAN-39. |
| Auth-/Lifecycle-Integration | Meldet Logout, Benutzerwechsel und erkannte Session-Ungültigkeit zentral an `lock`. Räumt Vault-Zustand und offene Geheimnis-Dialoge auf. Sie behandelt auch ausstehende Requests und verspätete Ergebnisse. |
| UI und Routing | Unterscheiden angemeldet/gesperrt/nicht eingerichtet/entsperrt sowie Laden und Fehler. Masterpasswort nur im kurzlebigen Eingabeformular, Bestätigung bei Ersteinrichtung; Vault-Zugriff vor Entsperrung blockieren. Fehler und Wiederholungen ohne geheime Werte anzeigen. |
| Backend-Bundle-Persistenz | Liefert oder speichert ausschließlich das vollständige Paket des aus der authentifizierten Session ermittelten Benutzers. Atomare Einmalanlage, Eigentümerprüfung, CSRF-Schutz, Eingabe- und Größenvalidierung sowie `Cache-Control: no-store`; kein Masterpasswort- oder Klartextschlüssel-Feld. Schnittstelle ist mit KAN-39 abzustimmen. |

Eine enge Krypto-Fassade verhindert nicht, dass kompromittierter Code im selben Origin Operationen auslöst. Sie begrenzt nur die reguläre Weitergabe und Lebensdauer von Referenzen. Bei Sperre müssen auch im Vault-Zustand, Formularen und Dialogen gehaltene entschlüsselte Daten entfernt werden.

## Zustände und Ablauf

Zustände: `unknown` (Session/Paketstatus ungeprüft), `not-configured`, `locked`, `busy` und `unlocked`. Nur eine bestätigte Antwort „nicht eingerichtet“ erlaubt die Ersteinrichtung. 401, Timeout, beschädigtes Paket und 5xx sind Fehler, niemals ein Hinweis, dass ein neues Paket angelegt werden darf. Offline oder nach Reload bleibt der Schlüssel gesperrt.

```mermaid
flowchart TD
  A[Login oder Reload] --> B[Session und Benutzer prüfen]
  B --> C[Bundle-Status authentifiziert lesen]
  C -->|vorhanden| D[Gesperrt: Masterpasswort eingeben]
  C -->|nachweislich nicht eingerichtet| E[Masterpasswort eingeben und bestätigen]
  C -->|Fehler oder ungewiss| X[Fehler anzeigen; kein Setup]
  E --> F[createVaultKey im Browser]
  F --> G[Bundle atomar nur falls nicht vorhanden speichern]
  G -->|bestätigt und Session unverändert| H[Vault-Key nur im RAM halten]
  G -->|Konflikt| C
  G -->|Antwort ungewiss| I[Ergebnis durch erneutes Lesen abgleichen]
  I -->|eigenes Bundle bestätigt| H
  I -->|anderes Bundle| D
  I -->|weiter ungewiss| X
  D --> J[Bundle validieren; unlockVaultKey]
  J -->|erfolgreich und Session unverändert| H
  J -->|fehlgeschlagen| D
  H --> K[Vault-Daten lokal ver- und entschlüsseln]
  H -->|Sperre, Logout oder erkannter Sessionverlust| L[Referenzen und Klartextzustand verwerfen]
  L --> D
```

### Ersteinrichtung

1. Authentifizierte Benutzer-ID aus der Session beziehen und sicherstellen, dass sie für das bestehende AAD eine positive 32-Bit-ID ist. Paketstatus sicher lesen; bei unvollständigem Paket oder Fehler abbrechen.
2. Der Nutzer gibt das unabhängige Masterpasswort zweimal ein. UI prüft Übereinstimmung und eine noch festzulegende Stärkeanforderung; Eingaben weder loggen noch speichern. Der Kern validiert die technische Eingabe zusätzlich.
3. `createVaultKey` im Browser ausführen. Dabei entstehen das vollständige verschlüsselte Paket und der nicht extrahierbare Betriebs-Key. Nur das Paket übertragen.
4. Der Server speichert alle fünf Felder atomar, ausschließlich wenn noch kein Paket existiert. Parallele Einrichtung darf kein Paket überschreiben; beim Konflikt temporäre Schlüsselreferenz verwerfen und aktuellen Status neu laden.
5. Erst nach bestätigter Speicherung und Prüfung, dass Benutzer/Session und lokale Generation noch gültig sind, den Key als entsperrt freigeben. Bei Fehler keine Vault-Daten mit einem nicht bestätigten Schlüssel speichern.
6. Bei abgebrochener Verbindung nach dem Senden ist der Commit unbekannt: vollständiges Paket erneut authentifiziert lesen und mit dem gesendeten Paket feldweise vergleichen. Nur bei exakter Übereinstimmung darf derselbe temporäre Key nach erneuter Session-/Generationsprüfung freigegeben werden. Bei anderem Paket verwerfen und regulär entsperren; bei erneutem Lesefehler gesperrt bleiben. Bei Reload oder Logout wird der temporäre Key verworfen; dann das vorhandene Paket normal entsperren. Kein blindes Überschreiben oder Erzeugen eines Ersatzschlüssels.

### Entsperren und Sperren

Zum Entsperren das aktuelle Paket über die authentifizierte Schnittstelle laden, Transport dekodieren, `validateBundle` und anschließend `unlockVaultKey` verwenden. Der Nutzer erhält bei `DecryptionError` eine allgemeine Meldung über falsches Passwort oder beschädigte Daten; keine automatische Neuanlage. Ungültiges Format, nicht verfügbare Kryptografie, KDF- und Netzwerkfehler getrennt und ohne Geheimnisse erklären. Für einen Versuch ist eine begrenzte Retry-Möglichkeit erforderlich; lokale Verzögerung verhindert keine Offline-Angriffe auf ein erbeutetes Paket.

`lock` ist idempotent und sofort lokal wirksam: Generation erhöhen, Schlüsselreferenz und Eingabereferenzen fallen lassen, entschlüsselte Vault-Daten und Dialogzustände leeren und weitere Operationen verweigern. Logout sperrt bereits beim Beginn, auch wenn der Logout-Request scheitert. Ein erkannter 401, Benutzerwechsel oder explizite Sperre löst dasselbe aus. Eine unabhängige Inaktivitätssperre ist vorzusehen; deren Timeout ist eine Produktentscheidung und darf nicht als zuverlässige Kenntnis des Server-Sessionablaufs ausgegeben werden.

Jede asynchrone KDF-, API- und Vault-Operation erfasst Benutzer und Generation beim Start und prüft beides vor Übernahme des Ergebnisses erneut. Nach Sperre, Logout oder Benutzerwechsel werden veraltete Ergebnisse verworfen; laufende Requests soweit möglich abgebrochen. Bereits gestartete Web-Crypto-Operationen lassen sich nicht garantiert abbrechen; ihre Resultate dürfen danach nicht veröffentlicht oder gespeichert werden. Schreiboperationen, die den Server bereits erreicht haben, können trotzdem serverseitig abgeschlossen werden. Nach erneuter Anmeldung ist der Serverzustand neu zu laden.

Bei Reload oder geschlossenem Tab geht der lokale Key verloren; eine noch gültige Cookie-Session erlaubt erneutes Laden des Pakets, erfordert aber das Masterpasswort. Tabs halten getrennte Schlüssel. Logout-/Sperrereignisse sollen über einen geeigneten gleichoriginigen Mechanismus ohne Geheimnisse an andere offene Tabs gemeldet werden; Zustellung beim geschlossenen, eingefrorenen oder neu geöffneten Tab ist nicht garantiert. Bei Reaktivierung Session und lokale Sperrpolitik erneut prüfen. Ein entfernt ungültig gemachter Server-Login wird ohne Polling/Push erst bei der nächsten Prüfung erkannt; Polling könnte Server-Inaktivität beeinflussen und ist separat abzustimmen.

## Datenfluss und Transport

| Daten | Entstehung und Ziel | Persistenz/Verwendung |
| --- | --- | --- |
| Login-Passwort | Login-UI → bestehende Auth-API | Separater Login-Mechanismus; nicht als Masterpasswort verwenden. |
| Masterpasswort | Eingabefeld → lokaler Kryptografie-Kern | Nur kurzzeitig im Browser-RAM; niemals Request, Log, URL, Analytics oder Browser-Speicher. JavaScript-Strings lassen sich nicht zuverlässig überschreiben. |
| KEK | Argon2id aus Passwort, Salt, Parametern | Kurzlebiger nicht extrahierbarer `CryptoKey` zum Verpacken/Entpacken; keine Persistenz. |
| Vault-Key | Zufällig im Browser erzeugt bzw. lokal entpackt | Betriebsfassung nicht extrahierbar, nur RAM; nie in localStorage, sessionStorage, IndexedDB, Cache, Cookie oder Service Worker persistieren. |
| Bundle | Browser ↔ authentifizierter Backend-Speicher | Nur verschlüsselter Vault-Key, Salt, Parameter, Nonce, Tag. Byte-Kodierung, Feldnamen und Version explizit mit KAN-39 vereinbaren; dekodierte Daten vor Nutzung strikt validieren. |
| Vault-Inhalte | Lokal verschlüsseln → API; API → lokal entschlüsseln | Kein Klartext im Backend. Suche und Favoriten ausschließlich auf entschlüsselten Nutzdaten; das vorhandene `is_favorite`-Schemafeld dafür nicht verwenden. |

## Sicherheitsbetrachtung und Grenzen

* Angreifer mit Bundle-Kopie können Passwörter offline raten. Ein starkes, eigenständiges Masterpasswort und geeignete, auf Zielgeräten gemessene Argon2id-Parameter sind entscheidend. Serverseitige Login-Limits verhindern Offline-Raten nicht.
* AES-GCM schützt Integrität und bindet das Paket an die Benutzer-ID, verhindert jedoch kein Zurückspielen eines älteren gültigen Pakets. Der Server kann Daten löschen oder vorenthalten. Rollback-Schutz benötigt eine gesonderte vertrauenswürdige Versionsstrategie.
* Der Browser kann RAM-Löschung nicht garantieren: Garbage Collection, String-Kopien, Browser-/OS-Swap, Crash-Dumps und bereits laufende Operationen entziehen sich vollständiger Kontrolle. Referenzen minimieren und fallen lassen ist Best Effort, kein kryptografisch nachweisbares Löschen.
* XSS, manipulierte ausgelieferte Anwendung, Browser-Erweiterungen oder kompromittiertes Endgerät können Eingaben und Klartext abgreifen oder den entsperrten Key benutzen. Nicht extrahierbar schützt nicht gegen solche Operationen. HTTPS, restriktive CSP und vertrauenswürdige Auslieferung bleiben Voraussetzung.
* Ohne Masterpasswort oder gesondert entworfenen Recovery-Mechanismus sind Daten nicht wiederherstellbar. Login-Reset darf das Paket weder zurücksetzen noch einen neuen Vault-Key als Ersatz anlegen. Passwortwechsel benötigt atomaren, revisionsgesicherten Bundle-Austausch und gesonderte Krypto-Unterstützung; vorherige Backups können weiterhin mit dem alten Passwort entschlüsselbar sein.
* Bundle- und Fehlerausgaben nicht protokollieren; insbesondere keine Passwörter, Schlüssel, entschlüsselten Einträge oder Session-/CSRF-Token in Logs, Telemetrie und Fehlermeldungen. `no-store` und TLS schützen Transport und Caches, verhindern aber keinen bösartigen Server.

## Offene Abhängigkeiten und Entscheidungen

1. **KAN-39:** Authentifizierter Vertrag für Bundle-Lesen und atomare Einmalanlage; eindeutiger Unterschied zwischen nicht eingerichtet, nicht autorisiert und Fehler; Kodierung, Validierung, Größen, CSRF und Fehlermodell. Ersteinrichtung muss bei konkurrierenden Clients genau einen Gewinner haben.
2. **KAN-39:** Für spätere Bundle-Änderungen bedingtes Update mit Revision/ETag und Konfliktsemantik, ohne stilles Überschreiben. Derzeit besitzt das Bundle-Schema keine eigene Revision; deren Umsetzung ist nicht Teil dieses Entwurfs.
3. **KAN-39/KAN-44:** Bestehendes AAD benötigt numerische Vault- und Entry-IDs vor der Verschlüsselung, während das Schema `AUTO_INCREMENT` verwendet. Vorab-ID-Vergabe oder ein anderes abgestimmtes Verfahren klären. Serialisierung und Speicherung der Formatversion für Vault-/Entry-Blobs sind ebenfalls offen.
4. **Lifecycle-Integration:** Einheitliche Signale für explizite Sperre, Sessionverlust, Benutzerwechsel und tabübergreifenden Logout; Umgang mit in Flug befindlichen Operationen und UX bei ungewissem Setup-Ergebnis festlegen.
5. **Produkt/Sicherheit:** Masterpasswort-Stärke, lokaler Inaktivitätstimeout, Wiederherstellung, Passwortwechsel, Backups, Gerätewechsel und Abgleich mit den Besitzern von Auth und Kryptografie entscheiden. Keine Funktionalität daraus als bereits vorhanden annehmen.

## Abnahmekriterien für eine spätere Implementierung

* Ersteinrichtung und erneutes Entsperren funktionieren auf einem zweiten Client mit demselben Paket und Benutzer; falsches Passwort und manipuliertes Paket bleiben gesperrt.
* Zwei gleichzeitige Einrichtungen überschreiben sich nicht. Bei verlorener Commit-Antwort führt ein erneuter Leseabgleich zum korrekten Zustand; Netzwerkfehler gelten nie als fehlendes Bundle.
* Logout, explizite Sperre, erkannter 401, Benutzerwechsel und Reload verhindern weitere Nutzung des alten Schlüssels und entfernen Klartextzustand. Verspätete KDF-, Lade- und Schreibresultate reaktivieren keine alte Sitzung.
* Requests enthalten kein Masterpasswort, keinen KEK, keinen unverschlüsselten Vault-Key und keine unverschlüsselten Vault-Inhalte. Paketvalidierung und KDF-Grenzen werden vor der Ableitung durchgesetzt.
* Tests decken Session- und Generationswechsel, tabübergreifende Ereignisse mit Zustellgrenzen, Format-/Netzwerkfehler, Konflikte, unbekannten Commit und die Grenzen asynchroner Schreibabbrüche ab. Vorhandene Kryptotests bleiben unverändert maßgeblich für den Kern.
