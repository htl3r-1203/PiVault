// Produktives VaultRepository: verschlüsselt im Browser, überträgt nur Chiffretext an die KAN-39-API.
//
// Was verschlüsselt wird (AES-256-GCM mit dem Vault Key, Format und AAD aus '@/crypto'):
//   Tresorname          Zweck "vault-name"         AAD: Version, Benutzer-ID, Tresor-ID
//   Tresorbeschreibung  Zweck "vault-description"  AAD: Version, Benutzer-ID, Tresor-ID (nur wenn nicht leer)
//   Eintrag (komplett)  Zweck "entry"              AAD: Version, Benutzer-ID, Tresor-ID, Eintrags-ID
//     Inhalt: JSON { v: 1, name, username, password, url, notes, favorite }. Damit sind auch Name, URL,
//     Benutzername und der Favoritenstatus verschlüsselt; das Backend kennt keines dieser Felder.
//
// IDs sind UUIDv4 und werden VOR dem Verschlüsseln im Client erzeugt (sie stehen im AAD). Jede Verschlüsselung
// erzeugt eine frische Zufalls-Nonce (encrypt() akzeptiert keine Nonce von außen).
//
// Sichtbar für den Server bleiben: IDs, Zuordnung Eintrag -> Tresor, Anzahl, Revisionen, Zeitstempel und die
// Länge der Chiffretexte (GCM verlängert nicht; die Länge entspricht dem JSON-Klartext).
//
// Entschlüsseln: Jeder Datensatz wird einzeln geprüft (Format, Längen, Version, GCM-Tag mit dem AAD aus dem
// erwarteten Kontext). Was nicht passt (manipulierter Chiffretext, Nonce oder Tag, Datensatz in fremden
// Tresor/Benutzer verschoben, unbekanntes Format), wird nicht angezeigt, aber auch nicht verschwiegen: Einträge
// landen in `damaged`, Tresore werden mit damaged = true und Platzhalternamen geliefert.

import {
  CURRENT_FORMAT_VERSION,
  CryptoError,
  MAX_PLAINTEXT_BYTES,
  NONCE_BYTES,
  TAG_BYTES,
  base64urlDecode,
  base64urlEncode,
  decrypt,
  encrypt,
  generateUuid,
  isUuidV4,
  utf8Decode,
  utf8Encode,
} from '@/crypto'
import type { EncryptedBlob, EncryptionContext } from '@/crypto'
import { ApiError } from '@/services/api'
import type { DamagedEntry, EntryDraft, Vault, VaultDraft, VaultEntry } from '@/types/vault'
import type { KeySession } from './keyManager'
import { VaultLockedError } from './keyManager'
import type { EntryDto, VaultApi, VaultDto } from './vaultApi'
import { VaultError, type VaultRepository, type VaultSnapshot } from './vaultRepository'

const MAX_VAULT_NAME_BYTES = 1024 // VARBINARY(1024)
const MAX_VAULT_DESCRIPTION_BYTES = 4096 // VARBINARY(4096)
/** Schutz gegen einen Server, der endlos weitere Seiten meldet (10.000 Einträge / 200 je Seite = 50 Seiten) */
const MAX_PAGES = 1000

export const DAMAGED_VAULT_NAME = 'Nicht entschlüsselbarer Tresor'

const ENTRY_PAYLOAD_VERSION = 1
const ENTRY_KEYS = ['favorite', 'name', 'notes', 'password', 'url', 'username', 'v']

interface EntryPayload {
  v: number
  name: string
  username: string
  password: string
  url: string
  notes: string
  favorite: boolean
}

// ------------------------------------------------------------------ Hilfsfunktionen
function toBlob(version: number, data: string, nonce: string, tag: string, maxBytes: number): EncryptedBlob {
  return {
    version,
    nonce: base64urlDecode(nonce, NONCE_BYTES),
    ciphertext: base64urlDecode(data, maxBytes),
    tag: base64urlDecode(tag, TAG_BYTES),
  }
}

async function encryptText(session: KeySession, text: string, context: EncryptionContext) {
  const blob = await encrypt(session.key, utf8Encode(text), context)
  return {
    data: base64urlEncode(blob.ciphertext),
    nonce: base64urlEncode(blob.nonce),
    tag: base64urlEncode(blob.tag),
  }
}

