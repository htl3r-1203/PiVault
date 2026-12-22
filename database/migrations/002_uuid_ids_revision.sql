-- PiVault – Änderungsskript 002: UUID-IDs, Formatversion und Revision für Tresore und Einträge (KAN-39)
--
-- Bringt eine Datenbank im Stand von Migration 001 (bzw. database/schema.sql vor KAN-39) auf den Stand von
-- database/schema.sql. Eine frische Installation braucht dieses Skript NICHT (dort läuft schema.sql).
--
-- Änderungen
--   vaults:        PK_Vault_ID        INT UNSIGNED AUTO_INCREMENT -> BINARY(16)  (UUIDv4, vom Client erzeugt)
--   vault_entries: PK_VaultEntry_ID   INT UNSIGNED AUTO_INCREMENT -> BINARY(16)
--                  FK_vault_id        INT UNSIGNED               -> BINARY(16)
--   beide:         + format_version TINYINT UNSIGNED NOT NULL DEFAULT 1   (Formatversion, Teil des AAD)
--                  + revision       INT UNSIGNED     NOT NULL DEFAULT 1   (optimistische Sperre)
--   vault_entries: CHECK (is_favorite IS NULL)  (Favoriten stehen im verschlüsselten Block)
--
-- SICHERHEITSPRÜFUNG VOR JEDER ÄNDERUNG (alles in EINEM Block: bricht eine Prüfung ab, wird KEINE Anweisung
-- ausgeführt, auch nicht bei "mariadb --force"):
--   * vaults und vault_entries müssen leer sein. Die IDs ändern ihren Typ, vorhandene Zeilen ließen sich nicht
--     verlustfrei umwandeln, und ihr Chiffretext wäre an die alte AAD-Struktur gebunden.
--   * kein Benutzer darf ein Schlüsselbundle haben (users.master_kdf_salt IS NULL für alle). Das AAD für den
--     Tresorschlüssel hat sich geändert (siehe DOKUMENTATION.md); ein mit dem alten AAD verpacktes Bundle
--     ließe sich nicht mehr entpacken.
--   Ist die Datenbank schon vollständig migriert, passiert nichts (mit oder ohne Daten).
--
-- DDL in MariaDB ist NICHT transaktional: Bricht der Server mitten in den ALTER-Anweisungen ab, bleibt ein
-- Zwischenzustand. Das Skript ist deshalb wiederholbar (IF [NOT] EXISTS, MODIFY ist idempotent): Einfach
-- erneut ausführen, dann wird es zu Ende geführt. Die Prüfung läuft dabei erneut.
--
-- VOR dem Ausführen: Backend stoppen (keine parallelen Schreibzugriffe) und ein Backup anlegen:
--   bash scripts/backup.sh
-- Ausführen (als root, gegen die Anwendungsdatenbank; Details siehe DOKUMENTATION.md, "Migration 002"):
--   docker compose exec -T database sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' < database/migrations/002_uuid_ids_revision.sql

SET NAMES utf8mb4;

DELIMITER //

