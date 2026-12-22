// Key-Manager: Zustände, Einrichten/Entsperren mit echter Argon2id-Ableitung, Sperren und Race Conditions.
// HTTP (vaultApi) und der Anmeldestatus werden ersetzt; die Kryptografie ist echt (Ableitung im Haupt-Thread).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import { ApiError } from '@/services/api'
import { AUTO_LOCK_MS, VaultLockedError, createKeyManager } from '../keyManager'
import { createFakeVaultApi } from './fakeVaultApi'

const MASTER = 'SYNTH-Master-Passwort-6b1e!'
let fake: ReturnType<typeof createFakeVaultApi>
let auth: { user: { id: number } | null }

/** Neuer Key-Manager = Zustand wie nach dem Neuladen der Seite (Server-Daten bleiben in `fake`) */
async function load(userId: number | null = 7) {
  auth = reactive({ user: userId === null ? null : { id: userId } })
  const keyManager = createKeyManager({ api: fake.api, auth })
  await settle()
  return { keyManager, VaultLockedError, checkInactivity: keyManager.checkInactivity, AUTO_LOCK_MS }
}

/** Wartet, bis ausstehende Promises und Vue-Watcher abgearbeitet sind */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await nextTick()
    await new Promise((r) => setTimeout(r, 0))
  }
}

