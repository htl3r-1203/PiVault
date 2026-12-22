// Zentraler Zustand der entschlüsselten Tresordaten. Spricht nur mit dem VaultRepository und dem Key-Manager.
//
// Die entschlüsselten Daten existieren nur, solange der Tresor entsperrt ist: Beim Sperren, Abmelden,
// Benutzerwechsel oder einer abgelaufenen Session (401) ruft der Key-Manager onLock auf, und der gesamte
// Zustand wird verworfen. Ergebnisse von Operationen, die während eines Sperrvorgangs noch liefen, werden
// nicht mehr übernommen (KeySession/Epoche, siehe keyManager.ts).

import { reactive, watch } from 'vue'
import { authState, loadUser } from '@/services/auth'
import { createVaultRepository } from '@/services/vault'
import { VaultLockedError, keyManager, type KeySession } from '@/services/vault/keyManager'
import { VaultError } from '@/services/vault/vaultRepository'
import type { DamagedEntry, EntryDraft, Vault, VaultDraft, VaultEntry } from '@/types/vault'
import { ApiError, api, notifyUnauthorized } from '@/services/api'

type Status = 'idle' | 'loading' | 'ready' | 'error'

const state = reactive<{
  status: Status
  error: string
  vaults: Vault[]
  entries: VaultEntry[]
  damaged: DamagedEntry[]
}>({ status: 'idle', error: '', vaults: [], entries: [], damaged: [] })

const repository = createVaultRepository()

function clear() {
  state.status = 'idle'
  state.error = ''
  state.vaults = []
  state.entries = []
  state.damaged = []
}

// Sperren/Abmelden: alle entschlüsselten Daten aus dem Anwendungszustand entfernen
keyManager.onLock(clear)

const errorMessage = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/**
 * Stellt sicher, dass die Server-Session noch zum Benutzer gehört, dessen Schlüssel im Speicher liegt
 * (z. B. nach einer Anmeldung als anderer Benutzer in einem anderen Tab). Sonst: Benutzerwechsel erzwingen.
 */
async function assertSameUser(session: KeySession) {
  let me: { user: { id: number } }
  try {
    me = await api.get<{ user: { id: number } }>('/api/auth/me')
  } catch (e) {
    // Auth-Pfade lösen den globalen 401-Handler nicht aus: abgelaufene Session hier selbst melden
    // (Benutzer verwerfen -> Key-Manager sperrt und leert alles, Weiterleitung zur Anmeldung)
    if (e instanceof ApiError && e.status === 401) {
      notifyUnauthorized()
      throw new VaultLockedError()
    }
    throw e
  }
  if (me.user.id !== session.userId) {
    await loadUser() // setzt den neuen Benutzer; der Key-Manager verwirft daraufhin Schlüssel und Daten
    throw new VaultLockedError()
  }
}

/**
 * 401/403 bei einer Tresoroperation: Server-Session neu abgleichen. 403 entsteht, wenn in einem anderen Tab
 * neu (ggf. als anderer Benutzer) angemeldet wurde und das CSRF-Token dieses Tabs nicht mehr zur Session passt.
 * loadUser() übernimmt Benutzer und CSRF-Token der aktuellen Session; ist es ein anderer Benutzer oder keiner,
 * verwirft der Key-Manager Schlüssel und Daten (fail closed).
 */
async function resyncSession() {
  await loadUser()
  if (!authState.user) notifyUnauthorized()
}

function resyncOnSessionError(e: unknown) {
  if (e instanceof VaultError && e.kind === 'session') void resyncSession()
}

async function load() {
  let session: KeySession
  try {
    session = keyManager.session()
  } catch {
    return
  }
  state.status = 'loading'
  state.error = ''
  try {
    await assertSameUser(session)
    keyManager.assertCurrent(session)
    const snapshot = await repository.load(session)
    if (!keyManager.isCurrent(session)) return
    state.vaults = snapshot.vaults
    state.entries = snapshot.entries
    state.damaged = snapshot.damaged
    state.status = 'ready'
  } catch (e) {
    if (!keyManager.isCurrent(session)) return
    resyncOnSessionError(e)
    state.error = errorMessage(e, 'Die Tresordaten konnten nicht geladen werden.')
    state.status = 'error'
  }
}

// Nach dem Entsperren automatisch laden
watch(
  () => keyManager.state.status,
  (status) => {
    if (status === 'unlocked' && state.status === 'idle') void load()
  },
)

