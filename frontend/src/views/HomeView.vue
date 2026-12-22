<script setup lang="ts">
// Passwortverwaltung (/entries, /favorites): Liste mit Suche und Filtern, Detail, Formular und Löschdialog.
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import AlertBanner from '@/components/common/AlertBanner.vue'
import AppIcon from '@/components/common/AppIcon.vue'
import ConfirmDialog from '@/components/common/ConfirmDialog.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import EntryDetail from '@/components/vault/EntryDetail.vue'
import EntryFormDialog from '@/components/vault/EntryFormDialog.vue'
import EntryList from '@/components/vault/EntryList.vue'
import EntryListSkeleton from '@/components/vault/EntryListSkeleton.vue'
import EntryToolbar, { type SortMode } from '@/components/vault/EntryToolbar.vue'
import { useVault } from '@/composables/useVault'
import type { EntryDraft } from '@/types/vault'

const route = useRoute()
const router = useRouter()
const vault = useVault()
const { state } = vault

const favoritesOnly = computed(() => route.meta.scope === 'favorites')

// Filter
const search = ref('')
const sort = ref<SortMode>('name')
const onlyFavorites = ref(false)
const vaultId = computed({
  get: () => (typeof route.query.vault === 'string' ? route.query.vault : ''),
  set: (value: string) => {
    void router.replace({ query: value ? { ...route.query, vault: value } : {} })
  },
})

const visibleEntries = computed(() => {
  const needle = search.value.trim().toLowerCase()
  return state.entries
    .filter((e) => {
      if ((favoritesOnly.value || onlyFavorites.value) && !e.favorite) return false
      if (vaultId.value && e.vaultId !== vaultId.value) return false
      if (!needle) return true
      return [e.name, e.username, e.url, vault.vaultName(e.vaultId)].some((v) => v.toLowerCase().includes(needle))
    })
    .sort((a, b) =>
      sort.value === 'name'
        ? a.name.localeCompare(b.name, 'de', { sensitivity: 'base' })
        : b.updatedAt.localeCompare(a.updatedAt),
    )
})

const filtersActive = computed(() => !!search.value.trim() || !!vaultId.value || onlyFavorites.value)

// Auswahl, Formular, Löschen
const selectedId = ref<string | null>(null)
const selected = computed(() => state.entries.find((e) => e.id === selectedId.value) ?? null)
const formOpen = ref(false)
const formEntryId = ref<string | null>(null)
const formEntry = computed(() => state.entries.find((e) => e.id === formEntryId.value) ?? null)
const saving = ref(false)
const formError = ref('')
const deleteOpen = ref(false)
const deleting = ref(false)
const deleteError = ref('')
const actionError = ref('')

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

function openNew() {
  formEntryId.value = null
  formError.value = ''
  formOpen.value = true
}

function openEdit() {
  if (!selected.value) return
  formEntryId.value = selected.value.id
  formError.value = ''
  formOpen.value = true
}

async function saveEntry(draft: EntryDraft) {
  saving.value = true
  formError.value = ''
  try {
    if (formEntry.value) {
      await vault.updateEntry(formEntry.value, draft)
    } else if (formEntryId.value) {
      // Der Eintrag wurde inzwischen gelöscht (z. B. in einem anderen Tab): nicht still neu anlegen
      throw new Error('Der Eintrag existiert nicht mehr. Deine Eingaben wurden nicht gespeichert.')
    } else {
      const created = await vault.createEntry(draft)
      selectedId.value = created.id
    }
    formOpen.value = false
  } catch (e) {
    formError.value = message(e, 'Der Eintrag konnte nicht gespeichert werden.')
  } finally {
    saving.value = false
  }
}

async function toggleFavorite(id: string) {
  const entry = state.entries.find((e) => e.id === id)
  if (!entry) return
  actionError.value = ''
  try {
    await vault.setFavorite(entry, !entry.favorite)
  } catch (e) {
    actionError.value = message(e, 'Der Favoritenstatus konnte nicht geändert werden.')
  }
}

function askDelete() {
  deleteError.value = ''
  deleteOpen.value = true
}

