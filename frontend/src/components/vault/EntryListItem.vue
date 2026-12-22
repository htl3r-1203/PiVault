<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '../common/AppIcon.vue'
import type { VaultEntry } from '@/types/vault'
import { hostnameOf } from '@/utils/url'

const props = defineProps<{ entry: VaultEntry; vaultName: string; selected?: boolean }>()
const emit = defineEmits<{ open: [id: string]; 'toggle-favorite': [id: string] }>()

const host = computed(() => hostnameOf(props.entry.url))
</script>

<template>
  <li class="row" :class="{ 'row--selected': selected }">
    <button
      type="button"
      class="row__main"
      :aria-label="`${entry.name} öffnen`"
      :aria-current="selected ? 'true' : undefined"
      @click="emit('open', entry.id)"
    >
      <span class="row__name">{{ entry.name }}</span>
      <span class="row__meta">
        {{ entry.username || 'Kein Benutzername' }}<template v-if="host"> · {{ host }}</template> · {{ vaultName }}
      </span>
    </button>
    <button
      type="button"
      class="btn btn--ghost btn--icon row__fav"
      :class="{ 'row__fav--on': entry.favorite }"
      :aria-pressed="entry.favorite"
      :aria-label="entry.favorite ? `${entry.name} aus Favoriten entfernen` : `${entry.name} zu Favoriten hinzufügen`"
      @click="emit('toggle-favorite', entry.id)"
    >
      <AppIcon name="star" :filled="entry.favorite" :size="16" />
    </button>
  </li>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--border);
}

.row:hover,
.row--selected {
  background: var(--surface-2);
}

.row--selected {
  box-shadow: inset 2px 0 0 var(--accent);
}

.row__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  padding: var(--space-2) var(--space-4);
  border: 0;
  background: transparent;
  text-align: left;
}

.row__name {
  overflow: hidden;
  font-weight: 600;
  font-size: 0.925rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row__meta {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 0.8rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row__fav {
  margin-right: var(--space-2);
  color: var(--text-faint);
}

.row__fav--on {
  color: var(--warning);
}
</style>
