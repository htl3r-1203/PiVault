// Schnittstelle der Datenzugriffsschicht für den Tresor. Die UI (über useVault) spricht nur mit diesem Interface.
//
// Jede Operation erhält eine KeySession vom Key-Manager. Wird der Tresor währenddessen gesperrt (oder der
// Benutzer abgemeldet), bricht die Operation mit VaultLockedError ab und liefert keine Daten mehr.

import type { DamagedEntry, EntryDraft, Vault, VaultDraft, VaultEntry } from '@/types/vault'
import type { KeySession } from './keyManager'

export interface VaultSnapshot {
  vaults: Vault[]
  entries: VaultEntry[]
  /** Einträge, die nicht entschlüsselt werden konnten (beschädigt oder manipuliert); nie still verworfen */
  damaged: DamagedEntry[]
}

export interface VaultRepository {
  load(session: KeySession): Promise<VaultSnapshot>

  createVault(session: KeySession, draft: VaultDraft): Promise<Vault>
  updateVault(session: KeySession, vault: Vault, draft: VaultDraft): Promise<Vault>
  deleteVault(session: KeySession, vault: Vault): Promise<void>
  /** Aktueller Stand eines Tresors vom Server; null, wenn er nicht mehr existiert */
  getVault(session: KeySession, id: string): Promise<Vault | null>

  createEntry(session: KeySession, draft: EntryDraft): Promise<VaultEntry>
  /** Ändert einen Eintrag; ein anderer draft.vaultId verschiebt ihn (neu verschlüsselt, da die Tresor-ID im AAD steht) */
  updateEntry(session: KeySession, entry: VaultEntry, draft: EntryDraft): Promise<VaultEntry>
  setFavorite(session: KeySession, entry: VaultEntry, favorite: boolean): Promise<VaultEntry>
  deleteEntry(session: KeySession, entry: VaultEntry): Promise<void>
  /** Aktueller Stand eines Eintrags vom Server; null, wenn er nicht mehr existiert */
  getEntry(session: KeySession, id: string): Promise<VaultEntry | null>
}

/** Fehler einer Tresoroperation mit verständlicher Meldung (ohne Klartext oder Schlüsseldaten). */
export class VaultError extends Error {
  constructor(
    message: string,
    public readonly kind: 'conflict' | 'not-found' | 'network' | 'session' | 'rejected' | 'damaged' | 'other' = 'other',
  ) {
    super(message)
    this.name = 'VaultError'
  }
}
