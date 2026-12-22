// Regressionstests: Nach dem Verlassen der Seite (pagehide, ggf. Back/Forward-Cache) zeigt der geschützte Bereich
// bis zur erneuten Session-Prüfung keine Inhalte: weder Tresoransichten noch Einstellungen oder den Benutzernamen.
// Außerdem: revalidateUser (Session-Prüfung bei der Wiederherstellung) leitet nur bei 401 ab und gibt nichts frei.
//
// Gerendert werden echte Routentabelle, AppLayout, SidebarNav und Ansichten per Server-Rendering in Node.
// Der Zustand des Key-Managers wird von den Tests gesetzt.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { RouterView, createMemoryHistory, createRouter } from 'vue-router'
import { setUnauthorizedHandler } from '@/services/api'
import { authState, revalidateUser, type User } from '@/services/auth'
import { keyManager } from '@/services/vault/keyManager'
import { authGuard, routes } from '../routes'

vi.mock('@/services/vault/keyManager', async () => {
  const { reactive } = await import('vue')
  class VaultLockedError extends Error {}
  const state = reactive({
    status: 'locked' as string,
    error: '',
    notice: '',
    lockReason: null as string | null,
    settingUp: false,
    restoring: false,
  })
  const locked = () => {
    throw new VaultLockedError()
  }
  const keyManager = {
    state,
    setup: async () => {},
    unlock: async () => {},
    retry: async () => {},
    reset: () => {},
    lock: () => {},
    checkInactivity: () => false,
    session: locked,
    isCurrent: () => false,
    assertCurrent: locked,
    onLock: () => () => {},
  }
  return { keyManager, VaultLockedError, AUTO_LOCK_MS: 5 * 60 * 1000 }
})

const USER: User = {
  id: 1,
  username: 'synth_restore',
  first_name: 'Synth',
  last_name: 'Restore',
  email: 'synth_restore@pivault-test.at',
  email_verified: false,
}
const GATE = 'class="gate"'
const SETTINGS = /<h1[^>]*>\s*Einstellungen/

const fetchSpy = vi.fn<(input: string) => Promise<Response>>()

function setKeyState(patch: Partial<{ status: string; restoring: boolean; error: string }>) {
  Object.assign(keyManager.state as object, patch)
}

async function render(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes })
  router.beforeEach(authGuard)
  const app = createSSRApp({ render: () => h(RouterView) })
  app.use(router)
  await router.push(path)
  await router.isReady()
  return renderToString(app)
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy)
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  })
  fetchSpy.mockReset()
  fetchSpy.mockRejectedValue(new TypeError('Netzwerk im Test deaktiviert'))
  Object.assign(authState, { loaded: true, user: { ...USER } })
  setKeyState({ status: 'locked', restoring: false, error: '' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(() => {})
})

describe('Geschützter Bereich während der Prüfung nach einer Wiederherstellung', () => {
  it('Positivkontrolle: gesperrt sind Einstellungen und Benutzername sichtbar', async () => {
    const html = await render('/settings')
    expect(html).toMatch(SETTINGS)
    expect(html).toContain('@synth_restore')
  })

  it.each([
    ['checking', ''],
    ['error', 'Der Server ist nicht erreichbar. Der Tresor bleibt gesperrt.'],
  ])('Zustand "%s" mit restoring: keine Einstellungen, kein Benutzername, kein Tresor', async (status, error) => {
    setKeyState({ status, restoring: true, error })
    for (const path of ['/settings', '/dashboard', '/entries', '/favorites', '/vaults']) {
      const html = await render(path)
      expect(html, path).toContain(GATE)
      expect(html, path).not.toMatch(SETTINGS)
      expect(html, path).not.toContain('synth_restore')
      expect(html, path).not.toContain('Restore')
    }
  })

  it('nach erfolgreicher Prüfung (restoring = false, gesperrt) sind die Einstellungen wieder erreichbar', async () => {
    setKeyState({ status: 'checking', restoring: true })
    expect(await render('/settings')).not.toMatch(SETTINGS)
    setKeyState({ status: 'locked', restoring: false })
    expect(await render('/settings')).toMatch(SETTINGS)
  })
})

describe('revalidateUser', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('gültige Session: übernimmt den (ggf. neuen) Benutzer', async () => {
    fetchSpy.mockResolvedValue(json(200, { user: { ...USER, id: 2, username: 'synth_other' }, csrf_token: 'x' }))
    await revalidateUser()
    expect(authState.user?.id).toBe(2)
    expect(fetchSpy.mock.calls[0]![0]).toContain('/api/auth/me')
  })

  it('401: Benutzer verworfen und Weiterleitung zur Anmeldung angestoßen', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    fetchSpy.mockResolvedValue(json(401, { detail: 'Nicht angemeldet.' }))
    await revalidateUser()
    expect(authState.user).toBeNull()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('Netzwerkfehler und Serverfehler: Fehler wird weitergereicht, nichts freigegeben oder verworfen', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    fetchSpy.mockRejectedValueOnce(new TypeError('offline'))
    await expect(revalidateUser()).rejects.toMatchObject({ status: 0 })
    fetchSpy.mockResolvedValueOnce(json(500, { detail: 'Fehler' }))
    await expect(revalidateUser()).rejects.toMatchObject({ status: 500 })
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(authState.user?.id).toBe(1)
  })
})
