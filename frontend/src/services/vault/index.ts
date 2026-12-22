// Einziger Ort, an dem die konkrete Tresor-Implementierung gewählt wird: das verschlüsselte Repository.
// Es gibt bewusst keinen Ersatz durch Demo-Daten, wenn die API nicht erreichbar ist oder einen Fehler meldet.
import { createEncryptedVaultRepository } from './encryptedVaultRepository'
import { keyManager } from './keyManager'
import { vaultApi } from './vaultApi'
import type { VaultRepository } from './vaultRepository'

export type { VaultRepository }
// Jede Repository-Operation setzt eine gültige KeySession voraus (geprüft durch den Key-Manager).
export const createVaultRepository = (): VaultRepository =>
  createEncryptedVaultRepository(vaultApi, (session) => keyManager.assertCurrent(session))
