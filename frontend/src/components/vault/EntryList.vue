<script setup lang="ts">
import EntryListItem from './EntryListItem.vue'
import type { VaultEntry } from '@/types/vault'

defineProps<{ entries: VaultEntry[]; vaultName: (id: string) => string; selectedId?: string | null }>()
const emit = defineEmits<{ open: [id: string]; 'toggle-favorite': [id: string] }>()
</script>

<template>
  <ul aria-label="Passworteinträge">
    <EntryListItem
      v-for="entry in entries"
      :key="entry.id"
      :entry="entry"
      :vault-name="vaultName(entry.vaultId)"
      :selected="entry.id === selectedId"
      @open="emit('open', $event)"
      @toggle-favorite="emit('toggle-favorite', $event)"
    />
  </ul>
</template>
