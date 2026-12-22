// Einziger Ort, an dem die konkrete Tresor-Implementierung gewählt wird: das verschlüsselte Repository.
// Es gibt bewusst keinen Ersatz durch Demo-Daten, wenn die API nicht erreichbar ist oder einen Fehler meldet.
import { createEncryptedVaultRepository } from './encryptedVaultRepository'
import { keyManager } from './keyManager'
import type { VaultRepository } from './vaultRepository'

export type { VaultRepository }
export const createVaultRepository = (): VaultRepository =>
  createEncryptedVaultRepository(undefined, (session) => keyManager.assertCurrent(session))
