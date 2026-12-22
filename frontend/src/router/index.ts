import { createRouter, createWebHistory } from 'vue-router'
import { authGuard, routes } from './routes'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition
    // Reine Query-Änderungen (z. B. Tresor-Filter in der Eintragsliste) behalten die Scrollposition
    if (to.path === from.path && to.hash === from.hash) return false
    return { top: 0 }
  },
})

router.beforeEach(authGuard)

export default router
