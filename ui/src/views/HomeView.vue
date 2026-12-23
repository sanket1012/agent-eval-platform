<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '../api';
import DesignFormula from '../components/DesignFormula.vue';
import { useExperiments } from '../live';

const { state, inProgress, completed, totals } = useExperiments();
const nTasks = ref<number | null>(null);
const nConfigs = ref<number | null>(null);
onMounted(async () => {
  try { [nTasks.value, nConfigs.value] = [(await api.tasks()).length, (await api.configs()).length]; } catch { /* the status strip just stays hidden */ }
});

const steps = [
  { n: 1, title: 'Tasks', to: '/tasks', cta: 'Browse tasks', body: '29 tasks. Each has a pass/fail grader.' },
  { n: 2, title: 'Configs', to: '/configs', cta: 'Open configs', body: 'Harness × model × settings. Versioned.' },
  { n: 3, title: 'Run', to: '/new', cta: 'New experiment', body: 'Pick configs, tasks and N. Cost shown first.' },
  { n: 4, title: 'Verdict', to: '/experiments', cta: 'See experiments', body: 'Better, worse or noise. Evidence per task.' },
];
const glossary = [
  { term: 'pp', text: 'Percentage points. 72% → 99% is +27 pp.' },
  { term: '95% interval', text: 'Plausible range of the true difference. Contains 0: unproven.' },
  { term: 'Verdict', text: 'Better / Worse needs interval and paired test to agree.' },
  { term: 'Infra error', text: 'Our failure, not the agent’s. Excluded from scores.' },
];
</script>

<template>
  <section class="hero">
    <h1>Did the agent get better, worse, or stay the same?</h1>
    <p class="lead">Run the same tasks under different agent setups. See whether a change is real or luck.</p>
    <div class="row">
      <RouterLink class="btn primary" to="/new">Start an experiment</RouterLink>
      <RouterLink class="btn" to="/dashboard">Dashboard</RouterLink>
    </div>
  </section>

  <div v-if="state.loaded && !state.error" class="strip">
    <RouterLink to="/dashboard"><b>{{ state.rows.length }}</b> experiments</RouterLink>
    <RouterLink to="/dashboard"><b :class="{ warn: inProgress.length }">{{ inProgress.length }}</b> in progress</RouterLink>
    <RouterLink to="/dashboard"><b>{{ completed.length }}</b> completed</RouterLink>
    <RouterLink to="/dashboard"><b>{{ totals.finished }}</b> trials run</RouterLink>
    <RouterLink v-if="nTasks != null" to="/tasks"><b>{{ nTasks }}</b> tasks</RouterLink>
    <RouterLink v-if="nConfigs != null" to="/configs"><b>{{ nConfigs }}</b> configs</RouterLink>
  </div>
  <div v-else-if="state.error" class="alert err">API unreachable ({{ state.error }}). Is <span class="mono">docker compose up</span> running?</div>

  <h2 class="section">How to use</h2>
  <div class="steps">
    <div v-for="s in steps" :key="s.n" class="step card">
      <div class="num">{{ s.n }}</div>
      <h3>{{ s.title }}</h3>
      <p>{{ s.body }}</p>
      <RouterLink class="btn small" :to="s.to">{{ s.cta }} →</RouterLink>
    </div>
  </div>

  <h2 class="section">An experiment</h2>
  <div class="card">
    <DesignFormula :configs="3" :tasks="29" :trials="5" />
    <p class="hint" style="margin-bottom: 0">Every task runs under every config, N times. Example: the reported experiment.</p>
  </div>

  <h2 class="section">Glossary</h2>
  <div class="grid4">
    <div v-for="g in glossary" :key="g.term" class="card" style="margin: 0"><h3>{{ g.term }}</h3><p class="hint" style="margin: 0">{{ g.text }}</p></div>
  </div>
</template>
