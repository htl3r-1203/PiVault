// EncryptedVaultRepository mit echter Kryptografie (Web Crypto in Node) gegen die In-Memory-API.
import { describe, expect, it } from 'vitest'
import { base64urlDecode, base64urlEncode, generateAesKey } from '@/crypto'
import { ApiError } from '@/services/api'
import type { EntryDraft } from '@/types/vault'
import { DAMAGED_VAULT_NAME, createEncryptedVaultRepository } from '../encryptedVaultRepository'
import { VaultLockedError, type KeySession } from '../keyManager'
import { VaultError } from '../vaultRepository'
import { createFakeVaultApi } from './fakeVaultApi'

// Synthetische Testwerte; keiner davon darf je im Klartext an die API gehen
const SECRET = {
  vaultName: 'SYNTH-Tresorname-7f3a',
  vaultDescription: 'SYNTH-Beschreibung-91c2',
  entryName: 'SYNTH-Dienst-55e1',
  username: 'synth.user.4b8d',
  password: 'SYNTH-Passwort-x9Q!c7',
  url: 'https://synth-4410.example.org/login',
  notes: 'SYNTH-Notiz-Geheimnis-0d2e',
}

async function setup(options: { pageSize?: number; userId?: number } = {}) {
  const fake = createFakeVaultApi(options)
  const session: KeySession = { key: await generateAesKey(), userId: options.userId ?? 7, epoch: 1 }
  let locked = false
  const repo = createEncryptedVaultRepository(fake.api, () => {
    if (locked) throw new VaultLockedError()
  })
  const lock = () => {
    locked = true
  }
  return { fake, session, repo, lock }
}

function draft(vaultId: string, overrides: Partial<EntryDraft> = {}): EntryDraft {
  return {
    vaultId,
    name: SECRET.entryName,
    username: SECRET.username,
    password: SECRET.password,
    url: SECRET.url,
    notes: SECRET.notes,
    ...overrides,
  }
}

function expectNoPlaintext(value: unknown) {
  const text = JSON.stringify(value)
  for (const secret of Object.values(SECRET)) expect(text).not.toContain(secret)
}

/** Ein Byte eines base64url-Felds verändern */
function flip(text: string, index = 0): string {
  const bytes = base64urlDecode(text, 1 << 20)
  bytes[index]! ^= 0x01
  return base64urlEncode(bytes)
}

