<script setup lang="ts">
// Kompakter Passwortgenerator für das Passwortfeld (siehe PasswordField.vue).
//
// - Erzeugt Passwörter über services/passwordGenerator (crypto.getRandomValues, ohne Verzerrung).
// - Das Feld wird nur überschrieben, wenn es leer ist, das Passwort daraus selbst stammt oder die
//   Person ausdrücklich „Neu generieren“ wählt. Ein vorhandenes Passwort bleibt beim Öffnen unangetastet.
// - Nichts wird gespeichert, protokolliert oder gesendet; das erzeugte Passwort lebt nur im Formularfeld.
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId } from 'vue'
import AppIcon from './AppIcon.vue'
import {
  DEFAULT_GENERATOR_OPTIONS,
  GENERATOR_LIMITS,
  clampLength,
  estimateEntropyBits,
  generatePassword,
  type GeneratorOptions,
} from '@/services/passwordGenerator'

const props = defineProps<{ current: string }>()
const emit = defineEmits<{ generate: [password: string, bits: number] }>()

const id = useId()
const options = reactive<GeneratorOptions>({ ...DEFAULT_GENERATOR_OPTIONS })
const error = ref('')
const announcement = ref('')

// Zuletzt erzeugter Wert: Nur solange das Feld noch genau diesen Wert enthält, erzeugen Änderungen der
// Einstellungen sofort ein neues Passwort. Hat die Person das Feld bearbeitet, bleibt es unverändert.
let lastGenerated = ''

const classes = [
  { key: 'uppercase', label: 'Großbuchstaben', sample: 'A–Z' },
  { key: 'lowercase', label: 'Kleinbuchstaben', sample: 'a–z' },
  { key: 'digits', label: 'Zahlen', sample: '0–9' },
  { key: 'symbols', label: 'Sonderzeichen', sample: '!@#$' },
] as const

const activeCount = computed(() => classes.filter((c) => options[c.key]).length)
// Die letzte aktive Zeichenart lässt sich nicht abwählen: So entsteht nie eine ungültige Konfiguration.
const isLastActive = (key: (typeof classes)[number]['key']) => options[key] && activeCount.value === 1
const replacesExisting = computed(() => props.current !== '' && props.current !== lastGenerated)

function generate(announce = true) {
  error.value = ''
  try {
    const password = generatePassword(options)
    lastGenerated = password
    emit('generate', password, estimateEntropyBits(options))
    // Der Text ist bewusst nie das Passwort selbst. Das Leerzeichen am Ende sorgt dafür, dass er erneut vorgelesen wird.
    if (announce) announcement.value = announcement.value.endsWith('.') ? 'Neues Passwort erzeugt. ' : 'Neues Passwort erzeugt.'
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Das Passwort konnte nicht erzeugt werden.'
  }
}

function onOptionsChanged() {
  if (props.current !== '' && props.current === lastGenerated) generate(false)
}

function setLength(raw: number | string, input?: HTMLInputElement) {
  const n = clampLength(raw)
  if (n !== null) options.length = n
  // Ungültige oder außerhalb liegende Eingaben im Zahlenfeld auf den gültigen Wert zurücksetzen
  if (input) input.value = String(options.length)
  onOptionsChanged()
}

function toggleClass(key: (typeof classes)[number]['key'], checked: boolean) {
  if (!checked && isLastActive(key)) return
  options[key] = checked
  onOptionsChanged()
}

// Enter in einem Feld des Generators darf nicht das umgebende Formular absenden
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter') return
  const target = event.target as HTMLElement
  if (target.tagName === 'BUTTON') return
  event.preventDefault()
  if (target instanceof HTMLInputElement && target.type === 'number') setLength(target.value, target)
}

onMounted(() => {
  // Ein leeres Feld bekommt sofort einen Vorschlag; ein vorhandenes Passwort wird nicht angetastet
  if (props.current === '') generate()
})
onBeforeUnmount(() => {
  lastGenerated = ''
})
</script>

<template>
  <div class="gen" role="group" :aria-labelledby="`${id}-title`" @keydown="onKeydown">
    <p :id="`${id}-title`" class="sr-only">Passwortgenerator</p>

    <div class="gen__length">
      <label class="gen__label" :for="`${id}-length`">Länge</label>
      <input
        class="gen__range"
        type="range"
        :min="GENERATOR_LIMITS.min"
        :max="GENERATOR_LIMITS.max"
        :value="options.length"
        aria-label="Länge einstellen"
        :aria-valuetext="`${options.length} Zeichen`"
        @input="setLength(($event.target as HTMLInputElement).value)"
      />
      <input
        :id="`${id}-length`"
        class="input gen__number"
        type="number"
        inputmode="numeric"
        :min="GENERATOR_LIMITS.min"
        :max="GENERATOR_LIMITS.max"
        :value="options.length"
        :aria-describedby="`${id}-length-hint`"
        @change="setLength(($event.target as HTMLInputElement).value, $event.target as HTMLInputElement)"
      />
      <span :id="`${id}-length-hint`" class="sr-only">
        Zeichen, zwischen {{ GENERATOR_LIMITS.min }} und {{ GENERATOR_LIMITS.max }}
      </span>
    </div>

    <fieldset class="gen__classes">
      <legend class="sr-only">Zeichenarten</legend>
      <label v-for="c in classes" :key="c.key" class="check gen__check">
        <input
          type="checkbox"
          :checked="options[c.key]"
          :disabled="isLastActive(c.key)"
          :aria-describedby="isLastActive(c.key) ? `${id}-min-hint` : undefined"
          @change="toggleClass(c.key, ($event.target as HTMLInputElement).checked)"
        />
        <span>{{ c.label }} <span class="gen__sample" aria-hidden="true">{{ c.sample }}</span></span>
      </label>
    </fieldset>
    <p v-if="activeCount === 1" :id="`${id}-min-hint`" class="field__hint">Mindestens eine Zeichenart muss aktiv bleiben.</p>

    <p v-if="error" class="field__error" role="alert">{{ error }}</p>

    <div class="gen__actions">
      <p class="field__hint gen__note">
        <template v-if="replacesExisting">Das aktuelle Passwort wird erst beim Klick auf „Neu generieren“ ersetzt.</template>
        <template v-else>Wird direkt ins Feld übernommen.</template>
      </p>
      <button type="button" class="btn btn--sm" @click="generate()">
        <AppIcon name="refresh" :size="16" />Neu generieren
      </button>
    </div>

    <span class="sr-only" role="status">{{ announcement }}</span>
  </div>
</template>

<style scoped>
.gen {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

.gen__length {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.gen__label {
  flex: none;
  font-size: 0.875rem;
  font-weight: 600;
}

.gen__range {
  flex: 1;
  min-width: 0;
  accent-color: var(--accent);
}

.gen__number {
  flex: none;
  width: 4.75rem;
  min-height: 2.125rem;
  padding-block: 0.25rem;
  text-align: center;
}

.gen__classes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr));
  gap: 0 var(--space-4);
  margin: 0;
  padding: 0;
  border: 0;
}

.gen__check {
  min-height: 2.125rem;
  font-size: 0.9rem;
}

.gen__check:has(input:disabled) {
  cursor: not-allowed;
}

.gen__check input:disabled {
  cursor: not-allowed;
}

.gen__sample {
  margin-left: var(--space-1);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 0.8rem;
}

.gen__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
}

.gen__note {
  flex: 1 1 12rem;
  min-width: 0;
}
</style>
