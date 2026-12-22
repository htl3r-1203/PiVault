import { createRouter, createWebHistory } from 'vue-router'
import LandingView from '../views/LandingView.vue'
import { authState, loadUser } from '@/services/auth'

declare module 'vue-router' {
  interface RouteMeta {
    requiresAuth?: boolean
    guestOnly?: boolean
    /** Welche Einträge die Eintragsverwaltung zeigt */
    scope?: 'all' | 'favorites'
    /** Auch bei gesperrtem Tresor erreichbar (enthält keine Tresordaten) */
    availableLocked?: boolean
  }
}

// Die Startseite wird sofort geladen. Alles andere (Anmeldung, Dashboard, Einstellungen) wird erst bei Bedarf nachgeladen, damit das Start-Bundle klein bleibt.
const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', name: 'landing', component: LandingView },
    { path: '/login', name: 'login', component: () => import('../views/LoginView.vue'), meta: { guestOnly: true } },
    { path: '/register', name: 'register', component: () => import('../views/RegisterView.vue'), meta: { guestOnly: true } },
    {
      // Geschützter Bereich mit Sidebar; alle Kindrouten benötigen eine Session.
      // Der Pfad "/app" ist nur ein interner Platzhalter für das Layout (die Kinder haben absolute Pfade wie
      // "/dashboard"). Ein pfadloses Layout würde sonst ebenfalls auf "/" passen und die Landingpage überdecken.
      path: '/app',
      component: () => import('../components/layout/AppLayout.vue'),
      meta: { requiresAuth: true },
      children: [
        { path: '', redirect: { name: 'dashboard' } },
        // Persönliche Übersicht (Zähler, zuletzt bearbeitet, Tresore)
        { path: '/dashboard', name: 'dashboard', component: () => import('../views/DashboardView.vue') },
        // Passwortverwaltung im Drei-Spalten-Layout (Liste + Detail); "scope" wählt die angezeigten Einträge
        {
          path: '/entries',
          name: 'entries',
          component: () => import('../views/HomeView.vue'),
          meta: { scope: 'all' },
        },
        {
          path: '/favorites',
          name: 'favorites',
          component: () => import('../views/HomeView.vue'),
          meta: { scope: 'favorites' },
        },
        { path: '/vaults', name: 'vaults', component: () => import('../views/VaultsView.vue') },
        {
          path: '/settings',
          name: 'settings',
          component: () => import('../views/SettingsView.vue'),
          meta: { availableLocked: true },
        },
      ],
    },
    // Der Passwortgenerator ist Teil des Eintragsformulars; alte Lesezeichen auf /generator führen zu den Einträgen
    { path: '/generator', redirect: { name: 'entries' } },
    // Unbekannte Pfade führen zur öffentlichen Startseite (kein Redirect-Loop: "/" ist immer erreichbar)
    { path: '/:pathMatch(.*)*', redirect: { name: 'landing' } },
  ],
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition
    // Reine Query-Änderungen (z. B. Tresor-Filter in der Eintragsliste) behalten die Scrollposition
    if (to.path === from.path && to.hash === from.hash) return false
    return { top: 0 }
  },
})

// Geschützte Ansichten nur mit gültiger Session; der Status kommt von /api/auth/me.
// Die Landingpage ist öffentlich, zeigt angemeldeten Benutzern aber einen Link zum Dashboard.
router.beforeEach(async (to) => {
  if (!authState.loaded) {
    await loadUser()
  }
  if (to.meta.requiresAuth && !authState.user) {
    return { name: 'login', query: to.fullPath === '/dashboard' ? {} : { redirect: to.fullPath } }
  }
  if (to.meta.guestOnly && authState.user) {
    return { name: 'dashboard' }
  }
})

export default router
