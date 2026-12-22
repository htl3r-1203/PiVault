// Regressionstests: Ohne entsperrten Vault Key gibt es auf keiner Tresor-Route Tresordaten oder -funktionen.
//
// Gerendert wird die echte Anwendung (Routentabelle, Anmelde-Guard, AppLayout mit VaultGate, echte Ansichten,
// echtes useVault) per Server-Rendering in Node. Simuliert werden nur der Zustand des Key-Managers und das
// Netzwerk: fetch ist ein Spion, der jede Anfrage protokolliert und ablehnt.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h, nextTick } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { RouterView, createMemoryHistory, createRouter, type Router } from 'vue-router'
import { authState, type User } from '@/services/auth'
import { keyManager, VaultLockedError, type KeyStatus } from '@/services/vault/keyManager'
import { useVault } from '@/composables/useVault'
import { authGuard, routes } from '../routes'

// Key-Manager-Attrappe: Zustand wird von den Tests gesetzt; Schlüsselzugriff nur bei "unlocked".
vi.mock('@/services/vault/keyManager', async () => {
  const { reactive } = await import('vue')
  class VaultLockedError extends Error {}
  const state = reactive({
    status: 'locked' as string,
    error: '',
    notice: '',
    lockReason: null as string | null,
    settingUp: false,
  })
  const listeners = new Set<() => void>()
  const assertUnlocked = () => {
    if (state.status !== 'unlocked') throw new VaultLockedError()
  }
  const keyManager = {
    state,
    setup: async () => {},
    unlock: async () => {},
    retry: async () => {},
    reset: () => {},
    checkInactivity: () => false,
    lock(reason: string = 'manual') {
      state.status = 'locked'
      state.lockReason = reason
      for (const listener of listeners) listener()
    },
    session() {
      assertUnlocked()
      return { key: {} as CryptoKey, userId: 1, epoch: 1 }
    },
    isCurrent: () => state.status === 'unlocked',
    assertCurrent: () => assertUnlocked(),
    onLock(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return { keyManager, VaultLockedError, AUTO_LOCK_MS: 5 * 60 * 1000 }
})

const USER_A: User = {
  id: 1,
  username: 'synth_a',
  first_name: 'Synth',
  last_name: 'A',
  email: 'synth_a@pivault-test.at',
  email_verified: false,
}
const USER_B: User = { ...USER_A, id: 2, username: 'synth_b', email: 'synth_b@pivault-test.at' }

const LOCKED_STATES: KeyStatus[] = ['uninitialized', 'checking', 'setup-required', 'locked', 'unlocking', 'error']
const PROTECTED = ['/dashboard', '/entries', '/favorites', '/vaults'] as const

// Woran die jeweilige Ansicht erkennbar ist (Überschrift der Seite, nicht der Sidebar-Link)
const VIEW: Record<string, RegExp> = {
  '/dashboard': /<h1[^>]*>\s*Übersicht/,
  '/entries': /id="home-title"/,
  '/favorites': /id="home-title"/,
  '/vaults': /<h1[^>]*>\s*Tresore/,
  '/settings': /<h1[^>]*>\s*Einstellungen/,
}
const GATE = 'class="gate"'

const fetchSpy = vi.fn(async () => {
  throw new TypeError('Netzwerk im Test deaktiviert')
})

function setKeyStatus(status: KeyStatus) {
  ;(keyManager.state as { status: KeyStatus }).status = status
}

/** Neue Anwendung wie nach einem Seitenaufruf (eigener Router, eigene History) */
async function openApp(path: string) {
  const router: Router = createRouter({ history: createMemoryHistory(), routes })
  router.beforeEach(authGuard)
  const app = createSSRApp({ render: () => h(RouterView) })
  app.use(router)
  await router.push(path)
  await router.isReady()
  return {
    router,
    html: () => renderToString(app),
    path: () => router.currentRoute.value.path,
    async go(to: string) {
      await router.push(to)
    },
    async back() {
      const done = new Promise<void>((resolve) => {
        const off = router.afterEach(() => {
          off()
          resolve()
        })
      })
      router.back()
      await done
    },
    async forward() {
      const done = new Promise<void>((resolve) => {
        const off = router.afterEach(() => {
          off()
          resolve()
        })
      })
      router.forward()
      await done
    },
  }
}

type App = Awaited<ReturnType<typeof openApp>>

/** Auf der aktuellen Route: Sperrbildschirm statt Tresoransicht */
async function expectGated(app: App) {
  const html = await app.html()
  const path = app.path()
  expect(html, `Sperrbildschirm fehlt auf ${path}`).toContain(GATE)
  for (const [route, marker] of Object.entries(VIEW)) {
    if (route !== '/settings') expect(html, `Tresoransicht ${route} sichtbar auf ${path}`).not.toMatch(marker)
  }
}

async function expectView(app: App, route: string) {
  const html = await app.html()
  expect(html).toMatch(VIEW[route]!)
  expect(html).not.toContain(GATE)
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy)
  // AppLayout fragt die Fensterbreite ab; in Node gibt es kein window
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  })
  fetchSpy.mockClear()
  Object.assign(authState, { loaded: true, user: { ...USER_A } })
  setKeyStatus('locked')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Tresorsperre bei Navigation', () => {
  it('Positivkontrolle: entsperrt zeigt jede Route ihre Ansicht', async () => {
    setKeyStatus('unlocked')
    const app = await openApp('/dashboard')
    for (const route of [...PROTECTED, '/settings']) {
      await app.go(route)
      await expectView(app, route)
    }
  })

  it.each(LOCKED_STATES)('Zustand "%s": jede Tresor-Route zeigt nur den Sperrbildschirm', async (status) => {
    setKeyStatus(status)
    const app = await openApp('/dashboard')
    for (const route of PROTECTED) {
      await app.go(route)
      await expectGated(app)
    }
  })

  it('Login → Dashboard → Tresore (Sidebar) ohne Masterpasswort', async () => {
    const app = await openApp('/dashboard')
    await expectGated(app)
    await app.go('/vaults')
    expect(app.path()).toBe('/vaults')
    await expectGated(app)
  })

  it('Dashboard → Alle Einträge und Dashboard → Favoriten', async () => {
    const app = await openApp('/dashboard')
    await app.go('/entries')
    await expectGated(app)
    await app.go('/dashboard')
    await app.go('/favorites')
    await expectGated(app)
  })

  it.each(PROTECTED)('direkter Aufruf von %s', async (route) => {
    const app = await openApp(route)
    expect(app.path()).toBe(route)
    await expectGated(app)
  })

  it('Einstellungen bleiben gesperrt erreichbar, der Weg zurück in den Tresor nicht', async () => {
    const app = await openApp('/settings')
    await expectView(app, '/settings')
    await app.go('/vaults')
    await expectGated(app)
    await app.go('/settings')
    await expectView(app, '/settings')
    await app.go('/entries')
    await expectGated(app)
  })

  it.each(['manual', 'inactivity'] as const)('nach Sperre (%s): alle Routen gesperrt, auch Zurück/Vorwärts', async (reason) => {
    setKeyStatus('unlocked')
    const app = await openApp('/dashboard')
    await app.go('/entries')
    await app.go('/vaults')
    await expectView(app, '/vaults')

    keyManager.lock(reason)
    await nextTick()
    await expectGated(app)
    for (const route of [...PROTECTED].reverse()) {
      await app.go(route)
      await expectGated(app)
    }
    await app.back()
    await expectGated(app)
    await app.back()
    await expectGated(app)
    await app.forward()
    await expectGated(app)
  })

  it('schnelle Routenwechsel ohne Abwarten enden gesperrt', async () => {
    const app = await openApp('/dashboard')
    const pending = ['/vaults', '/settings', '/entries', '/settings', '/favorites', '/vaults'].map((r) => app.router.push(r))
    await Promise.allSettled(pending)
    expect(app.path()).toBe('/vaults')
    await expectGated(app)
  })

  it('Neuladen: neue Anwendung startet ohne Schlüssel', async () => {
    setKeyStatus('unlocked')
    const before = await openApp('/vaults')
    await expectView(before, '/vaults')
    // Beim Neuladen ist der Schlüssel weg; der Key-Manager prüft zuerst das Schlüsselpaket
    for (const status of ['checking', 'locked'] as const) {
      setKeyStatus(status)
      const after = await openApp('/vaults')
      await expectGated(after)
    }
  })

  it('Abmelden und erneutes Anmelden: Tresor-Routen führen zur Anmeldung, danach zum Sperrbildschirm', async () => {
    setKeyStatus('unlocked')
    const app = await openApp('/vaults')
    await expectView(app, '/vaults')

    authState.user = null
    keyManager.lock('manual')
    setKeyStatus('uninitialized')
    for (const route of PROTECTED) {
      await app.go(route)
      expect(app.path()).toBe('/login')
    }

    authState.user = { ...USER_A }
    setKeyStatus('locked')
    await app.go('/vaults')
    await expectGated(app)
  })

  it('Benutzerwechsel: neuer Benutzer sieht nur den Sperrbildschirm', async () => {
    setKeyStatus('unlocked')
    const app = await openApp('/vaults')
    await expectView(app, '/vaults')

    authState.user = { ...USER_B }
    keyManager.lock('manual')
    setKeyStatus('checking')
    await nextTick()
    await expectGated(app)
    setKeyStatus('setup-required')
    for (const route of PROTECTED) {
      await app.go(route)
      await expectGated(app)
    }
  })
})

