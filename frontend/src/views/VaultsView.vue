<script setup lang="ts">
// Tresore anlegen, umbenennen und löschen. Name und Beschreibung werden im Browser verschlüsselt.
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AlertBanner from '@/components/common/AlertBanner.vue'
import AppIcon from '@/components/common/AppIcon.vue'
import ConfirmDialog from '@/components/common/ConfirmDialog.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import VaultFormDialog from '@/components/vault/VaultFormDialog.vue'
import VaultList from '@/components/vault/VaultList.vue'
import { useVault } from '@/composables/useVault'
import type { Vault, VaultDraft } from '@/types/vault'

const route = useRoute()
const router = useRouter()
const vault = useVault()
const { state } = vault

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

// Anlegen / Bearbeiten
const formOpen = ref(false)
const formVaultId = ref<string | null>(null)
const formVault = computed(() => state.vaults.find((v) => v.id === formVaultId.value) ?? null)
const saving = ref(false)
const formError = ref('')

function openNew() {
  formVaultId.value = null
  formError.value = ''
  formOpen.value = true
}

function openEdit(target: Vault) {
  formVaultId.value = target.id
  formError.value = ''
  formOpen.value = true
}

async function save(draft: VaultDraft) {
  saving.value = true
  formError.value = ''
  try {
    if (formVault.value) await vault.updateVault(formVault.value, draft)
    else if (formVaultId.value) throw new Error('Der Tresor existiert nicht mehr. Deine Eingaben wurden nicht gespeichert.')
    else await vault.createVault(draft)
    formOpen.value = false
  } catch (e) {
    formError.value = message(e, 'Der Tresor konnte nicht gespeichert werden.')
  } finally {
    saving.value = false
  }
}

// Löschen
const deleteId = ref<string | null>(null)
const deleteTarget = computed(() => state.vaults.find((v) => v.id === deleteId.value) ?? null)
const deleteCount = computed(
  () =>
    state.entries.filter((e) => e.vaultId === deleteId.value).length +
    state.damaged.filter((e) => e.vaultId === deleteId.value).length,
)
const deleting = ref(false)
const deleteError = ref('')

function askDelete(target: Vault) {
  deleteId.value = target.id
  deleteError.value = ''
}

async function confirmDelete() {
  if (!deleteTarget.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await vault.deleteVault(deleteTarget.value)
    deleteId.value = null
  } catch (e) {
    deleteError.value = message(e, 'Der Tresor konnte nicht gelöscht werden.')
  } finally {
    deleting.value = false
  }
}

// Sprungziel aus der Übersicht: /vaults?new=1 öffnet das Formular
watch(
  () => [route.query.new, state.status] as const,
  ([isNew, status]) => {
    if (status !== 'ready' || isNew === undefined) return
    openNew()
    void router.replace({ query: {} })
  },
  { immediate: true },
)
</script>

<template>
  <div class="page">
    <PageHeader title="Tresore" subtitle="Eine Sortierung deiner Einträge nach Themen.">
      <template #actions>
        <button type="button" class="btn btn--primary btn--sm" :disabled="state.status !== 'ready'" @click="openNew">
          <AppIcon name="plus" :size="16" />Neuer Tresor
        </button>
      </template>
    </PageHeader>

    <AlertBanner v-if="state.status === 'error'" variant="error" title="Laden fehlgeschlagen">
      {{ state.error }}
      <template #action>
        <button type="button" class="btn btn--sm" @click="vault.reload()">Erneut versuchen</button>
      </template>
    </AlertBanner>
    <p v-else-if="state.status !== 'ready'" class="muted" role="status">Tresore werden geladen …</p>

    <template v-else>
      <AlertBanner v-if="state.vaults.some((v) => v.damaged)" variant="warning" title="Nicht lesbarer Tresorname">
        Mindestens ein Tresorname konnte nicht entschlüsselt werden (beschädigt oder verändert). Du kannst einen neuen
        Namen vergeben oder den Tresor löschen.
      </AlertBanner>
      <VaultList
        v-if="state.vaults.length"
        :vaults="state.vaults"
        :entries="state.entries"
        :damaged="state.damaged"
        manage
        @edit="openEdit"
        @delete="askDelete"
      />
      <EmptyState v-else icon="vault" title="Noch keine Tresore">
        Tresore ordnen deine Einträge, z. B. „Privat“ und „Arbeit“. Jeder Eintrag liegt in genau einem Tresor.
        <template #action>
          <button type="button" class="btn btn--primary" @click="openNew">
            <AppIcon name="plus" :size="18" />Tresor anlegen
          </button>
        </template>
      </EmptyState>
    </template>

    <VaultFormDialog
      :open="formOpen"
      :vault="formVault"
      :saving="saving"
      :error="formError"
      @save="save"
      @close="formOpen = false"
    />

    <ConfirmDialog
      :open="deleteTarget !== null"
      title="Tresor löschen?"
      confirm-label="Endgültig löschen"
      danger
      :busy="deleting"
      :error="deleteError"
      @confirm="confirmDelete"
      @cancel="deleteId = null"
    >
      „{{ deleteTarget?.name }}“ wird endgültig gelöscht<template v-if="deleteCount">
        – zusammen mit {{ deleteCount === 1 ? 'einem Eintrag' : `${deleteCount} Einträgen` }}</template
      >. Das kann nicht rückgängig gemacht werden.
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.muted {
  color: var(--text-muted);
}
</style>