BEGIN NOT ATOMIC
    DECLARE v_done     INT    DEFAULT 0;
    DECLARE v_vaults   BIGINT DEFAULT 0;
    DECLARE v_entries  BIGINT DEFAULT 0;
    DECLARE v_bundles  BIGINT DEFAULT 0;

    -- Wie viele der 9 Zielmerkmale sind schon vorhanden? 9 = vollständig migriert.
    -- (vaults.PK binär = 1, vaults.format_version + revision = 2, vault_entries.PK + FK binär = 2,
    --  vault_entries.format_version + revision = 2, CHECK is_favorite = 1, Fremdschlüssel = 1)
    SELECT
        (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vaults'
            AND COLUMN_NAME = 'PK_Vault_ID' AND DATA_TYPE = 'binary' AND CHARACTER_MAXIMUM_LENGTH = 16)
      + (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vaults'
            AND COLUMN_NAME IN ('format_version', 'revision'))
      + (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vault_entries'
            AND COLUMN_NAME IN ('PK_VaultEntry_ID', 'FK_vault_id') AND DATA_TYPE = 'binary')
      + (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vault_entries'
            AND COLUMN_NAME IN ('format_version', 'revision'))
      + (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()
            AND TABLE_NAME = 'vault_entries' AND CONSTRAINT_NAME = 'ck_vault_entries_favorite_unused')
      + (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()
            AND TABLE_NAME = 'vault_entries' AND CONSTRAINT_NAME = 'fk_vault_entries_FK_vault_id_vaults'
            AND CONSTRAINT_TYPE = 'FOREIGN KEY')
    INTO v_done;

    IF v_done < 9 THEN
        SELECT COUNT(*) INTO v_vaults  FROM vaults;
        SELECT COUNT(*) INTO v_entries FROM vault_entries;
        SELECT COUNT(*) INTO v_bundles FROM users WHERE master_kdf_salt IS NOT NULL;

        IF v_vaults > 0 OR v_entries > 0 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
                'Migration 002 abgebrochen: vaults oder vault_entries enthalten Daten. Es wurde nichts geaendert.';
        END IF;
        IF v_bundles > 0 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
                'Migration 002 abgebrochen: ein Benutzer hat ein Schluesselbundle (altes AAD). Es wurde nichts geaendert.';
        END IF;

        -- ---------------------------------------------------------------------------------------------
        -- 1. Fremdschlüssel lösen (sonst lässt sich der Spaltentyp nicht ändern)
        -- ---------------------------------------------------------------------------------------------
        ALTER TABLE vault_entries DROP FOREIGN KEY IF EXISTS fk_vault_entries_FK_vault_id_vaults;

        -- ---------------------------------------------------------------------------------------------
        -- 2. vaults
        -- ---------------------------------------------------------------------------------------------
        ALTER TABLE vaults MODIFY PK_Vault_ID BINARY(16) NOT NULL;
        ALTER TABLE vaults
            ADD COLUMN IF NOT EXISTS format_version TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER FK_user_id,
            ADD COLUMN IF NOT EXISTS revision       INT UNSIGNED     NOT NULL DEFAULT 1 AFTER format_version;
        ALTER TABLE vaults
            ADD CONSTRAINT IF NOT EXISTS ck_vaults_format_version CHECK (format_version >= 1),
            ADD CONSTRAINT IF NOT EXISTS ck_vaults_revision       CHECK (revision >= 1);

        -- ---------------------------------------------------------------------------------------------
        -- 3. vault_entries
        -- ---------------------------------------------------------------------------------------------
        ALTER TABLE vault_entries
            MODIFY PK_VaultEntry_ID BINARY(16) NOT NULL,
            MODIFY FK_vault_id      BINARY(16) NOT NULL;
        ALTER TABLE vault_entries
            ADD COLUMN IF NOT EXISTS format_version TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER FK_vault_id,
            ADD COLUMN IF NOT EXISTS revision       INT UNSIGNED     NOT NULL DEFAULT 1 AFTER format_version;
        ALTER TABLE vault_entries
            ADD CONSTRAINT IF NOT EXISTS ck_vault_entries_format_version  CHECK (format_version >= 1),
            ADD CONSTRAINT IF NOT EXISTS ck_vault_entries_revision        CHECK (revision >= 1),
            ADD CONSTRAINT IF NOT EXISTS ck_vault_entries_favorite_unused CHECK (is_favorite IS NULL);

        -- ---------------------------------------------------------------------------------------------
        -- 4. Fremdschlüssel wiederherstellen (Löschen eines Tresors löscht seine Einträge mit)
        -- ---------------------------------------------------------------------------------------------
        ALTER TABLE vault_entries
            ADD CONSTRAINT fk_vault_entries_FK_vault_id_vaults
            FOREIGN KEY (FK_vault_id) REFERENCES vaults (PK_Vault_ID) ON DELETE CASCADE;

        SELECT 'Migration 002 erfolgreich abgeschlossen.' AS ergebnis;
    ELSE
        SELECT 'Migration 002: bereits vollständig migriert, nichts zu tun.' AS ergebnis;
    END IF;
END //

DELIMITER ;
