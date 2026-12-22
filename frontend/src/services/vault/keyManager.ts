// Key-Manager: einziger Ort, an dem der entschlüsselte Tresorschlüssel (Vault Key) existiert.
//
// Zustände (state.status):
//   uninitialized   kein angemeldeter Benutzer
//   checking        Schlüsselpaket wird vom Server geladen
//   setup-required  der Benutzer hat noch kein Schlüsselpaket -> Masterpasswort einrichten
//   locked          Schlüsselpaket vorhanden, Vault Key nicht im Speicher -> Masterpasswort eingeben
//   unlocking       Argon2id-Ableitung und Entpacken (bzw. Einrichten) laufen
//   unlocked        Vault Key liegt als NICHT extrahierbarer CryptoKey im Arbeitsspeicher
//   error           Schlüsselpaket konnte nicht geladen werden oder ist ungültig
//
// Speicherort: Der Vault Key liegt ausschließlich in der Modulvariable `vaultKey` (nicht reaktiv, nicht im
// Vue-Zustand, nie in localStorage/sessionStorage/IndexedDB/Cookies). Das Masterpasswort wird nur als
// Funktionsargument durchgereicht und nirgends abgelegt. Nach einem Neuladen der Seite ist der Schlüssel weg,
// der Tresor muss erneut entsperrt werden.
//
// Grenzen: JavaScript erlaubt kein gezieltes Löschen von Speicher. "Sperren" entfernt alle Referenzen auf
// Schlüssel und entschlüsselte Daten aus dem erreichbaren Anwendungszustand; wann der Browser den Speicher
// tatsächlich freigibt oder überschreibt, ist nicht steuerbar. Strings (z. B. das eingetippte Passwort im
// Eingabefeld) lassen sich nicht überschreiben.
//
// Race Conditions: Jede Zustandsänderung, die Schlüssel ungültig macht (Sperren, Abmelden, Benutzerwechsel),
// erhöht `epoch`. Asynchrone Vorgänge merken sich die Epoche beim Start und verwerfen ihr Ergebnis, wenn sie
// sich inzwischen geändert hat. Tresoroperationen erhalten eine KeySession; das Repository prüft vor jedem
// Schritt mit assertCurrent(), dass diese noch gilt.

import { reactive, readonly, watch } from 'vue'
import { CryptoFormatError, CryptoUnavailableError, DecryptionError, KdfError, createVaultKey, unlockVaultKey } from '@/crypto'
import type { VaultKeyBundle } from '@/crypto'
import { ApiError } from '@/services/api'
import { authState } from '@/services/auth'
import { bundleFromDto, bundleToDto, vaultApi, type VaultApi } from './vaultApi'

export type KeyStatus = 'uninitialized' | 'checking' | 'setup-required' | 'locked' | 'unlocking' | 'unlocked' | 'error'
export type LockReason = 'manual' | 'inactivity'

/** Automatische Sperre nach fünf Minuten ohne Benutzeraktivität */
export const AUTO_LOCK_MS = 5 * 60 * 1000
const AUTO_LOCK_CHECK_MS = 10 * 1000
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const

/** Zugriff auf den Schlüssel für genau eine Operation; wird durch Sperren/Abmelden ungültig */
export interface KeySession {
  readonly key: CryptoKey
  readonly userId: number
  readonly epoch: number
}

/** Der Tresor ist gesperrt (oder wurde während einer laufenden Operation gesperrt). */
export class VaultLockedError extends Error {
  constructor() {
    super('Der Tresor ist gesperrt.')
    this.name = 'VaultLockedError'
  }
}

interface KeyManagerDeps {
  api?: Pick<VaultApi, 'getKeyBundle' | 'createKeyBundle'>
  auth?: { readonly user: { readonly id: number } | null }
}

