<script setup lang="ts">
// Persönliche Übersicht: Zähler, zuletzt bearbeitete Einträge und Tresore (entschlüsselte Daten des Benutzers).
// Bearbeitet wird in der Eintragsverwaltung (/entries); diese Seite verlinkt nur dorthin.
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import AlertBanner from '@/components/common/AlertBanner.vue'
import AppIcon from '@/components/common/AppIcon.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import VaultList from '@/components/vault/VaultList.vue'
import { useVault } from '@/composables/useVault'
import { formatDateTime } from '@/utils/format'

const RECENT_LIMIT = 5

const vault = useVault()
const { state } = vault

const stats = computed(() => [
  { label: 'Einträge', value: state.entries.length, to: { name: 'entries' } },
  { label: 'Tresore', value: state.vaults.length, to: { name: 'vaults' } },
  { label: 'Favoriten', value: state.entries.filter((e) => e.favorite).length, to: { name: 'favorites' } },
])

const recent = computed(() =>
  [...state.entries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_LIMIT),
)
</script>

<template>
  <div class="page">
    <PageHeader title="Übersicht">
      <template #actions>
        <RouterLink
          v-if="state.status !== 'ready' || state.vaults.length"
          :to="{ name: 'entries', query: { new: '1' } }"
          class="btn btn--primary btn--sm"
        >
          <AppIcon name="plus" :size="16" />Neuer Eintrag
        </RouterLink>
        <RouterLink v-else :to="{ name: 'vaults', query: { new: '1' } }" class="btn btn--primary btn--sm">
          <AppIcon name="plus" :size="16" />Tresor anlegen
        </RouterLink>
      </template>
    </PageHeader>

    <AlertBanner v-if="state.status === 'error'" variant="error" title="Laden fehlgeschlagen">
      {{ state.error }}
      <template #action>
        <button type="button" class="btn btn--sm" @click="vault.reload()">Erneut versuchen</button>
      </template>
    </AlertBanner>

    <p v-else-if="state.status !== 'ready'" class="muted" role="status">Übersicht wird geladen …</p>

    <template v-else>
      <ul class="stats" aria-label="Zusammenfassung">
        <li v-for="s in stats" :key="s.label">
          <RouterLink :to="s.to" class="stats__item">
            <span class="stats__value">{{ s.value }}</span>
            <span class="stats__label">{{ s.label }}</span>
          </RouterLink>
        </li>
      </ul>

      <AlertBanner v-if="state.damaged.length" variant="warning" title="Nicht lesbare Einträge">
        {{ state.damaged.length }} {{ state.damaged.length === 1 ? 'Eintrag konnte' : 'Einträge konnten' }} nicht
        entschlüsselt werden (beschädigt oder verändert).
      </AlertBanner>

      <div class="dash">
        <section class="section" aria-labelledby="dash-recent">
          <div class="section__head">
            <h2 id="dash-recent">Zuletzt bearbeitet</h2>
            <RouterLink v-if="recent.length" :to="{ name: 'entries' }" class="section__link">Alle Einträge</RouterLink>
          </div>

          <ul v-if="recent.length" class="recent">
            <li v-for="entry in recent" :key="entry.id">
              <RouterLink :to="{ name: 'entries', query: { entry: entry.id } }" class="recent__row">
                <span class="recent__text">
                  <span class="recent__name">{{ entry.name }}</span>
                  <span class="recent__meta">
                    {{ entry.username || 'Kein Benutzername' }} · {{ vault.vaultName(entry.vaultId) }}
                  </span>
                </span>
                <time class="recent__time" :datetime="entry.updatedAt">{{ formatDateTime(entry.updatedAt) }}</time>
              </RouterLink>
            </li>
          </ul>

          <EmptyState v-else-if="state.vaults.length" icon="list" title="Noch keine Einträge">
            Lege deinen ersten Eintrag an. Er wird vor dem Speichern in diesem Browser verschlüsselt.
            <template #action>
              <RouterLink :to="{ name: 'entries', query: { new: '1' } }" class="btn btn--primary">
                <AppIcon name="plus" :size="18" />Eintrag hinzufügen
              </RouterLink>
            </template>
          </EmptyState>
          <EmptyState v-else icon="list" title="Noch keine Einträge">
            Einträge liegen immer in einem Tresor. Lege zuerst einen Tresor an.
          </EmptyState>
        </section>

        <section class="section" aria-labelledby="dash-vaults">
          <div class="section__head">
            <h2 id="dash-vaults">Tresore</h2>
            <RouterLink v-if="state.vaults.length" :to="{ name: 'vaults' }" class="section__link">Alle Tresore</RouterLink>
          </div>
          <VaultList v-if="state.vaults.length" :vaults="state.vaults" :entries="state.entries" :damaged="state.damaged" />
          <EmptyState v-else icon="vault" title="Noch keine Tresore">
            Tresore ordnen deine Einträge, z. B. „Privat“ und „Arbeit“.
            <template #action>
              <RouterLink :to="{ name: 'vaults', query: { new: '1' } }" class="btn btn--primary">
                <AppIcon name="plus" :size="18" />Tresor anlegen
              </RouterLink>
            </template>
          </EmptyState>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  /* Breite des Inhaltsbereichs (nicht des Fensters): reagiert auch auf die eingeklappte Seitenleiste */
  container-type: inline-size;
}

/* Zuletzt bearbeitet links (ca. 65 %), Tresore rechts (ca. 35 %); schmal untereinander */
.dash {
  display: grid;
  grid-template-columns: minmax(0, 65fr) minmax(0, 35fr);
  gap: var(--space-6);
  align-items: start;
}

@container (max-width: 52rem) {
  .dash {
    grid-template-columns: minmax(0, 1fr);
  }
}

.muted {
  color: var(--text-muted);
}

/* Kompakte Zählerzeile statt Statistik-Karten */
.stats {
  display: flex;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.stats li {
  flex: 1 1 0;
  min-width: 0;
}

.stats li + li {
  border-left: 1px solid var(--border);
}

.stats__item {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  color: var(--text);
  text-decoration: none;
}

.stats__item:hover {
  background: var(--surface-2);
  color: var(--text);
}

.stats__value {
  font-weight: 600;
  font-size: 1.15rem;
  font-variant-numeric: tabular-nums;
}

.stats__label {
  color: var(--text-muted);
  font-size: 0.875rem;
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.section__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
}

.section__head h2 {
  font-size: 0.95rem;
}

.section__link {
  font-size: 0.85rem;
}

.recent {
  border-top: 1px solid var(--border);
}

.recent__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2);
  border-bottom: 1px solid var(--border);
  color: var(--text);
  text-decoration: none;
}

.recent__row:hover {
  background: var(--surface-2);
  color: var(--text);
}

.recent__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.recent__name,
.recent__meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent__name {
  font-weight: 600;
  font-size: 0.925rem;
}

.recent__meta {
  color: var(--text-muted);
  font-size: 0.8rem;
}

.recent__time {
  flex: none;
  color: var(--text-faint);
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 559px) {
  .stats__item {
    flex-direction: column;
    gap: 0;
    padding: var(--space-2) var(--space-3);
  }

  .recent__time {
    display: none;
  }
}
</style>
