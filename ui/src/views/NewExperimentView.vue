<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '../api';
import DesignFormula from '../components/DesignFormula.vue';
import { harnessName, modelParts, settingChips, usd } from '../format';
import type { ConfigVersion, Estimate, TaskRow } from '../types';

const router = useRouter();
const configs = ref<ConfigVersion[]>([]);
const tasks = ref<TaskRow[]>([]);
const name = ref('');
const hypothesis = ref('');
const n = ref(5);
const maxAttempts = ref(3);
const picked = ref<string[]>([]);
const taskMode = ref<'all' | 'some'>('all');
const pickedTasks = ref<string[]>([]);
const est = ref<Estimate | null>(null);
const estErr = ref('');
const submitErr = ref('');
const busy = ref(false);

const categories = computed(() => [...new Set(tasks.value.map((t) => t.category))].sort());
const tasksIn = (c: string) => tasks.value.filter((t) => t.category === c);
const taskCount = computed(() => (taskMode.value === 'all' ? tasks.value.length : pickedTasks.value.length));
const totalTrials = computed(() => taskCount.value * picked.value.length * n.value);
const problems = computed(() => {
  const p: string[] = [];
  if (picked.value.length < 2) p.push('Pick at least two configs: an experiment is a comparison.');
  if (n.value < 3) p.push('N below 3 leaves almost no information about run-to-run noise.');
  if (taskMode.value === 'some' && pickedTasks.value.length < 10) p.push('Fewer than 10 tasks gives unreliable intervals; most of the uncertainty comes from which tasks were sampled.');
  return p;
});

onMounted(async () => {
  [configs.value, tasks.value] = await Promise.all([api.configs(), api.tasks()]);
});
function toggleCategory(c: string, on: boolean) {
  const ids = tasksIn(c).map((t) => t.id);
  pickedTasks.value = on ? [...new Set([...pickedTasks.value, ...ids])] : pickedTasks.value.filter((i) => !ids.includes(i));
}

let t: ReturnType<typeof setTimeout>;
watch([picked, n, taskMode, pickedTasks], () => {
  clearTimeout(t);
  est.value = null;
  estErr.value = '';
  if (!picked.value.length || !taskCount.value) return;
  t = setTimeout(async () => {
    try { est.value = await api.estimate({ configs: picked.value, tasks: taskMode.value === 'all' ? 'all' : pickedTasks.value, n_trials: n.value }); }
    catch (e) { estErr.value = (e as Error).message; }
  }, 250);
}, { deep: true });

async function launch() {
  busy.value = true; submitErr.value = '';
  try {
    const r = await api.createExperiment({
      name: name.value.trim(), hypothesis: hypothesis.value.trim() || undefined, n_trials: n.value, max_attempts: maxAttempts.value,
      configs: picked.value, tasks: taskMode.value === 'all' ? 'all' : pickedTasks.value,
    });
    router.push({ path: `/experiments/${r.id}`, query: { launched: '1' } });
  } catch (e) { submitErr.value = (e as Error).message; } finally { busy.value = false; }
}
const canLaunch = computed(() => name.value.trim() && picked.value.length >= 1 && taskCount.value >= 1 && !busy.value);
</script>