/** Führt eine Operation mit gültiger KeySession aus; das Ergebnis wird nur übernommen, wenn sie noch gilt. */
async function run<T>(operation: (session: KeySession) => Promise<T>, apply: (result: T) => void): Promise<T> {
  const session = keyManager.session()
  let result: T
  try {
    result = await operation(session)
  } catch (e) {
    resyncOnSessionError(e)
    throw e
  }
  keyManager.assertCurrent(session)
  apply(result)
  return result
}

function putEntry(entry: VaultEntry) {
  const index = state.entries.findIndex((e) => e.id === entry.id)
  if (index >= 0) state.entries[index] = entry
  else state.entries.unshift(entry)
}

function putVault(vault: Vault) {
  const index = state.vaults.findIndex((v) => v.id === vault.id)
  if (index >= 0) state.vaults[index] = vault
  else state.vaults.push(vault)
}

/**
 * Nach einem Konflikt oder "nicht gefunden": aktuellen Serverstand holen und in den Zustand übernehmen.
 * So zeigt die Oberfläche die neue Fassung, die Eingaben im offenen Formular bleiben aber erhalten. Ein
 * erneutes Speichern ist eine bewusste Entscheidung des Benutzers (kein automatisches Überschreiben).
 */
async function refreshEntry(session: KeySession, id: string) {
  try {
    const fresh = await repository.getEntry(session, id)
    if (!keyManager.isCurrent(session)) return
    if (fresh) putEntry(fresh)
    else state.entries = state.entries.filter((e) => e.id !== id)
  } catch {
    // Der ursprüngliche Fehler wird ohnehin gemeldet
  }
}

async function refreshVault(session: KeySession, id: string) {
  try {
    const fresh = await repository.getVault(session, id)
    if (!keyManager.isCurrent(session)) return
    if (fresh) putVault(fresh)
    else {
      state.vaults = state.vaults.filter((v) => v.id !== id)
      state.entries = state.entries.filter((e) => e.vaultId !== id)
    }
  } catch {
    // siehe refreshEntry
  }
}

function withEntryRefresh<T>(id: string, operation: (session: KeySession) => Promise<T>) {
  return async (session: KeySession) => {
    try {
      return await operation(session)
    } catch (e) {
      if (e instanceof VaultError && (e.kind === 'conflict' || e.kind === 'not-found')) await refreshEntry(session, id)
      throw e
    }
  }
}

function withVaultRefresh<T>(id: string, operation: (session: KeySession) => Promise<T>) {
  return async (session: KeySession) => {
    try {
      return await operation(session)
    } catch (e) {
      if (e instanceof VaultError && (e.kind === 'conflict' || e.kind === 'not-found')) await refreshVault(session, id)
      throw e
    }
  }
}

export function useVault() {
  return {
    state,
    keys: keyManager.state,
    reload: load,
    vaultName: (id: string) => state.vaults.find((v) => v.id === id)?.name ?? 'Unbekannt',

    async createVault(draft: VaultDraft) {
      return run((s) => repository.createVault(s, draft), putVault)
    },
    async updateVault(vault: Vault, draft: VaultDraft) {
      return run(withVaultRefresh(vault.id, (s) => repository.updateVault(s, vault, draft)), putVault)
    },
    async deleteVault(vault: Vault) {
      await run(withVaultRefresh(vault.id, (s) => repository.deleteVault(s, vault)), () => {
        // Der Server löscht die Einträge des Tresors mit (ON DELETE CASCADE)
        state.vaults = state.vaults.filter((v) => v.id !== vault.id)
        state.entries = state.entries.filter((e) => e.vaultId !== vault.id)
        state.damaged = state.damaged.filter((e) => e.vaultId !== vault.id)
      })
    },

    async createEntry(draft: EntryDraft) {
      return run((s) => repository.createEntry(s, draft), putEntry)
    },
    async updateEntry(entry: VaultEntry, draft: EntryDraft) {
      return run(withEntryRefresh(entry.id, (s) => repository.updateEntry(s, entry, draft)), putEntry)
    },
    async setFavorite(entry: VaultEntry, favorite: boolean) {
      return run(withEntryRefresh(entry.id, (s) => repository.setFavorite(s, entry, favorite)), putEntry)
    },
    async deleteEntry(entry: VaultEntry) {
      await run(withEntryRefresh(entry.id, (s) => repository.deleteEntry(s, entry)), () => {
        state.entries = state.entries.filter((e) => e.id !== entry.id)
      })
    },
  }
}
