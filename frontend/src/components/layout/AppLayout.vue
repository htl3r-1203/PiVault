<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import AppIcon from '../common/AppIcon.vue'
import AppLogo from '../common/AppLogo.vue'
import SidebarNav from './SidebarNav.vue'
import VaultGate from '../vault/VaultGate.vue'
import { getSidebarCollapsed, setSidebarCollapsed } from '@/services/preferences'
import { keyManager } from '@/services/vault/keyManager'

const route = useRoute()
// Gesperrt: Die Tresor-Ansichten werden gar nicht erst gerendert, auch nicht über direkte Routen.
// Ausnahme sind Seiten ohne Tresordaten (meta.availableLocked, derzeit nur die Einstellungen), außer nach einer
// Wiederherstellung aus dem Back/Forward-Cache, solange die Session noch nicht neu geprüft ist.
const unlocked = computed(() => keyManager.state.status === 'unlocked')
const showView = computed(
  () => unlocked.value || (route.meta.availableLocked === true && !keyManager.state.restoring),
)

// Desktop: gemerkter Zustand (nur UI-Präferenz). Mobil: Seitenleiste ist ein Overlay und startet geschlossen.
const collapsed = ref(getSidebarCollapsed())
const mobileOpen = ref(false)
const openButton = ref<HTMLButtonElement | null>(null)
const sidebar = ref<HTMLElement | null>(null)

const mobileQuery = window.matchMedia('(max-width: 859px)')
const isMobile = ref(mobileQuery.matches)
const open = computed(() => (isMobile.value ? mobileOpen.value : !collapsed.value))
const workspace = computed(() => unlocked.value && route.meta.scope !== undefined)

function onViewportChange(event: MediaQueryListEvent) {
  isMobile.value = event.matches
  mobileOpen.value = false
}

async function toggle() {
  if (isMobile.value) {
    mobileOpen.value = !mobileOpen.value
  } else {
    collapsed.value = !collapsed.value
    setSidebarCollapsed(collapsed.value)
  }
  await nextTick()
  // Fokus folgt dem Umschalter, damit die Tastaturbedienung nicht verloren geht
  if (open.value) sidebar.value?.querySelector<HTMLElement>('button, a')?.focus()
  else openButton.value?.focus()
}

function closeMobile() {
  mobileOpen.value = false
}

async function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isMobile.value && mobileOpen.value) {
    closeMobile()
    // Erst nach dem Neuzeichnen fokussieren: vorher ist der Inhaltsbereich noch "inert"
    await nextTick()
    openButton.value?.focus()
  }
}

watch(() => route.fullPath, closeMobile)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  mobileQuery.addEventListener('change', onViewportChange)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  mobileQuery.removeEventListener('change', onViewportChange)
})
</script>

<template>
  <div class="shell" :class="{ 'shell--closed': !open, 'shell--mobile': isMobile }">
    <a class="skip-link" href="#main">Zum Inhalt springen</a>
    <aside id="sidebar" ref="sidebar" class="shell__sidebar" :inert="!open" aria-label="Seitenleiste">
      <SidebarNav @toggle="toggle" @navigate="closeMobile" />
    </aside>
    <div v-if="isMobile && mobileOpen" class="shell__scrim" aria-hidden="true" @click="toggle" />
    <div class="shell__content" :inert="isMobile && mobileOpen">
      <div v-if="!open || isMobile" class="shell__top">
        <button
          ref="openButton"
          type="button"
          class="btn btn--ghost btn--icon"
          aria-label="Seitenleiste öffnen"
          title="Seitenleiste öffnen"
          aria-controls="sidebar"
          aria-expanded="false"
          @click="toggle"
        >
          <AppIcon name="panelLeft" />
        </button>
        <AppLogo v-if="isMobile" :size="24" />
      </div>
      <main id="main" class="shell__main" :class="{ 'shell__main--workspace': workspace }" tabindex="-1">
        <RouterView v-if="showView" />
        <VaultGate v-else />
      </main>
    </div>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
}

.skip-link {
  position: absolute;
  left: var(--space-3);
  top: -4rem;
  z-index: 100;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: var(--accent-contrast);
  font-weight: 600;
  text-decoration: none;
}

.skip-link:focus {
  top: var(--space-3);
}

/* Desktop: Die Seitenleiste verschwindet vollständig (Breite 0), der Arbeitsbereich nutzt den Platz. */
.shell__sidebar {
  flex: none;
  width: var(--sidebar-width);
  overflow: hidden;
  border-right: 1px solid var(--border);
  background: var(--bg-elevated);
  transition:
    width 160ms ease,
    visibility 0s;
}

.shell--closed .shell__sidebar {
  width: 0;
  border-right-width: 0;
  visibility: hidden;
  transition:
    width 160ms ease,
    visibility 0s linear 160ms;
}

.shell__content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.shell__top {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
}

.shell--mobile .shell__top {
  border-bottom: 1px solid var(--border);
  background: var(--bg-elevated);
}

.shell__main {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--space-5);
}

.shell__main--workspace {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
}

.shell__main:focus {
  outline: none;
}

/* Smartphone und kleines Tablet: Seitenleiste als Overlay über dem Inhalt */
.shell--mobile .shell__sidebar {
  position: fixed;
  inset: 0 auto 0 0;
  z-index: 40;
  width: min(var(--sidebar-width), 86vw);
  box-shadow: var(--shadow-lg);
  transform: translateX(-100%);
  visibility: hidden;
  transition:
    transform 160ms ease,
    visibility 0s linear 160ms;
}

.shell--mobile:not(.shell--closed) .shell__sidebar {
  transform: none;
  visibility: visible;
  transition-delay: 0s;
}

.shell--mobile .shell__scrim {
  position: fixed;
  inset: 0;
  z-index: 30;
  background: var(--scrim);
}

.shell--mobile .shell__main {
  padding: var(--space-4);
}

.shell--mobile .shell__main--workspace {
  padding: 0;
}
</style>
