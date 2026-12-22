// Datentypen des Tresors im Browser. Die Inhalte sind bereits clientseitig entschlüsselt und existieren nur im
// Arbeitsspeicher, solange der Tresor entsperrt ist (siehe services/vault/keyManager.ts).

export interface Vault {
  id: string
  name: string
  description: string
  /** Serverseitige Revision für optimistische Sperre (veraltet -> Konflikt statt Überschreiben) */
  revision: number
  /** true, wenn Name oder Beschreibung nicht entschlüsselt werden konnten (beschädigt oder manipuliert) */
  damaged: boolean
}

export interface VaultEntry {
  id: string
  vaultId: string
  name: string
  username: string
  password: string
  url: string
  notes: string
  favorite: boolean
  /** ISO-8601-Zeitstempel der letzten Änderung (vom Server, nicht verschlüsselt) */
  updatedAt: string
  revision: number
}

/** Vom Benutzer bearbeitbare Felder eines Eintrags */
export interface EntryDraft {
  vaultId: string
  name: string
  username: string
  password: string
  url: string
  notes: string
}

/** Vom Benutzer bearbeitbare Felder eines Tresors */
export interface VaultDraft {
  name: string
  description: string
}

/** Ein Eintrag, der vom Server kam, aber nicht entschlüsselt werden konnte */
export interface DamagedEntry {
  id: string
  vaultId: string
  revision: number
}
