<script setup lang="ts">
// Rahmen für Anmeldung und Registrierung: eigenständige, schlichte Seite.
import { RouterLink } from 'vue-router'
import AppLogo from '../common/AppLogo.vue'

defineProps<{ title: string; subtitle?: string; wide?: boolean }>()
</script>

<template>
  <div class="auth">
    <header class="auth__header">
      <RouterLink :to="{ name: 'landing' }" class="auth__home" aria-label="Zur Startseite">
        <AppLogo :size="26" />
      </RouterLink>
    </header>
    <main class="auth__main">
      <div class="auth__box" :class="{ 'auth__box--wide': wide }">
        <h1 class="auth__title">{{ title }}</h1>
        <p v-if="subtitle" class="auth__sub">{{ subtitle }}</p>
        <div class="auth__content"><slot /></div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.auth {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.auth__header {
  padding: var(--space-3) var(--space-5);
  border-bottom: 1px solid var(--border);
}

.auth__home {
  display: inline-flex;
  text-decoration: none;
}

.auth__main {
  display: flex;
  flex: 1;
  justify-content: center;
  padding: var(--space-6) var(--space-4);
}

.auth__box {
  width: 100%;
  max-width: 24rem;
  height: fit-content;
}

.auth__box--wide {
  max-width: 34rem;
}

.auth__title {
  font-size: 1.4rem;
}

.auth__sub {
  margin-top: var(--space-2);
  color: var(--text-muted);
  font-size: 0.925rem;
}

.auth__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin-top: var(--space-5);
}
</style>