/** Erzeugt einen Key-Manager. Die Anwendung nutzt genau eine Instanz (keyManager); Tests erzeugen eigene. */
export function createKeyManager({ api = vaultApi, auth = authState }: KeyManagerDeps = {}) {
  const state = reactive({
    status: 'uninitialized' as KeyStatus,
    /** Fehlermeldung für den Benutzer (enthält nie Passwörter oder Schlüsseldaten) */
    error: '',
    /** Zusätzlicher Hinweis, z. B. nach einer parallel erfolgten Einrichtung */
    notice: '',
    /** Warum zuletzt gesperrt wurde (für den Sperrbildschirm) */
    lockReason: null as LockReason | null,
    /** true, solange beim Entsperren/Einrichten noch kein Schlüsselpaket existierte */
    settingUp: false,
  })

  let epoch = 0
  let userId: number | null = null
  let bundle: VaultKeyBundle | null = null
  let vaultKey: CryptoKey | null = null
  const lockListeners = new Set<() => void>()

  // ------------------------------------------------------------------ Inaktivität
  let lastActivity = 0
  let autoLockTimer: ReturnType<typeof setInterval> | null = null

  function markActivity() {
    lastActivity = Date.now()
  }

  function onVisibilityChange() {
    checkInactivity()
  }

  /** Sperrt, wenn seit der letzten Aktivität AUTO_LOCK_MS vergangen sind. Liefert true, wenn gesperrt wurde. */
  function checkInactivity(now = Date.now()): boolean {
    if (state.status === 'unlocked' && now - lastActivity >= AUTO_LOCK_MS) {
      lock('inactivity')
      return true
    }
    return false
  }

  function startAutoLock() {
    stopAutoLock()
    markActivity()
    if (typeof window !== 'undefined') {
      for (const type of ACTIVITY_EVENTS) window.addEventListener(type, markActivity, { passive: true, capture: true })
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    // Intervall statt einmaligem Timeout: Im Hintergrund gedrosselte Timer holen die Prüfung nach,
    // entscheidend ist die verstrichene Zeit seit der letzten Aktivität.
    autoLockTimer = setInterval(() => checkInactivity(), AUTO_LOCK_CHECK_MS)
  }

  function stopAutoLock() {
    if (autoLockTimer !== null) clearInterval(autoLockTimer)
    autoLockTimer = null
    if (typeof window !== 'undefined') {
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, markActivity, { capture: true })
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  // ------------------------------------------------------------------ Kern
  /** Macht alle laufenden Vorgänge und Sessions ungültig und entfernt den Schlüssel. */
  function invalidate() {
    epoch += 1
    vaultKey = null
    stopAutoLock()
    for (const listener of lockListeners) listener()
  }

  function message(error: unknown, fallback: string): string {
    if (error instanceof CryptoUnavailableError || error instanceof KdfError) return error.message
    if (error instanceof ApiError && error.status !== 401) return error.message
    return fallback
  }

  /** Lädt das Schlüsselpaket des Benutzers (nach Anmeldung oder Benutzerwechsel). */
  async function initialize(forUser: number): Promise<void> {
    invalidate()
    userId = forUser
    bundle = null
    Object.assign(state, { status: 'checking', error: '', notice: '', lockReason: null, settingUp: false })
    const started = epoch
    try {
      const loaded = bundleFromDto(await api.getKeyBundle())
      if (started !== epoch) return
      bundle = loaded
      state.status = 'locked'
    } catch (error) {
      if (started !== epoch) return
      if (error instanceof ApiError && error.status === 404) {
        state.status = 'setup-required'
      } else if (error instanceof CryptoFormatError) {
        // Nie überschreiben: Ein ungültiges Paket bleibt auf dem Server, der Benutzer sieht einen Fehler
        state.status = 'error'
        state.error = 'Das gespeicherte Schlüsselpaket ist ungültig oder beschädigt. Der Tresor kann nicht geöffnet werden.'
      } else {
        state.status = 'error'
        state.error = message(error, 'Das Schlüsselpaket konnte nicht geladen werden.')
      }
    }
  }

  /** Neu laden nach einem Fehler */
  async function retry(): Promise<void> {
    if (userId !== null) await initialize(userId)
  }

  /**
   * Richtet das Masterpasswort ein: Salt + Argon2id-KEK + zufälliger Vault Key, verpackt; das Paket wird genau
   * einmal per POST gespeichert. Existiert inzwischen schon eines (paralleler Versuch, anderer Tab/Gerät), wird
   * es NICHT überschrieben: Der Zustand wechselt zu "gesperrt" mit dem vorhandenen Paket.
   */
  async function setup(masterPassword: string): Promise<void> {
    if (state.status !== 'setup-required' || userId === null) return
    const forUser = userId
    const started = epoch
    Object.assign(state, { status: 'unlocking', error: '', notice: '', settingUp: true })
    try {
      const created = await createVaultKey(masterPassword, forUser)
      if (started !== epoch) return
      await api.createKeyBundle(bundleToDto(created.bundle))
      if (started !== epoch) return
      bundle = created.bundle
      vaultKey = created.vaultKey
      Object.assign(state, { status: 'unlocked', lockReason: null, settingUp: false })
      startAutoLock()
    } catch (error) {
      if (started !== epoch) return
      state.settingUp = false
      if (error instanceof ApiError && error.code === 'key_bundle_exists') {
        try {
          const existing = bundleFromDto(await api.getKeyBundle())
          if (started !== epoch) return
          bundle = existing
          state.status = 'locked'
          state.notice =
            'Für dieses Konto wurde inzwischen bereits ein Masterpasswort eingerichtet (z. B. in einem anderen Tab). ' +
            'Es wurde nichts überschrieben. Bitte mit diesem Masterpasswort entsperren.'
        } catch (reloadError) {
          if (started !== epoch) return
          state.status = 'error'
          state.error = message(reloadError, 'Das vorhandene Schlüsselpaket konnte nicht geladen werden.')
        }
        return
      }
      state.status = 'setup-required'
      state.error = message(error, 'Das Masterpasswort konnte nicht eingerichtet werden.')
    }
  }

  /** Entsperrt mit dem Masterpasswort. Falsches Passwort -> gesperrt mit Fehlermeldung. */
  async function unlock(masterPassword: string): Promise<void> {
    if (state.status !== 'locked' || userId === null || bundle === null) return
    const started = epoch
    Object.assign(state, { status: 'unlocking', error: '', settingUp: false })
    try {
      const key = await unlockVaultKey(masterPassword, userId, bundle)
      if (started !== epoch) return
      vaultKey = key
      Object.assign(state, { status: 'unlocked', lockReason: null, notice: '' })
      startAutoLock()
    } catch (error) {
      if (started !== epoch) return
      state.status = 'locked'
      state.error =
        error instanceof DecryptionError
          ? 'Das Masterpasswort ist nicht korrekt.'
          : message(error, 'Der Tresor konnte nicht entsperrt werden.')
    }
  }

  /** Sperrt sofort. Laufende Entsperr- und Tresorvorgänge werden verworfen. */
  function lock(reason: LockReason = 'manual'): void {
    if (state.status !== 'unlocked' && state.status !== 'unlocking') return
    invalidate()
    Object.assign(state, {
      status: bundle ? 'locked' : 'setup-required',
      lockReason: bundle ? reason : null,
      error: '',
      settingUp: false,
    })
  }

  /** Abmelden, abgelaufene Session oder Benutzerwechsel: alles verwerfen, auch das Schlüsselpaket. */
  function reset(): void {
    invalidate()
    userId = null
    bundle = null
    Object.assign(state, { status: 'uninitialized', error: '', notice: '', lockReason: null, settingUp: false })
  }

  /** Schlüsselzugriff für eine Operation. Wirft VaultLockedError, wenn nicht entsperrt. */
  function session(): KeySession {
    if (state.status !== 'unlocked' || vaultKey === null || userId === null) throw new VaultLockedError()
    return { key: vaultKey, userId, epoch }
  }

  function isCurrent(s: KeySession): boolean {
    return s.epoch === epoch && state.status === 'unlocked'
  }

  function assertCurrent(s: KeySession): void {
    if (!isCurrent(s)) throw new VaultLockedError()
  }

  /** Wird bei jedem Sperren/Abmelden aufgerufen (z. B. um entschlüsselte Daten zu verwerfen). */
  function onLock(listener: () => void): () => void {
    lockListeners.add(listener)
    return () => lockListeners.delete(listener)
  }

  // Anmeldestatus verfolgen: Abmelden bzw. 401 (clearUser) -> alles verwerfen; anderer Benutzer -> neu laden.
  // Ein Benutzerwechsel geht immer über reset(), Schlüssel und Paket des vorherigen Benutzers bleiben nie erhalten.
  watch(
    () => auth.user?.id ?? null,
    (id) => {
      if (id === null) reset()
      else if (id !== userId) void initialize(id)
    },
    { immediate: true },
  )

  return {
    state: readonly(state),
    setup,
    unlock,
    lock,
    reset,
    retry,
    session,
    isCurrent,
    assertCurrent,
    onLock,
    checkInactivity,
  }
}

export type KeyManager = ReturnType<typeof createKeyManager>

/** Der Key-Manager der Anwendung (folgt dem Anmeldestatus aus services/auth) */
export const keyManager = createKeyManager()
