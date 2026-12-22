<script setup lang="ts">
// Flache Liste der Tresore mit Anzahl der Einträge; ein Klick öffnet die gefilterte Eintragsliste.
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import AppIcon from '../common/AppIcon.vue'
import type { Vault, VaultEntry } from '@/types/vault'

const props = defineProps<{ vaults: Vault[]; entries: VaultEntry[] }>()

const rows = computed(() =>
  props.vaults.map((v) => ({ ...v, count: props.entries.filter((e) => e.vaultId === v.id).length })),
)
</script>

<template>
  <ul class="vaults" aria-label="Tresore">
    <li v-for="row in rows" :key="row.id">
      <RouterLink :to="{ name: 'entries', query: { vault: row.id } }" class="vaults__row">
        <AppIcon name="vault" :size="18" class="vaults__icon" />
        <span class="vaults__name">{{ row.name }}</span>
        <span class="vaults__count">{{ row.count }} {{ row.count === 1 ? 'Eintrag' : 'Einträge' }}</span>
        <AppIcon name="chevronRight" :size="16" class="vaults__chevron" />
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
.vaults {
  border-top: 1px solid var(--border);
}

.vaults__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 2.75rem;
  padding: var(--space-2) var(--space-2);
  border-bottom: 1px solid var(--border);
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

.vaults__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  font-size: 0.925rem;
  text-overflow: ellipsis;
  white-space: nowrap;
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