async function decryptText(session: KeySession, blob: EncryptedBlob, context: EncryptionContext): Promise<string> {
  return utf8Decode(await decrypt(session.key, blob, context))
}

function parsePayload(text: string): EntryPayload {
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('payload')
  const keys = Object.keys(value).sort()
  if (keys.length !== ENTRY_KEYS.length || keys.some((k, i) => k !== ENTRY_KEYS[i])) throw new Error('payload')
  const p = value as Record<string, unknown>
  if (p.v !== ENTRY_PAYLOAD_VERSION || typeof p.favorite !== 'boolean') throw new Error('payload')
  for (const field of ['name', 'username', 'password', 'url', 'notes']) {
    if (typeof p[field] !== 'string') throw new Error('payload')
  }
  return p as unknown as EntryPayload
}

function payloadOf(draft: EntryDraft, favorite: boolean): string {
  const payload: EntryPayload = {
    v: ENTRY_PAYLOAD_VERSION,
    name: draft.name,
    username: draft.username,
    password: draft.password,
    url: draft.url,
    notes: draft.notes,
    favorite,
  }
  const json = JSON.stringify(payload)
  if (utf8Encode(json).length > MAX_PLAINTEXT_BYTES) throw new VaultError('Der Eintrag ist zu groß.', 'rejected')
  return json
}

/** Übersetzt Fehler in verständliche Meldungen; Kryptodetails und Serverinterna werden nicht weitergegeben. */
function toVaultError(error: unknown, subject: 'Eintrag' | 'Tresor', action: 'save' | 'delete' = 'save'): Error {
  if (error instanceof VaultError || error instanceof VaultLockedError) return error
  if (error instanceof ApiError) {
    if (error.code === 'revision_conflict') {
      return new VaultError(
        action === 'delete'
          ? `Der ${subject} wurde zwischenzeitlich geändert (z. B. in einem anderen Tab) und konnte nicht gelöscht werden.`
          : `Der ${subject} wurde inzwischen an anderer Stelle geändert (z. B. in einem anderen Tab). ` +
              'Deine Änderung wurde nicht gespeichert.',
        'conflict',
      )
    }
    if (error.status === 404) return new VaultError(`Der ${subject} existiert nicht mehr.`, 'not-found')
    if (error.status === 0) return new VaultError(error.message, 'network')
    if (error.status === 401) return new VaultError('Die Sitzung ist abgelaufen. Bitte erneut anmelden.', 'session')
    if (error.status === 403) return new VaultError('Die Aktion wurde vom Server abgelehnt. Die Anmeldung wird geprüft; bitte erneut versuchen.', 'session')
    if (error.code === 'limit_reached') return new VaultError(error.message, 'rejected')
    if (error.status === 409 || error.status === 413 || error.status === 422) {
      return new VaultError('Der Server hat die Daten abgelehnt.', 'rejected')
    }
    return new VaultError('Der Server hat einen Fehler gemeldet. Bitte später erneut versuchen.', 'other')
  }
  if (error instanceof CryptoError) return new VaultError('Die Verschlüsselung ist fehlgeschlagen.', 'other')
  return new VaultError('Unerwarteter Fehler.', 'other')
}

// ------------------------------------------------------------------ Repository
/**
 * `assertCurrent` ist Pflicht: Jede Operation prüft vor der ersten Anfrage und nach jedem asynchronen Schritt,
 * dass die KeySession noch gilt (Tresor entsperrt, keine Sperre seit Beginn). Gesperrt geht nichts an die API.
 */