<template>
  <div class="page-head"><div><h1>New experiment</h1><p class="sub">State the hypothesis first, then choose what to compare. Estimated cost updates as you choose.</p></div></div>
  <div class="grid2" style="align-items: start">
    <div>
      <div class="card">
        <label class="field"><span>Title</span><input v-model="name" type="text" placeholder="Short and specific, e.g. Memory on vs off (Hermes, Haiku)" />
          <div class="hint">The experiment is numbered automatically (EXP-001, EXP-002, …); the title says what it is about.</div></label>
        <label class="field"><span>Hypothesis</span>
          <textarea v-model="hypothesis" placeholder="What do you expect, and why? Written before seeing results." />
          <div class="hint">Stated up front so the result can be judged against it, not rationalised after.</div></label>
        <div class="grid2">
          <label class="field"><span>Trials per task per config (N)</span><input v-model.number="n" type="number" min="1" max="100" />
            <div class="hint">Repeats measure run-to-run noise. 5 is the pilot-derived default.</div></label>
          <label class="field"><span>Max attempts per trial</span><input v-model.number="maxAttempts" type="number" min="1" max="10" />
            <div class="hint">Retries for infrastructure failures only.</div></label>
        </div>
      </div>
      <div class="card">
        <h2>1 · Configs <span class="muted" style="font-weight: 400">({{ picked.length }} selected, pick at least two)</span></h2>
        <label v-for="c in configs" :key="c.hash" style="display: flex; gap: 8px; padding: 5px 0; align-items: flex-start">
          <input v-model="picked" type="checkbox" :value="c.hash" style="margin-top: 4px" />
          <span><b>{{ c.name }}</b><span class="muted"> @v{{ c.version }}</span><br />
            <span class="chip">{{ harnessName(c.spec.harness) }}</span><span class="chip">{{ modelParts(c.spec.model).name }}</span>
            <span class="chip" :class="`t-${settingChips(c.spec.settings).memory.tone}`">memory {{ settingChips(c.spec.settings).memory.text.toLowerCase() }}</span>
            <span class="chip" :class="`t-${settingChips(c.spec.settings).skills.tone}`">skills {{ settingChips(c.spec.settings).skills.text.toLowerCase() }}</span>
            <span class="chip">temp {{ settingChips(c.spec.settings).temperature }}</span>
            <span v-for="o in settingChips(c.spec.settings).other" :key="o.key" class="chip">{{ o.text }}</span></span>
        </label>
        <div v-if="!configs.length" class="muted">No configs yet.</div>
        <div class="hint" style="margin-top: 8px">Need another? <RouterLink to="/configs">Create a config</RouterLink>.</div>
      </div>
      <div class="card">
        <h2>2 · Tasks</h2>
        <div class="seg" style="margin-bottom: 10px">
          <button :class="{ on: taskMode === 'all' }" @click="taskMode = 'all'">All ({{ tasks.length }})</button>
          <button :class="{ on: taskMode === 'some' }" @click="taskMode = 'some'">Choose…</button>
        </div>
        <div v-if="taskMode === 'some'">
          <div v-for="c in categories" :key="c" style="margin-bottom: 8px">
            <label><input type="checkbox" :checked="tasksIn(c).every((t) => pickedTasks.includes(t.id))" @change="toggleCategory(c, ($event.target as HTMLInputElement).checked)" /> <b>{{ c }}</b> <span class="muted">({{ tasksIn(c).length }})</span></label>
            <div style="margin-left: 22px"><label v-for="t in tasksIn(c)" :key="t.id" style="display: inline-block; margin-right: 14px"><input v-model="pickedTasks" type="checkbox" :value="t.id" /> {{ t.id }}</label></div>
          </div>
        </div>
      </div>
    </div>

    <div style="position: sticky; top: 12px">
      <div class="card">
        <h2>Plan</h2>
        <DesignFormula :configs="picked.length" :tasks="taskCount" :trials="n" style="margin-bottom: 12px" />
        <div class="grid3" style="margin-bottom: 8px">
          <div><div class="kpi">{{ est ? usd(est.est_cost_usd) : '–' }}</div><small class="muted">est. cost</small></div>
          <div><div class="kpi">{{ est ? Math.max(1, Math.round(est.est_wall_minutes)) : '–' }}<small> min</small></div><small class="muted">est. time (parallelism {{ est?.concurrency ?? 4 }})</small></div>
          <div><div class="kpi">{{ totalTrials || '–' }}</div><small class="muted">trials to run</small></div>
        </div>
        <div v-if="estErr" class="alert err">{{ estErr }}</div>
        <div v-for="p in problems" :key="p" class="alert warn">{{ p }}</div>
        <table v-if="est">
          <thead><tr><th>Config</th><th class="num">$ / trial</th><th class="num">Est.</th></tr></thead>
          <tbody>
            <tr v-for="r in est.per_config" :key="r.config_hash"><td>{{ r.label }}<div class="hint">{{ r.basis }}</div></td><td class="num">{{ usd(r.cost_per_trial) }}</td><td class="num">{{ usd(r.est_cost) }}</td></tr>
            <tr><td class="muted">LLM-judge overhead</td><td /><td class="num">{{ usd(est.judge_overhead_usd) }}</td></tr>
          </tbody>
        </table>
        <details v-if="est" style="margin-top: 8px"><summary>How the estimate is computed</summary><div class="hint">{{ est.formula }}. Per-trial cost comes from past trials of the same config; the basis column says when it is a guess.</div></details>
      </div>
      <div v-if="submitErr" class="alert err">{{ submitErr }}</div>
      <button class="btn primary" :disabled="!canLaunch" @click="launch">{{ busy ? 'Launching…' : 'Launch experiment' }}</button>
    </div>
  </div>
</template>
