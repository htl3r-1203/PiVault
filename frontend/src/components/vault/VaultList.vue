<script setup lang="ts">
// Flache Liste der Tresore mit Anzahl der Einträge; ein Klick öffnet die gefilterte Eintragsliste.
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import AppIcon from '../common/AppIcon.vue'
import type { DamagedEntry, Vault, VaultEntry } from '@/types/vault'

const props = defineProps<{
  vaults: Vault[]
  entries: VaultEntry[]
  /** Nicht entschlüsselbare Einträge; zählen bei der Anzahl je Tresor mit */
  damaged?: DamagedEntry[]
  /** Bearbeiten/Löschen je Zeile anzeigen (Tresoransicht) */
  manage?: boolean
}>()
const emit = defineEmits<{ edit: [vault: Vault]; delete: [vault: Vault] }>()

const rows = computed(() =>
  props.vaults.map((v) => ({
    ...v,
    count:
      props.entries.filter((e) => e.vaultId === v.id).length +
      (props.damaged ?? []).filter((e) => e.vaultId === v.id).length,
  })),
)
</script>

<template>
  <ul class="vaults" aria-label="Tresore">
    <li v-for="row in rows" :key="row.id" class="vaults__item">
      <RouterLink :to="{ name: 'entries', query: { vault: row.id } }" class="vaults__row">
        <AppIcon :name="row.damaged ? 'alert' : 'vault'" :size="18" class="vaults__icon" :class="{ 'vaults__icon--damaged': row.damaged }" />
        <span class="vaults__text">
          <span class="vaults__name">{{ row.name }}</span>
          <span v-if="manage && row.description" class="vaults__desc">{{ row.description }}</span>
        </span>
        <span class="vaults__count">{{ row.count }} {{ row.count === 1 ? 'Eintrag' : 'Einträge' }}</span>
        <AppIcon v-if="!manage" name="chevronRight" :size="16" class="vaults__chevron" />
      </RouterLink>
      <template v-if="manage">
        <button
          type="button"
          class="btn btn--ghost btn--icon btn--sm"
          :aria-label="`${row.name} bearbeiten`"
          :title="row.damaged ? 'Neuen Namen vergeben' : 'Bearbeiten'"
          @click="emit('edit', row)"
        >
          <AppIcon name="edit" :size="16" />
        </button>
        <button
          type="button"
          class="btn btn--ghost btn--icon btn--sm vaults__delete"
          :aria-label="`${row.name} löschen`"
          title="Löschen"
          @click="emit('delete', row)"
        >
          <AppIcon name="trash" :size="16" />
        </button>
      </template>
    </li>
  </ul>
</template>

<style scoped>
.vaults {
  border-top: 1px solid var(--border);
}

.vaults__item {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding-right: var(--space-1);
  border-bottom: 1px solid var(--border);
}

.vaults__item:hover {
  background: var(--surface-2);
}

.vaults__row {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  min-height: 2.75rem;
  padding: var(--space-2) var(--space-2);
  color: var(--text);
  text-decoration: none;
}

.vaults__row:hover {
  background: var(--surface-2);
  color: var(--text);
}

.vaults__icon {
  flex: none;
  color: var(--accent);
}

.vaults__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.vaults__name,
.vaults__desc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vaults__name {
  font-weight: 600;
  font-size: 0.925rem;
}

.vaults__desc {
  color: var(--text-muted);
  font-size: 0.8rem;
}

.vaults__icon--damaged {
  color: var(--warning);
}

.vaults__delete:hover:not(:disabled) {
  color: var(--danger);
}

.vaults__count {
  color: var(--text-muted);
  font-size: 0.85rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.vaults__chevron {
  flex: none;
  color: var(--text-faint);
}
</style>
