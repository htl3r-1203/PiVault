<script setup lang="ts">
import AlertBanner from '@/components/common/AlertBanner.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import DemoBanner from '@/components/vault/DemoBanner.vue'
import VaultList from '@/components/vault/VaultList.vue'
import { useVault } from '@/composables/useVault'

const vault = useVault()
const { state } = vault
</script>

<template>
  <div class="page">
    <PageHeader title="Tresore" subtitle="Eine Sortierung deiner Einträge nach Themen." />
    <DemoBanner v-if="vault.isDemo" class="page__demo" />

    <AlertBanner v-if="state.status === 'error'" variant="error" title="Laden fehlgeschlagen">
      {{ state.error }}
      <template #action>
        <button type="button" class="btn btn--sm" @click="vault.reload()">Erneut versuchen</button>
      </template>
    </AlertBanner>
    <p v-else-if="state.status !== 'ready'" class="muted" role="status">Tresore werden geladen …</p>

    <VaultList v-else-if="state.vaults.length" :vaults="state.vaults" :entries="state.entries" />
    <EmptyState v-else icon="vault" title="Noch keine Tresore">Es sind noch keine Tresore vorhanden.</EmptyState>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  max-width: 52rem;
}

.page__demo {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.muted {
  color: var(--text-muted);
}
</style>
