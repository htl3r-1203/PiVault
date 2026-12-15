<script setup lang="ts">
// Passwortfeld mit Anzeigen/Verbergen. Optional schreibgeschützt mit Kopierfunktion (Detailansicht),
// oder im Formular mit Stärkeanzeige und eingeklapptem Passwortgenerator.
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue'
import AppIcon from './AppIcon.vue'
import CopyButton from './CopyButton.vue'
import PasswordGenerator from './PasswordGenerator.vue'
import StrengthMeter from './StrengthMeter.vue'
import { estimatePasswordBits } from '@/services/passwordGenerator'

const props = withDefaults(
  defineProps<{
    modelValue: string
    label: string
    readonly?: boolean
    copyable?: boolean
    invalid?: boolean
    describedby?: string
    maxlength?: number
    /** Schaltfläche und eingeklappter Passwortgenerator (nur für bearbeitbare Felder) */
    generator?: boolean
    /** Stärkeanzeige unter dem Feld */
    strength?: boolean
  }>(),
  {
    readonly: false,
    copyable: false,
    invalid: false,
    describedby: undefined,
    maxlength: undefined,
    generator: false,
    strength: false,
  },
)
const emit = defineEmits<{ 'update:modelValue': [value: string]; 'copy-error': [message: string] }>()

const id = useId()
const visible = ref(false)
const generatorOpen = ref(false)
const toggleButton = ref<HTMLButtonElement | null>(null)

// Passwort aus dem Generator samt Entropie der Einstellungen (die Zeichen sind dort zufällig gewählt).
// Gilt nur, solange das Feld genau diesen Wert enthält; danach wird das Passwort selbst geschätzt.
let generatedValue = ''
let generatedBits = 0

const bits = computed(() =>
  props.modelValue !== '' && props.modelValue === generatedValue ? generatedBits : estimatePasswordBits(props.modelValue),
)

function onGenerated(password: string, entropyBits: number) {
  generatedValue = password
  generatedBits = entropyBits
  visible.value = true // das erzeugte Passwort ist sofort lesbar und kontrollierbar
  emit('update:modelValue', password)
}

async function closeGenerator() {
  generatorOpen.value = false
  await nextTick()
  toggleButton.value?.focus()
}

// Esc schließt zuerst den Generator, nicht den ganzen Dialog (sonst ginge die Formulareingabe verloren)
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && generatorOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    void closeGenerator()
  }
}

onBeforeUnmount(() => {
  generatedValue = ''
})
</script>

<template>
  <div class="field" @keydown="onKeydown">
    <label class="field__label" :for="id">{{ label }}</label>
    <div class="pwfield">
      <input
        :id="id"
        class="input pwfield__input"
        :type="visible ? 'text' : 'password'"
        :value="modelValue"
        :readonly="readonly"
        :maxlength="maxlength"
        :aria-invalid="invalid || undefined"
        :aria-describedby="describedby"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      />
      <button
        type="button"
        class="btn btn--ghost btn--icon btn--sm"
        :aria-label="visible ? 'Passwort verbergen' : 'Passwort anzeigen'"
        :aria-pressed="visible"
        @click="visible = !visible"
      >
        <AppIcon :name="visible ? 'eyeOff' : 'eye'" :size="18" />
      </button>
      <CopyButton v-if="copyable" :value="props.modelValue" label="Passwort kopieren" @error="emit('copy-error', $event)" />
      <button
        v-if="generator && !readonly"
        ref="toggleButton"
        type="button"
        class="btn btn--ghost btn--icon btn--sm pwfield__generator"
        :class="{ 'pwfield__generator--open': generatorOpen }"
        :aria-expanded="generatorOpen"
        :aria-controls="`${id}-generator`"
        aria-label="Passwortgenerator"
        title="Passwortgenerator"
        @click="generatorOpen = !generatorOpen"
      >
        <AppIcon name="key" :size="18" />
      </button>
    </div>

    <StrengthMeter v-if="strength && modelValue" :bits="bits" class="pwfield__strength" />

    <div v-if="generator && !readonly && generatorOpen" :id="`${id}-generator`">
      <PasswordGenerator :current="modelValue" @generate="onGenerated" />
    </div>
  </div>
</template>

<style scoped>
.pwfield {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.pwfield__input {
  flex: 1;
  font-family: var(--font-mono);
  letter-spacing: 0.02em;
}

.pwfield__generator--open,
.pwfield__generator--open:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}

.pwfield__strength {
  margin-top: var(--space-1);
}
</style>
