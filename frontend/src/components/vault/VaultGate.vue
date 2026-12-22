<script setup lang="ts">
// Wird statt der Tresor-Ansichten gezeigt, solange der Tresor nicht entsperrt ist: Masterpasswort einrichten,
// entsperren, Lade- und Fehlerzustand. Entschlüsselte Daten gibt es in diesem Zustand nicht.
//
// Das Masterpasswort wird direkt an den Key-Manager übergeben und das Eingabefeld sofort geleert. Es wird nicht
// gespeichert und nie an den Server gesendet (an den Server geht nur das verpackte Schlüsselpaket).
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import AlertBanner from '../common/AlertBanner.vue'
import AppIcon from '../common/AppIcon.vue'
import PasswordField from '../common/PasswordField.vue'
import { MAX_PASSWORD_BYTES } from '@/crypto'
import { estimatePasswordBits } from '@/services/passwordGenerator'
import { keyManager } from '@/services/vault/keyManager'

const MIN_LENGTH = 12
const MIN_BITS = 50
const MAX_LENGTH = 1024

const keys = keyManager.state
const root = ref<HTMLElement | null>(null)

const password = ref('')
const confirmation = ref('')
const acknowledged = ref(false)
const formError = ref('')

const mode = computed(() => {
  if (keys.status === 'setup-required' || (keys.status === 'unlocking' && keys.settingUp)) return 'setup'
  if (keys.status === 'locked' || keys.status === 'unlocking') return 'unlock'
  if (keys.status === 'error') return 'error'
  return 'loading'
})
const busy = computed(() => keys.status === 'unlocking')

async function focusFirst() {
  await nextTick()
  root.value?.querySelector<HTMLInputElement>('input')?.focus()
}

watch(mode, () => {
  password.value = ''
  confirmation.value = ''
  formError.value = ''
  void focusFirst()
})
onMounted(focusFirst)

function setupProblem(): string {
  const value = password.value
  if (value.length < MIN_LENGTH) return `Das Masterpasswort muss mindestens ${MIN_LENGTH} Zeichen lang sein.`
  if (value.length > MAX_LENGTH || new TextEncoder().encode(value).length > MAX_PASSWORD_BYTES) {
    return 'Das Masterpasswort ist zu lang.'
  }
  if (estimatePasswordBits(value) < MIN_BITS) {
    return 'Das Masterpasswort ist zu leicht zu erraten. Verwende mehr Zeichen oder eine Passphrase aus mehreren Wörtern.'
  }
  if (value !== confirmation.value) return 'Die beiden Eingaben stimmen nicht überein.'
  if (!acknowledged.value) return 'Bitte bestätige den Hinweis zur fehlenden Wiederherstellung.'
  return ''
}

async function submitSetup() {
  if (busy.value) return
  formError.value = setupProblem()
  if (formError.value) return
  const value = password.value
  password.value = ''
  confirmation.value = ''
  await keyManager.setup(value)
  if (keys.status !== 'unlocked') void focusFirst()
}

async function submitUnlock() {
  if (busy.value) return
  formError.value = password.value ? '' : 'Bitte das Masterpasswort eingeben.'
  if (formError.value) return
  const value = password.value
  password.value = ''
  await keyManager.unlock(value)
  if (keys.status !== 'unlocked') void focusFirst()
}
</script>

<template>
  <div ref="root" class="gate">
    <section v-if="mode === 'setup'" class="gate__panel" aria-labelledby="gate-title">
      <h1 id="gate-title">Masterpasswort einrichten</h1>
      <p class="gate__lead">
        Das Masterpasswort verschlüsselt deinen Tresor direkt in diesem Browser. Es ist unabhängig vom Login-Passwort
        und wird nie an den Server gesendet.
      </p>
      <AlertBanner variant="warning" title="Keine Wiederherstellung">
        Wenn du das Masterpasswort vergisst, sind deine gespeicherten Passwörter verloren. Es gibt derzeit keine
        Möglichkeit, es zurückzusetzen oder die Daten anders zu entschlüsseln.
      </AlertBanner>
      <form class="gate__form" novalidate @submit.prevent="submitSetup">
        <PasswordField v-model="password" label="Masterpasswort" strength :maxlength="MAX_LENGTH" :invalid="!!formError" />
        <PasswordField v-model="confirmation" label="Masterpasswort wiederholen" :maxlength="MAX_LENGTH" :invalid="!!formError" />
        <ul class="gate__rules">
          <li>Mindestens {{ MIN_LENGTH }} Zeichen, am besten eine Passphrase aus mehreren Wörtern.</li>
          <li>Nicht dasselbe wie das Login-Passwort und nirgends sonst verwendet.</li>
        </ul>
        <label class="check">
          <input v-model="acknowledged" type="checkbox" />
          <span>Ich habe verstanden, dass ein vergessenes Masterpasswort nicht wiederhergestellt werden kann.</span>
        </label>
        <p v-if="formError || keys.error" class="field__error" role="alert">{{ formError || keys.error }}</p>
        <button type="submit" class="btn btn--primary" :disabled="busy">
          {{ busy ? 'Schlüssel wird erzeugt …' : 'Masterpasswort festlegen' }}
        </button>
        <p v-if="busy" class="gate__hint" role="status">Das kann auf langsameren Geräten einige Sekunden dauern.</p>
      </form>
    </section>

    <section v-else-if="mode === 'unlock'" class="gate__panel" aria-labelledby="gate-title">
      <h1 id="gate-title"><AppIcon name="lock" :size="20" />Tresor gesperrt</h1>
      <p class="gate__lead">
        <template v-if="keys.lockReason === 'inactivity'">Der Tresor wurde nach 5 Minuten ohne Aktivität automatisch gesperrt. </template>
        Gib dein Masterpasswort ein, um den Tresor zu entsperren.
      </p>
      <AlertBanner v-if="keys.notice" variant="info">{{ keys.notice }}</AlertBanner>
      <form class="gate__form" novalidate @submit.prevent="submitUnlock">
        <PasswordField v-model="password" label="Masterpasswort" :maxlength="MAX_LENGTH" :invalid="!!(formError || keys.error)" />
        <p v-if="formError || keys.error" class="field__error" role="alert">{{ formError || keys.error }}</p>
        <button type="submit" class="btn btn--primary" :disabled="busy">
          {{ busy ? 'Wird entsperrt …' : 'Entsperren' }}
        </button>
      </form>
    </section>

    <section v-else-if="mode === 'error'" class="gate__panel" aria-labelledby="gate-title">
      <h1 id="gate-title">Tresor nicht verfügbar</h1>
      <AlertBanner variant="error">{{ keys.error }}</AlertBanner>
      <div>
        <button type="button" class="btn" @click="keyManager.retry()">Erneut versuchen</button>
      </div>
    </section>

    <p v-else class="gate__hint" role="status">Tresor wird vorbereitet …</p>
  </div>
</template>

<style scoped>
.gate {
  display: flex;
  justify-content: center;
  padding: var(--space-6) 0;
}

.gate__panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  max-width: 30rem;
}

.gate__panel h1 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: 1.35rem;
}

.gate__lead,
.gate__hint,
.gate__rules {
  color: var(--text-muted);
  font-size: 0.9rem;
}

.gate__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.gate__rules {
  padding-left: var(--space-5);
  list-style: disc;
}

.gate__form .check {
  align-items: flex-start;
  font-size: 0.9rem;
}

.gate__form .check input {
  margin-top: 0.15rem;
}
</style>
