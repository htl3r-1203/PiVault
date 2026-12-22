<script setup lang="ts">
// Öffentliche Startseite: kurz und sachlich. Enthält keine Anmelde- oder Tresorlogik.
import { RouterLink } from 'vue-router'
import AppLogo from '@/components/common/AppLogo.vue'
import { authState } from '@/services/auth'

const GITHUB_URL = 'https://github.com/htl3r-1203/PiVault'
</script>

<template>
  <div class="landing">
    <a class="skip-link" href="#inhalt">Zum Inhalt springen</a>
    <header class="landing__header">
      <div class="landing__bar">
        <RouterLink :to="{ name: 'landing' }" class="landing__home" aria-label="PiVault Startseite">
          <AppLogo :size="26" />
        </RouterLink>
        <nav class="landing__nav" aria-label="Konto">
          <RouterLink v-if="authState.user" :to="{ name: 'dashboard' }" class="btn btn--primary btn--sm">
            Zum Tresor
          </RouterLink>
          <template v-else>
            <RouterLink :to="{ name: 'login' }" class="btn btn--ghost btn--sm">Anmelden</RouterLink>
            <RouterLink :to="{ name: 'register' }" class="btn btn--sm">Registrieren</RouterLink>
          </template>
        </nav>
      </div>
    </header>

    <main id="inhalt" class="landing__main" tabindex="-1">
      <h1>Passwörter auf eigener Hardware verwalten</h1>
      <p class="landing__lead">
        PiVault ist ein selbst gehosteter Passwortmanager für den Raspberry Pi. Tresorinhalte speichert der Server
        nur verschlüsselt; Ver- und Entschlüsselung finden im Browser statt.
      </p>
      <div class="landing__actions">
        <RouterLink v-if="authState.user" :to="{ name: 'dashboard' }" class="btn btn--primary btn--lg">
          Zum Tresor
        </RouterLink>
        <template v-else>
          <RouterLink :to="{ name: 'login' }" class="btn btn--primary btn--lg">Anmelden</RouterLink>
          <RouterLink :to="{ name: 'register' }" class="btn btn--lg">Konto erstellen</RouterLink>
        </template>
      </div>

      <section aria-labelledby="stand">
        <h2 id="stand">Aktueller Stand</h2>
        <ul class="landing__list">
          <li>
            <strong>Verfügbar:</strong> Registrierung und Anmeldung, Masterpasswort mit automatischer Sperre,
            clientseitig verschlüsselte Tresore und Einträge, Passwortgenerator, heller und dunkler Modus.
          </li>
          <li>
            <strong>Noch nicht verfügbar:</strong> Masterpasswort ändern, Wiederherstellung und
            Zwei-Faktor-Authentifizierung.
          </li>
        </ul>
        <p class="landing__note">
          PiVault ist ein Schulprojekt ohne externes Sicherheitsaudit. Ein vergessenes Masterpasswort kann nicht
          wiederhergestellt werden.
        </p>
      </section>
    </main>

    <footer class="landing__footer">
      <p>PiVault – HTL-Projekt</p>
      <a :href="GITHUB_URL" target="_blank" rel="noopener noreferrer">GitHub</a>
    </footer>
  </div>
</template>

<style scoped>
.landing {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.landing__header {
  border-bottom: 1px solid var(--border);
}

.landing__bar,
.landing__main,
.landing__footer {
  width: 100%;
  max-width: 44rem;
  margin: 0 auto;
  padding-inline: var(--space-5);
}

.landing__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 3.5rem;
}

.landing__home {
  display: inline-flex;
  text-decoration: none;
}

.landing__nav {
  display: flex;
  gap: var(--space-2);
}

.landing__main {
  flex: 1;
  padding-block: var(--space-7);
}

.landing__main:focus {
  outline: none;
}

h1 {
  font-size: clamp(1.6rem, 4vw, 2.1rem);
  line-height: 1.2;
}

.landing__lead {
  max-width: 38rem;
  margin-top: var(--space-4);
  color: var(--text-muted);
  font-size: 1.05rem;
}

.landing__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-block: var(--space-5) var(--space-7);
}

h2 {
  margin-bottom: var(--space-3);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--border);
}

.landing__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  color: var(--text-muted);
}

.landing__list strong {
  color: var(--text);
}

.landing__note {
  margin-top: var(--space-4);
  color: var(--text-muted);
  font-size: 0.9rem;
}

.landing__footer {
  display: flex;
  justify-content: space-between;
  padding-block: var(--space-4);
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 0.875rem;
}

.skip-link {
  position: absolute;
  left: var(--space-3);
  top: -4rem;
  z-index: 100;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: var(--accent-contrast);
  font-weight: 600;
  text-decoration: none;
}

.skip-link:focus {
  top: var(--space-3);
}
</style>
