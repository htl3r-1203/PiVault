<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import AppIcon from '../common/AppIcon.vue'
import AppLogo from '../common/AppLogo.vue'
import type { IconName } from '../common/icons'
import { useVault } from '@/composables/useVault'
import { authState, logout } from '@/services/auth'
import { keyManager } from '@/services/vault/keyManager'

const emit = defineEmits<{ toggle: []; navigate: [] }>()

const router = useRouter()
const vault = useVault()
const signingOut = ref(false)

interface NavItem {
  name: string
  label: string
  icon: IconName
  count?: number
}

const items = computed<NavItem[]>(() => {
  const ready = vault.state.status === 'ready'
  return [
    { name: 'dashboard', label: 'Übersicht', icon: 'home' },
    { name: 'entries', label: 'Alle Einträge', icon: 'list', count: ready ? vault.state.entries.length : undefined },
    {
      name: 'favorites',
      label: 'Favoriten',
      icon: 'star',
      count: ready ? vault.state.entries.filter((e) => e.favorite).length : undefined,
    },
    { name: 'vaults', label: 'Tresore', icon: 'vault', count: ready ? vault.state.vaults.length : undefined },
    { name: 'settings', label: 'Einstellungen', icon: 'settings' },
  ]
})

const displayName = computed(() => {
  const u = authState.user
  return u ? `${u.first_name} ${u.last_name}`.trim() || u.username : ''
})

async function signOut() {
  // Schlüssel und entschlüsselte Daten sofort verwerfen, nicht erst nach der Serverantwort
  keyManager.reset()
  signingOut.value = true
  try {
    await logout()
  } finally {
    signingOut.value = false
    await router.push({ name: 'login' })
  }
}
</script>

<template>
  <div class="nav">
    <div class="nav__brand">
      <AppLogo :size="26" />
      <button
        type="button"
        class="btn btn--ghost btn--icon nav__toggle"
        aria-label="Seitenleiste schließen"
        title="Seitenleiste schließen"
        aria-controls="sidebar"
        aria-expanded="true"
        @click="emit('toggle')"
      >
        <AppIcon name="panelLeft" />
      </button>
    </div>

    <nav class="nav__main" aria-label="Hauptnavigation">
      <ul>
        <li v-for="item in items" :key="item.name">
          <RouterLink
            :to="{ name: item.name }"
            class="nav__link"
            active-class=""
            exact-active-class="nav__link--active"
            @click="emit('navigate')"
          >
            <AppIcon :name="item.icon" :size="18" />
            <span class="nav__label">{{ item.label }}</span>
            <span v-if="item.count !== undefined" class="nav__count">{{ item.count }}</span>
          </RouterLink>
        </li>
      </ul>
    </nav>

    <div class="nav__footer">
      <p v-if="authState.user && !keyManager.state.restoring" class="nav__user" :title="displayName">
        <span class="nav__user-name">{{ displayName }}</span>
        <span class="nav__user-sub">@{{ authState.user.username }}</span>
      </p>
      <button
        v-if="keyManager.state.status === 'unlocked'"
        type="button"
        class="nav__link nav__button"
        @click="keyManager.lock()"
      >
        <AppIcon name="lock" :size="18" />
        <span class="nav__label">Tresor sperren</span>
      </button>
      <button type="button" class="nav__link nav__button" :disabled="signingOut" @click="signOut">
        <AppIcon name="logout" :size="18" />
        <span class="nav__label">Abmelden</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.nav {
  display: flex;
  flex-direction: column;
  width: var(--sidebar-width);
  height: 100%;
  padding: var(--space-2);
}

.nav__brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 2.5rem;
  padding: 0 var(--space-1) 0 var(--space-2);
}

.nav__main {
  flex: 1;
  margin-top: var(--space-3);
  overflow-y: auto;
}

.nav__main ul {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav__link {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 2.25rem;
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font-size: 0.9rem;
  text-align: left;
  text-decoration: none;
}

.nav__link:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text);
}

.nav__link--active,
.nav__link--active:hover {
  background: var(--surface-2);
  color: var(--text);
  font-weight: 600;
}

.nav__label {
  flex: 1;
}

.nav__count {
  color: var(--text-faint);
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
}

.nav__footer {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-top: var(--space-2);
  border-top: 1px solid var(--border);
}

.nav__user {
  display: flex;
  flex-direction: column;
  padding: var(--space-1) var(--space-2);
  min-width: 0;
  font-size: 0.85rem;
}

.nav__user-name,
.nav__user-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav__user-sub {
  color: var(--text-faint);
  font-size: 0.8rem;
}
</style>
