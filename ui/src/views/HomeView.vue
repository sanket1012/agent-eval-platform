<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import { api } from '../api';
import DesignFormula from '../components/DesignFormula.vue';
import EvalLevels from '../components/EvalLevels.vue';
import LevelSample from '../components/LevelSample.vue';
import Modal from '../components/Modal.vue';
import { LEVELS, LEVEL_ORDER, type LevelKey } from '../levels';
import { useExperiments } from '../live';

const { state } = useExperiments();
const nTasks = ref<number | null>(null);
const nConfigs = ref<number | null>(null);
onMounted(async () => {
  try { [nTasks.value, nConfigs.value] = [(await api.tasks()).length, (await api.configs()).length]; } catch { /* the status strip just stays hidden */ }
});

// Each level opens a fixed sample of its result, so the page never depends on which experiments exist.
const shown = ref<LevelKey | null>(null);
const sampleBtn = (k: LevelKey) => `${LEVELS[k].where}`;

const steps = [
  { n: 1, title: 'Tasks', to: '/tasks', cta: 'Browse tasks', body: 'Each task has a pass/fail grader.' },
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
  <PageHeader title="Evaluate an agent: outcome, trajectory, components" caption="Run the same tasks under different setups. See what changed, why, and whether it is real or luck.">
    <RouterLink class="btn primary" to="/new">Start an experiment</RouterLink>
  </PageHeader>
  <div class="page-content">
  <div v-if="state.error" class="alert err">API unreachable ({{ state.error }}). Is <span class="mono">docker compose up</span> running?</div>

  <h2 class="section">How to Use</h2>
  <div class="steps">
    <div v-for="s in steps" :key="s.n" class="step card">
      <div class="step-head"><div class="num">{{ s.n }}</div><h3>{{ s.title }}</h3></div>
      <p>{{ s.body }}</p>
      <RouterLink class="btn small" :to="s.to">{{ s.cta }} →</RouterLink>
    </div>
  </div>

  <h2 class="section">What Gets Evaluated</h2>
  <div class="card"><EvalLevels @open="shown = $event" /></div>
  <div class="card flush">
    <table class="compact levels">
      <thead><tr><th>Level</th><th>Question</th><th>How it is measured</th><th>Example</th></tr></thead>
      <tbody>
        <tr v-for="k in LEVEL_ORDER" :key="k">
          <td class="nowrap"><span class="dot" :class="LEVELS[k].tone" /><b>{{ LEVELS[k].title }}</b></td><td>{{ LEVELS[k].question }}</td><td class="muted">{{ LEVELS[k].how }}</td>
          <td class="nowrap"><button class="linkbtn" :title="`Where it lives: ${sampleBtn(k)}`" @click="shown = k">{{ LEVELS[k].measured ? 'Result' : 'Sample' }} →</button></td>
        </tr>
      </tbody>
    </table>
  </div>

  <h2 class="section">An Experiment</h2>
  <div class="card">
    <DesignFormula :configs="3" :tasks="29" :trials="5" />
    <p class="hint" style="margin: 12px 0 0">Every task runs under every config, N times. Better or worse only when the interval and the paired test agree.</p>
  </div>

  <h2 class="section">Glossary</h2>
  <div class="grid4">
    <div v-for="g in glossary" :key="g.term" class="card" style="margin: 0"><h3>{{ g.term }}</h3><p class="hint" style="margin: 0">{{ g.text }}</p></div>
  </div>
  </div>

  <Modal v-if="shown" :title="`${LEVELS[shown].title}: ${LEVELS[shown].measured ? 'real result' : 'sample'}`" :subtitle="`${LEVELS[shown].measured ? 'Measured on a fixed set of labelled cases.' : 'Example numbers, not from a real experiment.'} Where it lives: ${LEVELS[shown].where}.`" wide @close="shown = null">
    <LevelSample :level="shown" />
  </Modal>
</template>

<style scoped>
.linkbtn { border: 0; background: none; padding: 0; font: inherit; color: var(--primary); cursor: pointer; }
.linkbtn:hover { text-decoration: underline; }
.step-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.step-head .num { margin-bottom: 0; flex: none; }
.step-head h3 { margin: 0; }
.levels td { height: 52px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 8px; background: var(--line-input); }
.dot.out { background: var(--primary); } .dot.traj { background: #7a5af8; } .dot.comp { background: var(--good); }
</style>
