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
  { n: 1, title: 'Look at the tasks', to: '/tasks', cta: 'Browse tasks',
    body: 'A task is one exam question for the agent: a prompt, some starting files, and a grader that decides pass or fail. Graders are either scripts (exact answer, unit tests, file checks) or an LLM judge with a rubric.' },
  { n: 2, title: 'Define the configs', to: '/configs', cta: 'Open configs',
    body: 'A config is what you want to compare: a harness (the agent loop) × a model × settings (memory, skills, temperature). Configs are versioned, so an old result always points at exactly what ran.' },
  { n: 3, title: 'Launch an experiment', to: '/new', cta: 'New experiment',
    body: 'Pick at least two configs, the tasks, and how many times to repeat each (N). You see the number of trials and an estimated cost before anything runs. Write your hypothesis first.' },
  { n: 4, title: 'Read the verdict', to: '/experiments', cta: 'See experiments',
    body: 'Each comparison ends in one of four verdicts, with an interval and the per-task differences behind it. Click any trial to read the agent’s full step-by-step trajectory and see why it passed or failed.' },
];
const glossary = [
  { term: 'pp (percentage points)', text: 'The plain gap between two percentages. 72% → 99% is +27 pp (not “+27%”).' },
  { term: '95% interval', text: 'The range the true difference plausibly lies in, given the tasks we sampled and the run-to-run noise. If it includes 0, we cannot rule out “no difference”.' },
  { term: 'Verdict', text: 'Better / Worse only when the interval excludes 0 and the paired test agrees. One without the other is Borderline. Neither is Within noise.' },
  { term: 'Infra error', text: 'A trial that failed because our setup broke (provider outage, crash), not because the agent was wrong. Excluded from scores, always reported.' },
];
</script>

<template>
  <section class="hero">
    <h1>Did the agent get better, worse, or stay the same?</h1>
    <p class="lead">…and how sure are we? This platform runs the same tasks under different agent setups, repeats every run because agents are not deterministic, and tells you whether a difference is real or just luck.</p>
    <div class="row">
      <RouterLink class="btn primary" to="/new">Start an experiment</RouterLink>
      <RouterLink class="btn" to="/dashboard">Open the dashboard</RouterLink>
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
  <div v-else-if="state.error" class="alert err">Cannot reach the API ({{ state.error }}). Is <span class="mono">docker compose up</span> running?</div>

  <h2 class="section">How to use this platform</h2>
  <div class="steps">
    <div v-for="s in steps" :key="s.n" class="step card">
      <div class="num">{{ s.n }}</div>
      <h3>{{ s.title }}</h3>
      <p>{{ s.body }}</p>
      <RouterLink class="btn small" :to="s.to">{{ s.cta }} →</RouterLink>
    </div>
  </div>

  <h2 class="section">What an experiment is</h2>
  <div class="card">
    <p style="margin-top: 0">An experiment is a grid: <b>every task</b> runs under <b>every config</b>, <b>N times</b>. Repeating matters because the same agent can pass a task once and fail it the next time; the repeats let us measure that noise instead of guessing.</p>
    <DesignFormula :configs="3" :tasks="29" :trials="5" />
    <p class="hint" style="margin-bottom: 0">Example: our real experiment compared 3 configs on 29 tasks with 5 trials each, 435 runs in total. Each config–task pair is then compared with the others, task by task, and the differences are averaged.</p>
  </div>

  <h2 class="section">Reading a result</h2>
  <div class="grid2">
    <div v-for="g in glossary" :key="g.term" class="card" style="margin: 0"><h3>{{ g.term }}</h3><p style="margin: 0">{{ g.text }}</p></div>
  </div>
  <p class="hint" style="margin-top: 14px">Not sure where to start? Open <RouterLink to="/experiments">Experiments</RouterLink>, choose a completed one, and read the <b>Compare</b> tab top to bottom.</p>
</template>
