<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import AppIcon from '@/components/common/AppIcon.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import type { IconName } from '@/components/common/icons'
import { getHealth } from '@/services/api'
import { authState } from '@/services/auth'
import { setTheme, themeState, type ThemePreference } from '@/services/preferences'
import { keyManager } from '@/services/vault/keyManager'

const themes: { value: ThemePreference; label: string }[] = [
  { value: 'dark', label: 'Dunkel' },
  { value: 'light', label: 'Hell' },
  { value: 'system', label: 'System' },
]

const backendStatus = ref<'checking' | 'ok' | 'down'>('checking')

onMounted(async () => {
  try {
    backendStatus.value = (await getHealth()).status === 'ok' ? 'ok' : 'down'
  } catch {
    backendStatus.value = 'down'
  }
})

// Die Einstellungen sind auch bei gesperrtem Tresor erreichbar; sie enthalten keine Tresordaten.
const keyStatus = computed(() => keyManager.state.status)
const masterState = computed(() => {
  if (keyStatus.value === 'setup-required') return 'Nicht eingerichtet'
  if (['locked', 'unlocking', 'unlocked'].includes(keyStatus.value)) return 'Eingerichtet'
  return 'Unbekannt'
})

// Sicherheitsfunktionen: Stand dieser Version
const security = computed<{ icon: IconName; title: string; text: string; state: string }[]>(() => [
  {
    icon: 'lock',
    title: 'Masterpasswort',
    text: 'Verschlüsselt deinen Tresor im Browser (Argon2id, AES-256-GCM) und wird nie an den Server gesendet.',
    state: masterState.value,
  },
  {
    icon: 'clock',
    title: 'Automatische Sperre',
    text: 'Der Tresor wird nach 5 Minuten ohne Aktivität, beim Abmelden und beim Neuladen der Seite gesperrt.',
    state: 'Aktiv',
  },
  {
    icon: 'key',
    title: 'Masterpasswort ändern',
    text: 'Den Tresorschlüssel mit einem neuen Masterpasswort neu verpacken.',
    state: 'Noch nicht verfügbar',
  },
  {
    icon: 'user',
    title: 'Zwei-Faktor-Authentifizierung',
    text: 'Zusätzlicher Schutz bei der Anmeldung am Server.',
    state: 'Noch nicht verfügbar',
  },
])
</script>

<template>
  <div class="page">
    <PageHeader title="Einstellungen" />

    <section class="section" aria-labelledby="set-user">
      <h2 id="set-user">Benutzerinformationen</h2>
      <dl v-if="authState.user" class="info">
        <div><dt>Benutzername</dt><dd>{{ authState.user.username }}</dd></div>
        <div><dt>Name</dt><dd>{{ authState.user.first_name }} {{ authState.user.last_name }}</dd></div>
        <div>
          <dt>E-Mail-Adresse</dt>
          <dd>
            {{ authState.user.email }}
            <span class="status status--line" :class="authState.user.email_verified ? 'status--ok' : 'status--warn'">
              {{ authState.user.email_verified ? 'Bestätigt' : 'Nicht bestätigt' }}
            </span>
          </dd>
        </div>
        <div>
          <dt>Server</dt>
          <dd role="status">
            <template v-if="backendStatus === 'checking'">wird geprüft …</template>
            <span v-else class="status" :class="backendStatus === 'ok' ? 'status--ok' : 'status--error'">
              {{ backendStatus === 'ok' ? 'Erreichbar' : 'Nicht erreichbar' }}
            </span>
          </dd>
        </div>
      </dl>
    </section>

    <section class="section" aria-labelledby="set-design">
      <h2 id="set-design">Design</h2>
      <fieldset class="themes">
        <legend class="field__label">Farbschema</legend>
        <label v-for="t in themes" :key="t.value" class="theme-option" :class="{ 'theme-option--on': themeState.preference === t.value }">
          <input
            type="radio"
            name="theme"
            class="sr-only"
            :value="t.value"
            :checked="themeState.preference === t.value"
            @change="setTheme(t.value)"
          />
          {{ t.label }}
        </label>
      </fieldset>
      <p class="field__hint">Die Auswahl wird nur in diesem Browser gespeichert.</p>
    </section>

    <section class="section" aria-labelledby="set-security">
      <h2 id="set-security">Sicherheit</h2>
      <ul class="planned">
        <li v-for="item in security" :key="item.title" class="planned__item">
          <AppIcon :name="item.icon" :size="18" class="planned__icon" />
          <span class="planned__text">
            <span class="planned__title">{{ item.title }}</span>
            <span class="planned__desc">{{ item.text }}</span>
          </span>
          <span class="planned__state">{{ item.state }}</span>
        </li>
      </ul>
      <p class="field__hint">
        Ein vergessenes Masterpasswort kann nicht wiederhergestellt werden; die verschlüsselten Daten sind dann verloren.
      </p>
      <div>
        <button v-if="keyStatus === 'unlocked'" type="button" class="btn btn--sm" @click="keyManager.lock()">
          <AppIcon name="lock" :size="16" />Tresor jetzt sperren
        </button>
        <RouterLink v-else :to="{ name: 'dashboard' }" class="btn btn--sm">
          <AppIcon name="lock" :size="16" />{{
            keyStatus === 'setup-required' ? 'Masterpasswort einrichten' : 'Tresor entsperren'
          }}
        </RouterLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-5);
  border-top: 1px solid var(--border);
}

.section h2 {
  font-size: 0.95rem;
}

.info {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: var(--space-4);
  margin: 0;
}

.info dt {
  color: var(--text-muted);
  font-size: 0.8rem;
  font-weight: 600;
}

.info dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.status {
  font-size: 0.85rem;
  font-weight: 600;
}

.status--line {
  display: block;
}

.status--ok {
  color: var(--success);
}

.status--warn {
  color: var(--warning);
}

.status--error {
  color: var(--danger);
}

.themes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  border: 0;
}

.themes legend {
  width: 100%;
  margin-bottom: var(--space-2);
  padding: 0;
}

.theme-option {
  display: inline-flex;
  align-items: center;
  min-height: 2.5rem;
  padding: 0 var(--space-5);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  font-weight: 600;
  font-size: 0.925rem;
  cursor: pointer;
}

.theme-option:hover {
  background: var(--surface-hover);
}

.theme-option--on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

.theme-option:has(input:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.planned {
  border-top: 1px solid var(--border);
}

.planned__item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-2);
  border-bottom: 1px solid var(--border);
}

.planned__icon {
  color: var(--text-faint);
}

.planned__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 12rem;
}

.planned__title {
  font-weight: 600;
  font-size: 0.925rem;
}

.planned__desc {
  color: var(--text-muted);
  font-size: 0.85rem;
}

.planned__state {
  color: var(--text-faint);
  font-size: 0.8rem;
  white-space: nowrap;
}
</style>