async function confirmDelete() {
  if (!selected.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await vault.deleteEntry(selected.value)
    deleteOpen.value = false
    selectedId.value = null
  } catch (e) {
    deleteError.value = message(e, 'Der Eintrag konnte nicht gelöscht werden.')
  } finally {
    deleting.value = false
  }
}

// Sprungziele aus der Übersicht: ?entry=<id> wählt einen Eintrag aus, ?new=1 öffnet das Formular.
// Die Parameter werden danach entfernt, damit Neuladen oder Zurück das Formular nicht erneut öffnet.
watch(
  () => [route.query.entry, route.query.new, state.status] as const,
  ([entry, isNew, status]) => {
    if (status !== 'ready' || (entry === undefined && isNew === undefined)) return
    if (typeof entry === 'string' && state.entries.some((e) => e.id === entry)) selectedId.value = entry
    if (isNew !== undefined && state.vaults.length) openNew()
    const query = { ...route.query }
    delete query.entry
    delete query.new
    void router.replace({ query })
  },
  { immediate: true },
)

function resetFilters() {
  search.value = ''
  onlyFavorites.value = false
  vaultId.value = ''
}

const title = computed(() => (favoritesOnly.value ? 'Favoriten' : 'Alle Einträge'))

const subtitle = computed(() => {
  if (state.status !== 'ready') return ''
  const n = visibleEntries.value.length
  return `${n} ${n === 1 ? 'Eintrag' : 'Einträge'}`
})
</script>

