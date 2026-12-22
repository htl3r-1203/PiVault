// In-Memory-Nachbildung der KAN-39-Tresor-API für Tests (Revisionen, 404/409, Keyset-Paginierung, Kaskade).
// Sie verhält sich wie backend/app/api/{keys,vaults,entries}.py, prüft aber keine Kryptografie: Der Server sieht
// ohnehin nur Chiffretext. Alle Anfragen werden protokolliert, damit Tests die Payloads prüfen können.

import { ApiError } from '@/services/api'
import type { EntryDto, KeyBundleDto, VaultApi, VaultDto } from '../vaultApi'

const clone = <T>(value: T): T => structuredClone(value)
const notFound = () => new ApiError(404, 'Nicht gefunden.', {}, 'not_found')
const conflict = () => new ApiError(409, 'Veraltete Revision.', {}, 'revision_conflict')

export function createFakeVaultApi(options: { pageSize?: number } = {}) {
  const pageSize = options.pageSize ?? 200
  const vaults = new Map<string, VaultDto>()
  const entries = new Map<string, EntryDto>()
  let bundle: KeyBundleDto | null = null
  const requests: { method: string; path: string; body?: unknown }[] = []
  let failNext: ApiError | null = null
  let clock = Date.parse('2026-12-22T10:00:00Z')

  const now = () => new Date((clock += 1000)).toISOString().replace('.000', '')
  const log = (method: string, path: string, body?: unknown) => {
    requests.push({ method, path, body: clone(body) })
    if (failNext) {
      const error = failNext
      failNext = null
      throw error
    }
  }

  const api: VaultApi = {
    async getKeyBundle() {
      log('GET', '/api/key-bundle')
      if (!bundle) throw notFound()
      return clone(bundle)
    },
    async createKeyBundle(body) {
      log('POST', '/api/key-bundle', body)
      if (bundle) throw new ApiError(409, 'Existiert.', {}, 'key_bundle_exists')
      bundle = clone(body)
      return clone(bundle)
    },
    async listVaults() {
      log('GET', '/api/vaults')
      return [...vaults.values()].map(clone)
    },
    async getVault(id) {
      log('GET', `/api/vaults/${id}`)
      const v = vaults.get(id)
      if (!v) throw notFound()
      return clone(v)
    },
    async createVault(body) {
      log('POST', '/api/vaults', body)
      if (vaults.has(body.id)) throw new ApiError(409, 'ID vergeben.', {}, 'id_conflict')
      const t = now()
      const dto: VaultDto = { ...clone(body), revision: 1, created_at: t, updated_at: t }
      vaults.set(body.id, dto)
      return clone(dto)
    },
    async updateVault(id, body) {
      log('PUT', `/api/vaults/${id}`, body)
      const v = vaults.get(id)
      if (!v) throw notFound()
      if (v.revision !== body.revision) throw conflict()
      const { revision: _ignored, ...fields } = clone(body)
      void _ignored
      Object.assign(v, fields, { revision: v.revision + 1, updated_at: now() })
      return clone(v)
    },
    async deleteVault(id, revision) {
      log('DELETE', `/api/vaults/${id}?revision=${revision}`)
      const v = vaults.get(id)
      if (!v) throw notFound()
      if (v.revision !== revision) throw conflict()
      vaults.delete(id)
      for (const [eid, e] of entries) if (e.vault_id === id) entries.delete(eid)
    },
    async listEntries(after) {
      log('GET', `/api/entries?after=${after ?? ''}`)
      const ids = [...entries.keys()].sort().filter((id) => after === null || id > after)
      const chosen = ids.slice(0, pageSize)
      return {
        items: chosen.map((id) => clone(entries.get(id)!)),
        next_cursor: ids.length > chosen.length ? chosen[chosen.length - 1]! : null,
      }
    },
    async getEntry(id) {
      log('GET', `/api/entries/${id}`)
      const e = entries.get(id)
      if (!e) throw notFound()
      return clone(e)
    },
    async createEntry(vaultId, body) {
      log('POST', `/api/vaults/${vaultId}/entries`, body)
      if (!vaults.has(vaultId)) throw notFound()
      if (entries.has(body.id)) throw new ApiError(409, 'ID vergeben.', {}, 'id_conflict')
      const t = now()
      const dto: EntryDto = { ...clone(body), vault_id: vaultId, revision: 1, created_at: t, updated_at: t }
      entries.set(body.id, dto)
      return clone(dto)
    },
    async updateEntry(id, body) {
      log('PUT', `/api/entries/${id}`, body)
      if (!vaults.has(body.vault_id)) throw notFound()
      const e = entries.get(id)
      if (!e) throw notFound()
      if (e.revision !== body.revision) throw conflict()
      const { revision: _ignored, ...fields } = clone(body)
      void _ignored
      Object.assign(e, fields, { revision: e.revision + 1, updated_at: now() })
      return clone(e)
    },
    async deleteEntry(id, revision) {
      log('DELETE', `/api/entries/${id}?revision=${revision}`)
      const e = entries.get(id)
      if (!e) throw notFound()
      if (e.revision !== revision) throw conflict()
      entries.delete(id)
    },
  }

  return {
    api,
    vaults,
    entries,
    requests,
    setBundle: (value: KeyBundleDto | null) => {
      bundle = value
    },
    getBundle: () => bundle,
    failNextWith: (error: ApiError) => {
      failNext = error
    },
  }
}