export function createEncryptedVaultRepository(
  api: VaultApi,
  assertCurrent: (session: KeySession) => void,
): VaultRepository {
  async function decryptVault(session: KeySession, dto: VaultDto): Promise<Vault> {
    const base = { id: dto.id, revision: dto.revision }
    try {
      if (!isUuidV4(dto.id)) throw new Error('id')
      const name = await decryptText(
        session,
        toBlob(dto.format_version, dto.encrypted_name, dto.name_nonce, dto.name_tag, MAX_VAULT_NAME_BYTES),
        { purpose: 'vault-name', userId: session.userId, vaultId: dto.id },
      )
      let description = ''
      if (dto.encrypted_description !== null || dto.description_nonce !== null || dto.description_tag !== null) {
        description = await decryptText(
          session,
          toBlob(
            dto.format_version,
            dto.encrypted_description ?? '',
            dto.description_nonce ?? '',
            dto.description_tag ?? '',
            MAX_VAULT_DESCRIPTION_BYTES,
          ),
          { purpose: 'vault-description', userId: session.userId, vaultId: dto.id },
        )
      }
      return { ...base, name, description, damaged: false }
    } catch {
      return { ...base, name: DAMAGED_VAULT_NAME, description: '', damaged: true }
    }
  }

  /** Liefert null, wenn der Datensatz nicht entschlüsselt oder nicht gelesen werden kann */
  async function decryptEntry(session: KeySession, dto: EntryDto): Promise<VaultEntry | null> {
    try {
      if (!isUuidV4(dto.id) || !isUuidV4(dto.vault_id)) return null
      const text = await decryptText(
        session,
        toBlob(dto.format_version, dto.encrypted_data, dto.nonce, dto.auth_tag, MAX_PLAINTEXT_BYTES),
        { purpose: 'entry', userId: session.userId, vaultId: dto.vault_id, entryId: dto.id },
      )
      const p = parsePayload(text)
      return {
        id: dto.id,
        vaultId: dto.vault_id,
        name: p.name,
        username: p.username,
        password: p.password,
        url: p.url,
        notes: p.notes,
        favorite: p.favorite,
        updatedAt: dto.updated_at,
        revision: dto.revision,
      }
    } catch {
      return null
    }
  }

  async function vaultBody(session: KeySession, id: string, draft: VaultDraft) {
    const name = draft.name.trim()
    const description = draft.description.trim()
    if (!name) throw new VaultError('Bitte einen Namen angeben.', 'rejected')
    // GCM-Chiffretext ist so lang wie der Klartext: Grenzen der Datenbankspalten vorab prüfen
    if (utf8Encode(name).length > MAX_VAULT_NAME_BYTES) throw new VaultError('Der Name ist zu lang.', 'rejected')
    if (utf8Encode(description).length > MAX_VAULT_DESCRIPTION_BYTES) {
      throw new VaultError('Die Beschreibung ist zu lang.', 'rejected')
    }
    const encName = await encryptText(session, name, { purpose: 'vault-name', userId: session.userId, vaultId: id })
    const encDesc = description
      ? await encryptText(session, description, { purpose: 'vault-description', userId: session.userId, vaultId: id })
      : null
    return {
      body: {
        format_version: CURRENT_FORMAT_VERSION,
        encrypted_name: encName.data,
        name_nonce: encName.nonce,
        name_tag: encName.tag,
        encrypted_description: encDesc?.data ?? null,
        description_nonce: encDesc?.nonce ?? null,
        description_tag: encDesc?.tag ?? null,
      },
      plain: { name, description },
    }
  }

  async function entryBody(session: KeySession, id: string, draft: EntryDraft, favorite: boolean) {
    if (!isUuidV4(draft.vaultId)) throw new VaultError('Bitte einen gültigen Tresor wählen.', 'rejected')
    const enc = await encryptText(session, payloadOf(draft, favorite), {
      purpose: 'entry',
      userId: session.userId,
      vaultId: draft.vaultId,
      entryId: id,
    })
    return { format_version: CURRENT_FORMAT_VERSION, encrypted_data: enc.data, nonce: enc.nonce, auth_tag: enc.tag }
  }

  /** Antwort des Servers nach dem Speichern: zurück entschlüsseln (prüft zugleich, dass alles korrekt ankam) */
  async function confirmEntry(session: KeySession, dto: EntryDto): Promise<VaultEntry> {
    assertCurrent(session)
    const entry = await decryptEntry(session, dto)
    if (!entry) throw new VaultError('Die Antwort des Servers konnte nicht entschlüsselt werden.', 'damaged')
    return entry
  }

  async function writeEntry(session: KeySession, entry: VaultEntry, draft: EntryDraft, favorite: boolean) {
    try {
      assertCurrent(session)
      const body = await entryBody(session, entry.id, draft, favorite)
      assertCurrent(session)
      const dto = await api.updateEntry(entry.id, { ...body, vault_id: draft.vaultId, revision: entry.revision })
      return await confirmEntry(session, dto)
    } catch (error) {
      throw toVaultError(error, 'Eintrag')
    }
  }

  return {
    async load(session): Promise<VaultSnapshot> {
      try {
        assertCurrent(session)
        const vaultDtos = await api.listVaults()
        assertCurrent(session)
        const vaults = await Promise.all(vaultDtos.map((dto) => decryptVault(session, dto)))
        assertCurrent(session)

        const entries: VaultEntry[] = []
        const damaged: DamagedEntry[] = []
        let cursor: string | null = null
        for (let page = 0; page < MAX_PAGES; page++) {
          const result = await api.listEntries(cursor)
          assertCurrent(session)
          for (const dto of result.items) {
            const entry = await decryptEntry(session, dto)
            if (entry) entries.push(entry)
            else damaged.push({ id: String(dto.id), vaultId: String(dto.vault_id), revision: dto.revision })
          }
          assertCurrent(session)
          // Der Cursor muss weiterwandern; sonst Abbruch statt Endlosschleife
          if (!result.next_cursor || result.next_cursor === cursor) break
          cursor = result.next_cursor
        }
        return { vaults, entries, damaged }
      } catch (error) {
        if (error instanceof VaultLockedError) throw error
        if (error instanceof ApiError) {
          if (error.status === 0) throw new VaultError(error.message, 'network')
          if (error.status === 401) throw new VaultError('Die Sitzung ist abgelaufen. Bitte erneut anmelden.', 'session')
        }
        throw new VaultError('Die Tresordaten konnten nicht geladen werden.')
      }
    },

    async createVault(session, draft) {
      try {
        assertCurrent(session)
        const id = generateUuid()
        const { body, plain } = await vaultBody(session, id, draft)
        assertCurrent(session)
        const dto = await api.createVault({ ...body, id })
        assertCurrent(session)
        return { id: dto.id, revision: dto.revision, ...plain, damaged: false }
      } catch (error) {
        throw toVaultError(error, 'Tresor')
      }
    },

    async updateVault(session, vault, draft) {
      try {
        assertCurrent(session)
        const { body, plain } = await vaultBody(session, vault.id, draft)
        assertCurrent(session)
        const dto = await api.updateVault(vault.id, { ...body, revision: vault.revision })
        assertCurrent(session)
        return { id: dto.id, revision: dto.revision, ...plain, damaged: false }
      } catch (error) {
        throw toVaultError(error, 'Tresor')
      }
    },

    async deleteVault(session, vault) {
      try {
        assertCurrent(session)
        await api.deleteVault(vault.id, vault.revision)
      } catch (error) {
        throw toVaultError(error, 'Tresor', 'delete')
      }
    },

    async getVault(session, id) {
      try {
        assertCurrent(session)
        const dto = await api.getVault(id)
        assertCurrent(session)
        return await decryptVault(session, dto)
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw toVaultError(error, 'Tresor')
      }
    },

    async createEntry(session, draft) {
      try {
        assertCurrent(session)
        const id = generateUuid()
        const body = await entryBody(session, id, draft, false)
        assertCurrent(session)
        const dto = await api.createEntry(draft.vaultId, { ...body, id })
        return await confirmEntry(session, dto)
      } catch (error) {
        throw toVaultError(error, 'Eintrag')
      }
    },

    updateEntry: (session, entry, draft) => writeEntry(session, entry, draft, entry.favorite),

    setFavorite: (session, entry, favorite) =>
      writeEntry(
        session,
        entry,
        {
          vaultId: entry.vaultId,
          name: entry.name,
          username: entry.username,
          password: entry.password,
          url: entry.url,
          notes: entry.notes,
        },
        favorite,
      ),

    async deleteEntry(session, entry) {
      try {
        assertCurrent(session)
        await api.deleteEntry(entry.id, entry.revision)
      } catch (error) {
        throw toVaultError(error, 'Eintrag', 'delete')
      }
    },

    async getEntry(session, id) {
      try {
        assertCurrent(session)
        const dto = await api.getEntry(id)
        assertCurrent(session)
        const entry = await decryptEntry(session, dto)
        if (!entry) throw new VaultError('Der Eintrag konnte nicht entschlüsselt werden.', 'damaged')
        return entry
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw toVaultError(error, 'Eintrag')
      }
    },
  }
}
