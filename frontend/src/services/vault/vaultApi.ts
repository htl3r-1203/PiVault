// HTTP-Aufrufe der Tresor-API (KAN-39) und Umwandlung des Schlüsselpakets.
//
// Hier gibt es nur Chiffretext: Alle Binärfelder sind base64url ohne Padding, IDs sind UUIDv4. Die Struktur
// entspricht exakt backend/app/schemas/vault.py. Ver- und Entschlüsselung passieren NICHT hier, sondern im
// EncryptedVaultRepository bzw. im Key-Manager.

import { NONCE_BYTES, TAG_BYTES, WRAPPED_KEY_BYTES, base64urlDecode, base64urlEncode, validateBundle } from '@/crypto'
import type { KdfParams, VaultKeyBundle } from '@/crypto'
import { api } from '@/services/api'

export interface KeyBundleDto {
  kdf_salt: string
  kdf_params: KdfParams
  encrypted_vault_key: string
  vault_key_nonce: string
  vault_key_tag: string
}

export interface VaultBodyDto {
  format_version: number
  encrypted_name: string
  name_nonce: string
  name_tag: string
  encrypted_description: string | null
  description_nonce: string | null
  description_tag: string | null
}

export interface VaultDto extends VaultBodyDto {
  id: string
  revision: number
  created_at: string
  updated_at: string
}

export interface EntryBodyDto {
  format_version: number
  encrypted_data: string
  nonce: string
  auth_tag: string
}

export interface EntryDto extends EntryBodyDto {
  id: string
  vault_id: string
  revision: number
  created_at: string
  updated_at: string
}

export interface EntryPageDto {
  items: EntryDto[]
  next_cursor: string | null
}

/** Höchstwert für ?limit (ENTRIES_PAGE_MAX in backend/app/api/entries.py) */
export const ENTRIES_PAGE_LIMIT = 200

const path = encodeURIComponent

export const vaultApi = {
  getKeyBundle: () => api.get<KeyBundleDto>('/api/key-bundle'),
  createKeyBundle: (body: KeyBundleDto) => api.post<KeyBundleDto>('/api/key-bundle', body),

  listVaults: () => api.get<VaultDto[]>('/api/vaults'),
  getVault: (id: string) => api.get<VaultDto>(`/api/vaults/${path(id)}`),
  createVault: (body: VaultBodyDto & { id: string }) => api.post<VaultDto>('/api/vaults', body),
  updateVault: (id: string, body: VaultBodyDto & { revision: number }) => api.put<VaultDto>(`/api/vaults/${path(id)}`, body),
  deleteVault: (id: string, revision: number) => api.delete(`/api/vaults/${path(id)}?revision=${revision}`),

  listEntries: (after: string | null) =>
    api.get<EntryPageDto>(`/api/entries?limit=${ENTRIES_PAGE_LIMIT}${after ? `&after=${path(after)}` : ''}`),
  getEntry: (id: string) => api.get<EntryDto>(`/api/entries/${path(id)}`),
  createEntry: (vaultId: string, body: EntryBodyDto & { id: string }) =>
    api.post<EntryDto>(`/api/vaults/${path(vaultId)}/entries`, body),
  updateEntry: (id: string, body: EntryBodyDto & { vault_id: string; revision: number }) =>
    api.put<EntryDto>(`/api/entries/${path(id)}`, body),
  deleteEntry: (id: string, revision: number) => api.delete(`/api/entries/${path(id)}?revision=${revision}`),
}

export type VaultApi = typeof vaultApi

/** Schlüsselpaket (Bytes) -> JSON für POST /api/key-bundle */
export function bundleToDto(bundle: VaultKeyBundle): KeyBundleDto {
  return {
    kdf_salt: base64urlEncode(bundle.kdfSalt),
    kdf_params: { ...bundle.kdfParams },
    encrypted_vault_key: base64urlEncode(bundle.encryptedVaultKey),
    vault_key_nonce: base64urlEncode(bundle.nonce),
    vault_key_tag: base64urlEncode(bundle.tag),
  }
}

/**
 * JSON vom Server -> geprüftes Schlüsselpaket. Der Server gilt als nicht vertrauenswürdig: Längen und
 * KDF-Parameter werden streng geprüft (validateBundle), sonst CryptoFormatError.
 */
export function bundleFromDto(dto: unknown): VaultKeyBundle {
  const d = (typeof dto === 'object' && dto !== null ? dto : {}) as Partial<Record<keyof KeyBundleDto, unknown>>
  const bytes = (value: unknown, max: number) => base64urlDecode(typeof value === 'string' ? value : '', max)
  return validateBundle({
    kdfSalt: bytes(d.kdf_salt, 32),
    kdfParams: d.kdf_params,
    encryptedVaultKey: bytes(d.encrypted_vault_key, WRAPPED_KEY_BYTES),
    nonce: bytes(d.vault_key_nonce, NONCE_BYTES),
    tag: bytes(d.vault_key_tag, TAG_BYTES),
  })
}