describe('EncryptedVaultRepository', () => {
  it('verschlüsselt Tresor und Eintrag und entschlüsselt sie beim Laden wieder', async () => {
    const { fake, session, repo } = await setup()
    const vault = await repo.createVault(session, { name: SECRET.vaultName, description: SECRET.vaultDescription })
    const entry = await repo.createEntry(session, draft(vault.id))

    const snapshot = await repo.load(session)
    expect(snapshot.damaged).toEqual([])
    expect(snapshot.vaults).toEqual([
      { id: vault.id, name: SECRET.vaultName, description: SECRET.vaultDescription, revision: 1, damaged: false },
    ])
    expect(snapshot.entries).toHaveLength(1)
    expect(snapshot.entries[0]).toMatchObject({ ...draft(vault.id), id: entry.id, favorite: false, revision: 1 })

    // Weder in den Anfragen noch im "Serverspeicher" steht Klartext
    expectNoPlaintext(fake.requests)
    expectNoPlaintext([...fake.vaults.values(), ...fake.entries.values()])
  })

  it('erzeugt UUIDv4-IDs und für jede Verschlüsselung eine neue Nonce', async () => {
    const { fake, session, repo } = await setup()
    const vault = await repo.createVault(session, { name: 'A', description: '' })
    const a = await repo.createEntry(session, draft(vault.id))
    const b = await repo.createEntry(session, draft(vault.id))
    expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const nonces = [...fake.entries.values()].map((e) => e.nonce)
    expect(new Set(nonces).size).toBe(2)
    expect(fake.entries.get(a.id)!.encrypted_data).not.toBe(fake.entries.get(b.id)!.encrypted_data)
    // Leere Beschreibung: keine Beschreibungsfelder
    expect(fake.vaults.get(vault.id)!.encrypted_description).toBeNull()
  })

  it('bearbeitet, verschiebt und favorisiert Einträge (jeweils neu verschlüsselt)', async () => {
    const { fake, session, repo } = await setup()
    const v1 = await repo.createVault(session, { name: 'Eins', description: '' })
    const v2 = await repo.createVault(session, { name: 'Zwei', description: '' })
    let entry = await repo.createEntry(session, draft(v1.id))
    const before = fake.entries.get(entry.id)!.nonce

    entry = await repo.updateEntry(session, entry, draft(v2.id, { password: 'SYNTH-Neu-1' }))
    expect(entry).toMatchObject({ vaultId: v2.id, password: 'SYNTH-Neu-1', revision: 2 })
    expect(fake.entries.get(entry.id)!.vault_id).toBe(v2.id)
    expect(fake.entries.get(entry.id)!.nonce).not.toBe(before)

    entry = await repo.setFavorite(session, entry, true)
    expect(entry).toMatchObject({ favorite: true, revision: 3, password: 'SYNTH-Neu-1' })
    const reloaded = await repo.load(session)
    expect(reloaded.entries[0]).toMatchObject({ vaultId: v2.id, favorite: true })
    expect(JSON.stringify(fake.requests)).not.toContain('favorite')
  })

  it('meldet Revisionskonflikte und überschreibt nichts', async () => {
    const { fake, session, repo } = await setup()
    const vault = await repo.createVault(session, { name: 'T', description: '' })
    const entry = await repo.createEntry(session, draft(vault.id))
    await repo.updateEntry(session, entry, draft(vault.id, { password: 'SYNTH-Gewinner' }))
    const stored = structuredClone(fake.entries.get(entry.id))

    // Veraltete Fassung (Revision 1) speichern -> Konflikt
    const error = await repo.updateEntry(session, entry, draft(vault.id, { password: 'SYNTH-Verlierer' })).catch((e) => e)
    expect(error).toBeInstanceOf(VaultError)
    expect(error.kind).toBe('conflict')
    expect(error.message).toContain('nicht gespeichert')
    expect(fake.entries.get(entry.id)).toEqual(stored)
    const deleteError = await repo.deleteEntry(session, entry).catch((e) => e)
    expect(deleteError).toMatchObject({ kind: 'conflict' })
    expect(deleteError.message).toContain('konnte nicht gelöscht werden')
    expect(fake.entries.has(entry.id)).toBe(true)
    await expect(repo.updateVault(session, { ...vault, revision: 99 }, { name: 'X', description: '' })).rejects.toMatchObject({
      kind: 'conflict',
    })
    await expect(repo.deleteVault(session, { ...vault, revision: 99 })).rejects.toMatchObject({
      kind: 'conflict',
      message: expect.stringContaining('konnte nicht gelöscht werden'),
    })
    expect(fake.vaults.has(vault.id)).toBe(true)
    // Aktueller Stand lässt sich nachladen
    expect((await repo.getEntry(session, entry.id))!.password).toBe('SYNTH-Gewinner')
  })

  it('löscht Einträge und Tresore (Einträge des Tresors kaskadierend)', async () => {
    const { fake, session, repo } = await setup()
    const vault = await repo.createVault(session, { name: 'T', description: '' })
    const keep = await repo.createVault(session, { name: 'K', description: '' })
    const a = await repo.createEntry(session, draft(vault.id))
    await repo.createEntry(session, draft(vault.id))
    const c = await repo.createEntry(session, draft(keep.id))
    await repo.deleteEntry(session, a)
    expect(fake.entries.has(a.id)).toBe(false)
    await repo.deleteVault(session, vault)
    const snapshot = await repo.load(session)
    expect(snapshot.vaults.map((v) => v.id)).toEqual([keep.id])
    expect(snapshot.entries.map((e) => e.id)).toEqual([c.id])
    expect(await repo.getEntry(session, a.id)).toBeNull()
  })

  it('bearbeitet Tresore (Name und Beschreibung, auch Entfernen der Beschreibung)', async () => {
    const { fake, session, repo } = await setup()
    let vault = await repo.createVault(session, { name: SECRET.vaultName, description: SECRET.vaultDescription })
    vault = await repo.updateVault(session, vault, { name: 'Neu', description: '' })
    expect(vault).toMatchObject({ name: 'Neu', description: '', revision: 2 })
    expect(fake.vaults.get(vault.id)!.encrypted_description).toBeNull()
    expect((await repo.load(session)).vaults[0]).toMatchObject({ name: 'Neu', description: '' })
  })

  it('lädt alle Seiten (Paginierung) und bricht bei einem hängenden Cursor ab', async () => {
    const { fake, session, repo } = await setup({ pageSize: 3 })
    const vault = await repo.createVault(session, { name: 'T', description: '' })
    for (let i = 0; i < 8; i++) await repo.createEntry(session, draft(vault.id, { name: `E${i}` }))
    const snapshot = await repo.load(session)
    expect(snapshot.entries).toHaveLength(8)
    expect(fake.requests.filter((r) => r.path.startsWith('/api/entries?')).length).toBe(3)

    // Server liefert immer denselben Cursor: keine Endlosschleife
    const stuck = { ...fake.api, listEntries: async () => ({ items: [], next_cursor: '11111111-1111-4111-8111-111111111111' }) }
    const repo2 = createEncryptedVaultRepository(stuck, () => {})
    await expect(repo2.load(session)).resolves.toMatchObject({ entries: [] })
  })

  describe('Manipulation und falscher Kontext', () => {
    async function withEntries() {
      const ctx = await setup()
      const vault = await ctx.repo.createVault(ctx.session, { name: 'T', description: 'D' })
      const other = await ctx.repo.createVault(ctx.session, { name: 'O', description: '' })
      const good = await ctx.repo.createEntry(ctx.session, draft(vault.id, { name: 'gut' }))
      const bad = await ctx.repo.createEntry(ctx.session, draft(vault.id, { name: 'schlecht' }))
      return { ...ctx, vault, other, good, bad, stored: ctx.fake.entries.get(bad.id)! }
    }

    async function expectDamaged(ctx: Awaited<ReturnType<typeof withEntries>>) {
      const snapshot = await ctx.repo.load(ctx.session)
      expect(snapshot.entries.map((e) => e.id)).toEqual([ctx.good.id])
      expect(snapshot.damaged.map((d) => d.id)).toEqual([ctx.bad.id])
    }

    it('erkennt veränderten Chiffretext', async () => {
      const ctx = await withEntries()
      ctx.stored.encrypted_data = flip(ctx.stored.encrypted_data, 5)
      await expectDamaged(ctx)
    })

    it('erkennt veränderte Nonce', async () => {
      const ctx = await withEntries()
      ctx.stored.nonce = flip(ctx.stored.nonce)
      await expectDamaged(ctx)
    })

    it('erkennt veränderten Auth-Tag', async () => {
      const ctx = await withEntries()
      ctx.stored.auth_tag = flip(ctx.stored.auth_tag, 15)
      await expectDamaged(ctx)
    })

    it('erkennt falsches AAD: Eintrag ohne Neuverschlüsselung in einen anderen Tresor verschoben', async () => {
      const ctx = await withEntries()
      ctx.stored.vault_id = ctx.other.id
      await expectDamaged(ctx)
    })

    it('erkennt falsches AAD: Chiffretext unter fremder Eintrags-ID', async () => {
      const ctx = await withEntries()
      const copy = { ...ctx.fake.entries.get(ctx.good.id)!, id: ctx.bad.id }
      ctx.fake.entries.set(ctx.bad.id, copy)
      await expectDamaged(ctx)
    })

    it('lehnt unbekannte Formatversion und ungültige Längen ab', async () => {
      const ctx = await withEntries()
      ctx.stored.format_version = 2
      await expectDamaged(ctx)
      ctx.stored.format_version = 1
      ctx.stored.nonce = 'AAAA'
      await expectDamaged(ctx)
    })

    it('kennzeichnet einen Tresor mit manipuliertem Namen als beschädigt', async () => {
      const ctx = await withEntries()
      const v = ctx.fake.vaults.get(ctx.vault.id)!
      v.name_tag = flip(v.name_tag)
      const snapshot = await ctx.repo.load(ctx.session)
      expect(snapshot.vaults.find((x) => x.id === ctx.vault.id)).toMatchObject({ damaged: true, name: DAMAGED_VAULT_NAME })
      // Die Einträge des Tresors sind davon unabhängig lesbar
      expect(snapshot.entries).toHaveLength(2)
    })

    it('Benutzertrennung: anderer Benutzer bzw. anderer Schlüssel kann nichts entschlüsseln', async () => {
      const ctx = await withEntries()
      const otherUser: KeySession = { ...ctx.session, userId: 8 }
      const a = await ctx.repo.load(otherUser)
      expect(a.entries).toEqual([])
      expect(a.damaged).toHaveLength(2)
      expect(a.vaults.every((v) => v.damaged)).toBe(true)

      const otherKey: KeySession = { ...ctx.session, key: await generateAesKey() }
      const b = await ctx.repo.load(otherKey)
      expect(b.entries).toEqual([])
      expect(b.vaults.every((v) => v.damaged)).toBe(true)
    })
  })

  describe('Fehlerbehandlung', () => {
    it('bricht beim Sperren mitten im Laden ab und liefert keine Daten', async () => {
      const { session, repo, lock, fake } = await setup()
      const vault = await repo.createVault(session, { name: 'T', description: '' })
      await repo.createEntry(session, draft(vault.id))
      const original = fake.api.listEntries
      fake.api.listEntries = async (after) => {
        lock()
        return original(after)
      }
      await expect(repo.load(session)).rejects.toBeInstanceOf(VaultLockedError)
    })

    it('sendet nach dem Sperren keine Änderung mehr', async () => {
      const { session, repo, lock, fake } = await setup()
      const vault = await repo.createVault(session, { name: 'T', description: '' })
      lock()
      const count = fake.requests.length
      await expect(repo.createEntry(session, draft(vault.id))).rejects.toBeInstanceOf(VaultLockedError)
      expect(fake.requests.length).toBe(count)
    })

    it('gesperrt: keine Operation erreicht die API, auch nicht lesend', async () => {
      const { session, repo, lock, fake } = await setup()
      const vault = await repo.createVault(session, { name: 'T', description: '' })
      const entry = await repo.createEntry(session, draft(vault.id))
      lock()
      const count = fake.requests.length
      const attempts: Array<[string, () => Promise<unknown>]> = [
        ['load', () => repo.load(session)],
        ['getVault', () => repo.getVault(session, vault.id)],
        ['getEntry', () => repo.getEntry(session, entry.id)],
        ['createVault', () => repo.createVault(session, { name: 'Neu', description: '' })],
        ['updateVault', () => repo.updateVault(session, vault, { name: 'Neu', description: '' })],
        ['deleteVault', () => repo.deleteVault(session, vault)],
        ['createEntry', () => repo.createEntry(session, draft(vault.id))],
        ['updateEntry', () => repo.updateEntry(session, entry, draft(vault.id, { name: 'Neu' }))],
        ['setFavorite', () => repo.setFavorite(session, entry, true)],
        ['deleteEntry', () => repo.deleteEntry(session, entry)],
      ]
      for (const [name, attempt] of attempts) {
        await expect(attempt(), name).rejects.toBeInstanceOf(VaultLockedError)
      }
      expect(fake.requests.length).toBe(count)
    })

    it('übersetzt Netzwerk-, Sitzungs- und Limitfehler in verständliche Meldungen', async () => {
      const { session, repo, fake } = await setup()
      const vault = await repo.createVault(session, { name: 'T', description: '' })
      fake.failNextWith(new ApiError(0, 'Der Server ist nicht erreichbar.', {}, 'network'))
      await expect(repo.createEntry(session, draft(vault.id))).rejects.toMatchObject({ kind: 'network' })
      fake.failNextWith(new ApiError(401, 'Nicht angemeldet.'))
      await expect(repo.load(session)).rejects.toMatchObject({ kind: 'session' })
      fake.failNextWith(new ApiError(409, 'Höchstzahl von 100 Tresoren erreicht.', {}, 'limit_reached'))
      await expect(repo.createVault(session, { name: 'X', description: '' })).rejects.toThrow('Höchstzahl')
      fake.failNextWith(new ApiError(403, 'CSRF'))
      await expect(repo.deleteVault(session, vault)).rejects.toMatchObject({ kind: 'session' })
    })

    it('lehnt leere und zu lange Tresornamen ab, ohne etwas zu senden', async () => {
      const { session, repo, fake } = await setup()
      await expect(repo.createVault(session, { name: '  ', description: '' })).rejects.toThrow('Namen')
      await expect(repo.createVault(session, { name: 'x'.repeat(1025), description: '' })).rejects.toThrow('zu lang')
      expect(fake.requests).toEqual([])
    })
  })
})