async function waitFor(check: () => boolean, timeout = 20000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('Zeitüberschreitung')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** Legt mit einem eigenen Key-Manager ein Schlüsselpaket für Benutzer 7 an */
async function createBundle() {
  const { keyManager } = await load(7)
  await keyManager.setup(MASTER)
  expect(keyManager.state.status).toBe('unlocked')
}

beforeEach(() => {
  fake = createFakeVaultApi()
})

describe('Key-Manager', () => {
  it('ohne Anmeldung: nicht initialisiert, keine Session', async () => {
    const { keyManager, VaultLockedError } = await load(null)
    expect(keyManager.state.status).toBe('uninitialized')
    expect(() => keyManager.session()).toThrow(VaultLockedError)
  })

  it('ohne Schlüsselpaket: Einrichtung erforderlich, danach entsperrt; das Masterpasswort wird nie gesendet', async () => {
    const { keyManager } = await load(7)
    expect(keyManager.state.status).toBe('setup-required')
    await keyManager.setup(MASTER)
    expect(keyManager.state.status).toBe('unlocked')
    const session = keyManager.session()
    expect(session.userId).toBe(7)
    expect(session.key.extractable).toBe(false)
    expect(session.key.usages.sort()).toEqual(['decrypt', 'encrypt'])

    const posts = fake.requests.filter((r) => r.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(JSON.stringify(fake.requests)).not.toContain(MASTER)
    expect(Object.keys(posts[0]!.body as object).sort()).toEqual([
      'encrypted_vault_key',
      'kdf_params',
      'kdf_salt',
      'vault_key_nonce',
      'vault_key_tag',
    ])
  })

  it('mit Schlüsselpaket: gesperrt; falsches Passwort wird abgelehnt, richtiges entsperrt', async () => {
    await createBundle()
    const { keyManager } = await load(7)
    expect(keyManager.state.status).toBe('locked')

    await keyManager.unlock('SYNTH-falsches-Passwort')
    expect(keyManager.state.status).toBe('locked')
    expect(keyManager.state.error).toBe('Das Masterpasswort ist nicht korrekt.')
    expect(() => keyManager.session()).toThrow()

    await keyManager.unlock(MASTER)
    expect(keyManager.state.status).toBe('unlocked')
    expect(keyManager.state.error).toBe('')
  })

  it('"Neuladen" (neues Modul) verlangt erneutes Entsperren', async () => {
    await createBundle()
    const { keyManager } = await load(7)
    expect(keyManager.state.status).toBe('locked')
    expect(() => keyManager.session()).toThrow()
  })

  it('manuelles Sperren entfernt den Schlüssel, ruft onLock auf und macht Sessions ungültig', async () => {
    await createBundle()
    const { keyManager, VaultLockedError } = await load(7)
    await keyManager.unlock(MASTER)
    const session = keyManager.session()
    const listener = vi.fn()
    keyManager.onLock(listener)

    keyManager.lock()
    expect(keyManager.state.status).toBe('locked')
    expect(keyManager.state.lockReason).toBe('manual')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(keyManager.isCurrent(session)).toBe(false)
    expect(() => keyManager.assertCurrent(session)).toThrow(VaultLockedError)
    expect(() => keyManager.session()).toThrow(VaultLockedError)
  })

  it('sperrt automatisch nach fünf Minuten Inaktivität', async () => {
    await createBundle()
    const { keyManager, checkInactivity, AUTO_LOCK_MS } = await load(7)
    await keyManager.unlock(MASTER)
    expect(checkInactivity(Date.now() + AUTO_LOCK_MS - 5000)).toBe(false)
    expect(keyManager.state.status).toBe('unlocked')
    expect(checkInactivity(Date.now() + AUTO_LOCK_MS)).toBe(true)
    expect(keyManager.state.status).toBe('locked')
    expect(keyManager.state.lockReason).toBe('inactivity')
  })

  it('Sperren während des Entsperrens verwirft das Ergebnis', async () => {
    await createBundle()
    const { keyManager } = await load(7)
    const pending = keyManager.unlock(MASTER)
    expect(keyManager.state.status).toBe('unlocking')
    keyManager.lock()
    await pending
    expect(keyManager.state.status).toBe('locked')
    expect(() => keyManager.session()).toThrow()
  })

  it('parallele Entsperrversuche: nur der erste läuft', async () => {
    await createBundle()
    const { keyManager } = await load(7)
    const requestsBefore = fake.requests.length
    await Promise.all([keyManager.unlock(MASTER), keyManager.unlock(MASTER), keyManager.unlock('falsch')])
    expect(keyManager.state.status).toBe('unlocked')
    expect(fake.requests.length).toBe(requestsBefore)
  })

  it('Abmelden während des Entsperrens: kein Schlüssel, Zustand nicht initialisiert', async () => {
    await createBundle()
    const { keyManager } = await load(7)
    const pending = keyManager.unlock(MASTER)
    auth.user = null
    await settle()
    await pending
    expect(keyManager.state.status).toBe('uninitialized')
    expect(() => keyManager.session()).toThrow()
  })

  it('Abmelden (bzw. 401 -> clearUser) sperrt und verwirft alles', async () => {
    const { keyManager } = await load(7)
    await keyManager.setup(MASTER)
    const listener = vi.fn()
    keyManager.onLock(listener)
    auth.user = null
    await settle()
    expect(keyManager.state.status).toBe('uninitialized')
    expect(listener).toHaveBeenCalled()
    expect(() => keyManager.session()).toThrow()
  })

  it('Benutzerwechsel übernimmt weder Schlüssel noch Schlüsselpaket des vorherigen Benutzers', async () => {
    const { keyManager } = await load(7)
    await keyManager.setup(MASTER)
    const old = keyManager.session()

    // Benutzer 8 hat (in diesem Fake) kein eigenes Paket
    fake.setBundle(null)
    auth.user = { id: 8 }
    await settle()
    expect(keyManager.isCurrent(old)).toBe(false)
    expect(keyManager.state.status).toBe('setup-required')
    expect(() => keyManager.session()).toThrow()
  })

  it('parallele Einrichtung: vorhandenes Paket wird nie überschrieben, sondern zum Entsperren verwendet', async () => {
    const { keyManager } = await load(7)
    expect(keyManager.state.status).toBe('setup-required')
    // Ein anderer Tab richtet zuerst ein
    const otherAuth = reactive({ user: { id: 7 } })
    const other = { keyManager: createKeyManager({ api: fake.api, auth: otherAuth }) }
    await settle()
    expect(other.keyManager.state.status).toBe('setup-required')
    await other.keyManager.setup(MASTER)
    const winner = structuredClone(fake.getBundle())

    await keyManager.setup('SYNTH-anderes-Masterpasswort')
    expect(keyManager.state.status).toBe('locked')
    expect(keyManager.state.notice).toContain('nichts überschrieben')
    expect(fake.getBundle()).toEqual(winner)
    await keyManager.unlock(MASTER)
    expect(keyManager.state.status).toBe('unlocked')
  })

  it('ungültiges Schlüsselpaket (KDF-Parameter außerhalb der Grenzen): Fehler, keine Einrichtung', async () => {
    await createBundle()
    const bundle = fake.getBundle()!
    fake.setBundle({ ...bundle, kdf_params: { ...bundle.kdf_params, m: 1_048_576 } })
    const { keyManager } = await load(7)
    expect(keyManager.state.status).toBe('error')
    await keyManager.setup(MASTER)
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1) // nur das ursprüngliche
  })

  it('manipuliertes Schlüsselpaket (Tag) wird wie ein falsches Passwort abgelehnt', async () => {
    await createBundle()
    const bundle = fake.getBundle()!
    const tag = bundle.vault_key_tag
    fake.setBundle({ ...bundle, vault_key_tag: (tag[0] === 'A' ? 'B' : 'A') + tag.slice(1) })
    const { keyManager } = await load(7)
    await keyManager.unlock(MASTER)
    expect(keyManager.state.status).toBe('locked')
    expect(keyManager.state.error).toBe('Das Masterpasswort ist nicht korrekt.')
  })

  it('Netzwerkfehler beim Laden des Pakets: Fehlerzustand mit Wiederholung', async () => {
    fake.failNextWith(new ApiError(0, 'Der Server ist nicht erreichbar.', {}, 'network'))
    const { keyManager } = await load(7)
    expect(keyManager.state.status).toBe('error')
    expect(keyManager.state.error).toContain('nicht erreichbar')
    await keyManager.retry()
    await waitFor(() => keyManager.state.status !== 'checking')
    expect(keyManager.state.status).toBe('setup-required')
  })
})
