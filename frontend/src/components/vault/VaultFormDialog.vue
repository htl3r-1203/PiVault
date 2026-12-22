<script setup lang="ts">
// Tresor anlegen oder umbenennen. Name und Beschreibung werden vor dem Speichern im Browser verschlüsselt.
import { reactive, useId, watch } from 'vue'
import BaseDialog from '../common/BaseDialog.vue'
import type { Vault, VaultDraft } from '@/types/vault'

const props = defineProps<{ open: boolean; vault: Vault | null; saving: boolean; error: string }>()
const emit = defineEmits<{ save: [draft: VaultDraft]; close: [] }>()

const LIMITS = { name: 100, description: 500 }
const id = useId()
const form = reactive<VaultDraft>({ name: '', description: '' })
const errors = reactive<{ name?: string; description?: string }>({})

// Beim Öffnen mit dem aktuellen Stand füllen; Eingaben bleiben bei einem Speicherfehler erhalten
watch(
  () => props.open,
  (open) => {
    if (!open) return
    form.name = props.vault?.damaged ? '' : (props.vault?.name ?? '')
    form.description = props.vault?.description ?? ''
    delete errors.name
    delete errors.description
  },
  { immediate: true },
)

function submit() {
  if (props.saving) return
  delete errors.name
  delete errors.description
  const name = form.name.trim()
  if (!name) errors.name = 'Bitte einen Namen angeben.'
  else if (name.length > LIMITS.name) errors.name = `Höchstens ${LIMITS.name} Zeichen.`
  if (form.description.length > LIMITS.description) errors.description = `Höchstens ${LIMITS.description} Zeichen.`
  if (errors.name || errors.description) return
  emit('save', { name, description: form.description.trim() })
}
</script>

<template>
  <BaseDialog :open="open" :title="vault ? 'Tresor bearbeiten' : 'Neuer Tresor'" @close="emit('close')">
    <form :id="`${id}-form`" class="vform" novalidate @submit.prevent="submit">
      <div class="field">
        <label class="field__label" :for="`${id}-name`">Name</label>
        <input
          :id="`${id}-name`"
          v-model="form.name"
          class="input"
          type="text"
          autocomplete="off"
          :maxlength="LIMITS.name"
          :aria-invalid="!!errors.name || undefined"
          autofocus
        />
        <p v-if="errors.name" class="field__error">{{ errors.name }}</p>
      </div>
      <div class="field">
        <label class="field__label" :for="`${id}-desc`">Beschreibung (optional)</label>
        <textarea
          :id="`${id}-desc`"
          v-model="form.description"
          class="input"
          :maxlength="LIMITS.description"
          :aria-invalid="!!errors.description || undefined"
        />
        <p v-if="errors.description" class="field__error">{{ errors.description }}</p>
      </div>
      <p class="field__hint">Name und Beschreibung werden verschlüsselt gespeichert.</p>
      <p v-if="error" class="field__error" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <button type="button" class="btn" :disabled="saving" @click="emit('close')">Abbrechen</button>
      <button type="submit" class="btn btn--primary" :form="`${id}-form`" :disabled="saving">
        {{ saving ? 'Wird gespeichert …' : vault ? 'Speichern' : 'Tresor anlegen' }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.vform {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
</style>
