<script setup lang="ts">
import { RouterLink, RouterView, useRoute } from 'vue-router';
import Icon from './components/Icon.vue';
import { useExperiments } from './live';

const { inProgress } = useExperiments();
const route = useRoute();
const items = [
  { to: '/', label: 'Home', icon: 'home' },
  { to: '/dashboard', label: 'Dashboard', icon: 'grid' },
  { to: '/experiments', label: 'Experiments', icon: 'flask' },
  { to: '/new', label: 'New experiment', icon: 'plus' },
  { to: '/configs', label: 'Configs', icon: 'sliders' },
  { to: '/tasks', label: 'Tasks', icon: 'list' },
];
/** A nav item is active on its own path and below it ("/" only matches exactly; a trial belongs to Experiments). */
const on = (to: string) => (to === '/' ? route.path === '/' : route.path === to || route.path.startsWith(to + '/') || (to === '/experiments' && route.path.startsWith('/trials/')));
</script>

<template>
  <div class="app">
    <aside class="sidebar">
      <RouterLink to="/" class="logo"><span class="logo-mark"><Icon name="activity" :size="18" /></span><span class="t">Agent Evals</span></RouterLink>
      <nav>
        <RouterLink v-for="i in items" :key="i.to" :to="i.to" :class="{ on: on(i.to) }" :title="i.label">
          <Icon :name="i.icon" /><span class="t">{{ i.label }}</span>
          <span v-if="i.to === '/dashboard' && inProgress.length" class="pulse" :title="`${inProgress.length} experiment(s) in progress`" />
        </RouterLink>
      </nav>
      <div class="foot">Experiments, not anecdotes.</div>
    </aside>
    <main class="main"><RouterView /></main>
  </div>
</template>