<template>
  <div class="home">
    <AlertBanner v-if="state.damaged.length" variant="warning" title="Nicht lesbare Einträge">
      {{ state.damaged.length }} {{ state.damaged.length === 1 ? 'Eintrag konnte' : 'Einträge konnten' }} nicht
      entschlüsselt werden. Die Daten sind beschädigt oder wurden verändert und werden deshalb nicht angezeigt.
    </AlertBanner>
    <AlertBanner v-if="actionError" variant="error">{{ actionError }}</AlertBanner>

    <div class="home__panes" :class="{ 'home__panes--detail': !!selected }">
      <section class="home__list" aria-labelledby="home-title">
        <header class="home__head">
          <div>
            <h1 id="home-title">{{ title }}</h1>
            <p class="home__count">{{ subtitle }}</p>
          </div>
          <button
            type="button"
            class="btn btn--primary btn--sm"
            :disabled="state.status !== 'ready' || !state.vaults.length"
            :title="state.status === 'ready' && !state.vaults.length ? 'Lege zuerst einen Tresor an.' : undefined"
            @click="openNew"
          >
            <AppIcon name="plus" :size="16" />Neuer Eintrag
          </button>
        </header>

        <template v-if="state.status === 'error'">
          <div class="home__pad">
            <AlertBanner variant="error" title="Laden fehlgeschlagen">
              {{ state.error }}
              <template #action>
                <button type="button" class="btn btn--sm" @click="vault.reload()">Erneut versuchen</button>
              </template>
            </AlertBanner>
          </div>
        </template>

        <template v-else-if="state.status !== 'ready'">
          <p class="sr-only" role="status">Einträge werden geladen …</p>
          <EntryListSkeleton aria-busy="true" />
        </template>

        <template v-else>
          <EntryToolbar
            v-model:search="search"
            v-model:vault-id="vaultId"
            v-model:sort="sort"
            v-model:only-favorites="onlyFavorites"
            :vaults="state.vaults"
            :show-favorites-toggle="!favoritesOnly"
          />

          <div class="home__scroll">
            <EntryList
              v-if="visibleEntries.length"
              :entries="visibleEntries"
              :vault-name="vault.vaultName"
              :selected-id="selectedId"
              @open="selectedId = $event"
              @toggle-favorite="toggleFavorite"
            />

            <EmptyState v-else-if="filtersActive" icon="search" title="Keine Treffer">
              Zu den aktuellen Suchbegriffen und Filtern gibt es keine Einträge.
              <template #action>
                <button type="button" class="btn" @click="resetFilters">Filter zurücksetzen</button>
              </template>
            </EmptyState>

            <EmptyState v-else-if="favoritesOnly" icon="star" title="Noch keine Favoriten">
              Markiere Einträge mit dem Stern, damit sie hier erscheinen.
            </EmptyState>

            <EmptyState v-else-if="!state.vaults.length" icon="vault" title="Noch kein Tresor">
              Einträge liegen immer in einem Tresor. Lege zuerst einen Tresor an.
              <template #action>
                <RouterLink :to="{ name: 'vaults', query: { new: '1' } }" class="btn btn--primary">
                  <AppIcon name="plus" :size="18" />Tresor anlegen
                </RouterLink>
              </template>
            </EmptyState>

            <EmptyState v-else icon="vault" title="Noch keine Einträge">
              Lege deinen ersten Eintrag an. Er wird vor dem Speichern in diesem Browser verschlüsselt.
              <template #action>
                <button type="button" class="btn btn--primary" @click="openNew">
                  <AppIcon name="plus" :size="18" />Eintrag hinzufügen
                </button>
              </template>
            </EmptyState>
          </div>
        </template>
      </section>

      <section class="home__detail" aria-label="Eintragsdetails">
        <template v-if="selected">
          <header class="home__detail-head">
            <button type="button" class="btn btn--ghost btn--sm home__back" @click="selectedId = null">
              <AppIcon name="chevronLeft" :size="16" />Zur Liste
            </button>
            <h2>{{ selected.name }}</h2>
          </header>
          <EntryDetail
            :key="selected.id"
            :entry="selected"
            :vault-name="vault.vaultName(selected.vaultId)"
            @edit="openEdit"
            @delete="askDelete"
            @toggle-favorite="toggleFavorite(selected.id)"
          />
        </template>
        <p v-else class="home__placeholder">Wähle links einen Eintrag aus, um die Details zu sehen.</p>
      </section>
    </div>

    <EntryFormDialog
      :open="formOpen"
      :entry="formEntry"
      :vaults="state.vaults"
      :default-vault-id="vaultId || state.vaults[0]?.id || ''"
      :saving="saving"
      :error="formError"
      @save="saveEntry"
      @close="formOpen = false"
    />

    <ConfirmDialog
      :open="deleteOpen"
      title="Eintrag löschen?"
      confirm-label="Endgültig löschen"
      danger
      :busy="deleting"
      :error="deleteError"
      @confirm="confirmDelete"
      @cancel="deleteOpen = false"
    >
      „{{ selected?.name }}“ wird endgültig gelöscht. Das kann nicht rückgängig gemacht werden.
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.home {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.home > :is(.alert) {
  margin: var(--space-2) var(--space-4) 0;
}

.home__panes {
  display: flex;
  flex: 1;
  min-height: 0;
}

.home__list {
  display: flex;
  flex: none;
  flex-direction: column;
  width: clamp(18rem, 30vw, 26rem);
  min-height: 0;
  border-right: 1px solid var(--border);
}

.home__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
}

.home__head h1 {
  font-size: 1.05rem;
}

.home__count {
  color: var(--text-faint);
  font-size: 0.8rem;
}

.home__pad {
  padding: var(--space-3) var(--space-4);
}

.home__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border-top: 1px solid var(--border);
}

.home__detail {
  flex: 1;
  min-width: 0;
  padding: var(--space-5);
  overflow-y: auto;
}

.home__detail-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.home__detail-head h2 {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 1.25rem;
}

.home__back {
  display: none;
}

.home__placeholder {
  color: var(--text-faint);
}

/* Mobil: Liste und Detail sind getrennte Ansichten */
@media (max-width: 859px) {
  .home__list {
    width: 100%;
    border-right: 0;
  }

  .home__detail {
    display: none;
    padding: var(--space-4);
  }

  .home__panes--detail .home__list {
    display: none;
  }

  .home__panes--detail .home__detail {
    display: block;
  }

  .home__back {
    display: inline-flex;
  }

  .home__placeholder {
    display: none;
  }
}
</style>
