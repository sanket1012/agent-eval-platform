<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import { api } from '../api';
import DesignFormula from '../components/DesignFormula.vue';
import EvalLevels from '../components/EvalLevels.vue';
import { expCode, expState } from '../format';
import { useExperiments } from '../live';

const { state } = useExperiments();
const nTasks = ref<number | null>(null);
const nConfigs = ref<number | null>(null);
onMounted(async () => {
  try { [nTasks.value, nConfigs.value] = [(await api.tasks()).length, (await api.configs()).length]; } catch { /* the status strip just stays hidden */ }
});

// The level cards open the matching tab of the newest finished experiment (the tool-use one: the newest that has mock tools).
const done = computed(() => state.rows.filter((r) => expState(r).key === 'completed'));
const latest = computed(() => done.value[0]);
const withTools = computed(() => done.value.find((r) => r.has_tools));
const at = (tab: string, row = latest.value) => (row ? { path: `/experiments/${row.id}`, query: { tab } } : { path: '/experiments' });
const links = computed(() => ({
  outcome: at('compare'), component: at('diagnosis'), trajectory: at('tools', withTools.value), cost: at('cost'), reliability: at('results'),
}));
const levels = computed(() => [
  { level: 'Task outcome', q: 'Did it solve the task?', how: 'Checks and a judge grade each trial. Pass rate, paired change, interval, verdict.', tab: 'Compare', to: at('compare'), c: 'out' },
  { level: 'Trajectory', q: 'Did it use its tools the right way?', how: 'Mock tools: right tool, right arguments, right order, no extra calls. Descriptive, no verdict.', tab: 'Tool use', to: at('tools', withTools.value), c: 'traj', code: withTools.value ? expCode(withTools.value.seq) : '' },
  { level: 'Component', q: 'Which part of the agent matters?', how: 'Switch one part (memory, skills, harness, model), keep the rest. Failure cause per task.', tab: 'Compare, Diagnosis', to: at('diagnosis'), c: 'comp' },
  { level: 'Efficiency', q: 'At what cost?', how: 'Tokens, cost, time, steps. Never merged into the quality score.', tab: 'Cost & speed', to: at('cost'), c: '' },
  { level: 'Reliability', q: 'Is it stable?', how: 'N trials of every task. Noise, and tasks that always, sometimes or never pass.', tab: 'Results', to: at('results'), c: '' },
  { level: 'The evaluator', q: 'Can the grader be trusted?', how: 'Judge against labelled cases: agreement, κ, precision, recall.', tab: 'README', to: null, c: '' },
]);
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

  <h2 class="section">How to use</h2>
  <div class="steps">
    <div v-for="s in steps" :key="s.n" class="step card">
      <div class="step-head"><div class="num">{{ s.n }}</div><h3>{{ s.title }}</h3></div>
      <p>{{ s.body }}</p>
      <RouterLink class="btn small" :to="s.to">{{ s.cta }} →</RouterLink>
    </div>
  </div>

  <h2 class="section">What gets evaluated</h2>
  <div class="card"><EvalLevels :links="links" /></div>
  <div class="card flush">
    <table class="compact levels">
      <thead><tr><th>Level</th><th>Question</th><th>How it is measured</th><th>See</th></tr></thead>
      <tbody>
        <tr v-for="l in levels" :key="l.level">
          <td class="nowrap"><span class="dot" :class="l.c" /><b>{{ l.level }}</b></td><td>{{ l.q }}</td><td class="muted">{{ l.how }}</td>
          <td class="nowrap"><RouterLink v-if="l.to" :to="l.to" :title="l.code ? `Opens ${l.code}` : ''">{{ l.tab }} →</RouterLink><span v-else class="muted">{{ l.tab }}</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <h2 class="section">An experiment</h2>
  <div class="card">
    <DesignFormula :configs="3" :tasks="29" :trials="5" />
    <p class="hint" style="margin: 12px 0 0">Every task runs under every config, N times. Better or worse only when the interval and the paired test agree.</p>
  </div>

  <h2 class="section">Glossary</h2>
  <div class="grid4">
    <div v-for="g in glossary" :key="g.term" class="card" style="margin: 0"><h3>{{ g.term }}</h3><p class="hint" style="margin: 0">{{ g.text }}</p></div>
  </div>
  </div>
</template>

<style scoped>
.step-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.step-head .num { margin-bottom: 0; flex: none; }
.step-head h3 { margin: 0; }
.levels td { height: 52px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 8px; background: var(--line-input); }
.dot.out { background: var(--primary); } .dot.traj { background: #7a5af8; } .dot.comp { background: var(--good); }
</style>