describe('Tresoroperationen im gesperrten Zustand', () => {
  it.each(LOCKED_STATES)('Zustand "%s": jede Operation scheitert, ohne den Server zu kontaktieren', async (status) => {
    setKeyStatus(status)
    const vault = useVault()
    const v = { id: '11111111-1111-4111-8111-111111111111', revision: 1, name: 'x', description: '', damaged: false }
    const e = {
      id: '22222222-2222-4222-8222-222222222222',
      vaultId: v.id,
      revision: 1,
      name: 'x',
      username: '',
      password: '',
      url: '',
      notes: '',
      favorite: false,
      createdAt: '',
      updatedAt: '',
    }
    const draft = { vaultId: v.id, name: 'SYNTH', username: '', password: '', url: '', notes: '' }
    const attempts: Array<[string, () => Promise<unknown>]> = [
      ['createVault', () => vault.createVault({ name: 'SYNTH', description: '' })],
      ['updateVault', () => vault.updateVault(v, { name: 'SYNTH', description: '' })],
      ['deleteVault', () => vault.deleteVault(v)],
      ['createEntry', () => vault.createEntry(draft)],
      ['updateEntry', () => vault.updateEntry(e as never, draft)],
      ['setFavorite', () => vault.setFavorite(e as never, true)],
      ['deleteEntry', () => vault.deleteEntry(e as never)],
    ]
    for (const [name, attempt] of attempts) {
      await expect(attempt(), name).rejects.toBeInstanceOf(VaultLockedError)
    }
    await vault.reload()
    expect(vault.state.vaults).toEqual([])
    expect(vault.state.entries).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
