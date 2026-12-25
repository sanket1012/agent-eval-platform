<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '../api';
import PageHeader from '../components/PageHeader.vue';
import DesignFormula from '../components/DesignFormula.vue';
import { graderCounts, harnessName, modelParts, settingChips, usd } from '../format';
import { useTaskFilter } from '../taskFilter';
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

const { search, category, grader, shown, cats, graderTypes, countAll } = useTaskFilter(tasks);
const taskCount = computed(() => (taskMode.value === 'all' ? tasks.value.length : pickedTasks.value.length));
const totalTrials = computed(() => taskCount.value * picked.value.length * n.value);
const problems = computed(() => {
  const p: string[] = [];
  if (picked.value.length < 2) p.push('Pick at least two configs.');
  if (n.value < 3) p.push('N below 3 says little about noise.');
  if (taskMode.value === 'some' && pickedTasks.value.length < 10) p.push('Under 10 tasks: intervals are unreliable.');
  return p;
});

onMounted(async () => {
  [configs.value, tasks.value] = await Promise.all([api.configs(), api.tasks()]);
});
const allPicked = computed(() => configs.value.length > 0 && picked.value.length === configs.value.length);
const somePicked = computed(() => picked.value.length > 0);
const toggleAll = (on: boolean) => { picked.value = on ? configs.value.map((c) => c.hash) : []; };
const toggle = (h: string) => { picked.value = picked.value.includes(h) ? picked.value.filter((x) => x !== h) : [...picked.value, h]; };
// The header checkbox acts on the tasks currently shown, so filtering and then ticking it picks "all tasks in this category" (or with this grader).
const shownIds = computed(() => shown.value.map((t) => t.id));
const allShownPicked = computed(() => shownIds.value.length > 0 && shownIds.value.every((i) => pickedTasks.value.includes(i)));
const someShownPicked = computed(() => shownIds.value.some((i) => pickedTasks.value.includes(i)));
function toggleShown(on: boolean) {
  pickedTasks.value = on ? [...new Set([...pickedTasks.value, ...shownIds.value])] : pickedTasks.value.filter((i) => !shownIds.value.includes(i));
}
const toggleTask = (id: string) => { pickedTasks.value = pickedTasks.value.includes(id) ? pickedTasks.value.filter((x) => x !== id) : [...pickedTasks.value, id]; };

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
  <PageHeader title="New experiment" caption="Cost updates as you choose." />
  <div class="page-content">
  <div class="grid2" style="grid-template-columns: minmax(0, 3fr) minmax(300px, 1fr); align-items: start">
    <div>
      <div class="card">
        <label class="field"><span>Title</span><input v-model="name" type="text" placeholder="Short and specific, e.g. Memory on vs off (Hermes, Haiku)" /></label>
        <label class="field"><span>Hypothesis</span>
          <textarea v-model="hypothesis" placeholder="What do you expect, and why? Written before seeing results." />
          <div class="hint">Write it before running.</div></label>
        <div class="grid2">
          <label class="field"><span>Trials per task per config (N)</span><input v-model.number="n" type="number" min="1" max="100" />
            <div class="hint">Repeats measure noise. Default 5.</div></label>
          <label class="field"><span>Max attempts per trial</span><input v-model.number="maxAttempts" type="number" min="1" max="10" />
            <div class="hint">Infra errors only.</div></label>
        </div>
      </div>
      <div class="card flush">
        <div class="card-head"><h2>1 · Configs <span class="muted" style="font-weight: 400">({{ picked.length }} selected, pick at least two)</span></h2>
          <RouterLink to="/configs">New config</RouterLink></div>
        <div>
          <table class="compact">
            <thead><tr>
              <th style="width: 32px"><input type="checkbox" :checked="allPicked" :indeterminate.prop="somePicked && !allPicked" :disabled="!configs.length" aria-label="Select all configs" @change="toggleAll(($event.target as HTMLInputElement).checked)" /></th>
              <th>Config</th><th>Harness</th><th>Model</th><th>Memory</th><th>Skills</th><th class="num">Temp.</th><th>Other</th>
            </tr></thead>
            <tbody>
              <tr v-for="c in configs" :key="c.hash" class="click" :class="{ picked: picked.includes(c.hash) }" @click="toggle(c.hash)">
                <td @click.stop><input v-model="picked" type="checkbox" :value="c.hash" :aria-label="`Select ${c.name}`" /></td>
                <td class="nowrap"><b>{{ c.name }}</b> <span class="muted">v{{ c.version }}</span></td>
                <td class="nowrap">{{ harnessName(c.spec.harness) }}</td>
                <td><span class="mono nowrap">{{ modelParts(c.spec.model).name }}</span><div class="hint">{{ modelParts(c.spec.model).provider }}</div></td>
                <td><span class="chip" :class="`t-${settingChips(c.spec.settings).memory.tone}`">{{ settingChips(c.spec.settings).memory.text }}</span></td>
                <td><span class="chip" :class="`t-${settingChips(c.spec.settings).skills.tone}`">{{ settingChips(c.spec.settings).skills.text }}</span></td>
                <td class="num">{{ settingChips(c.spec.settings).temperature }}</td>
                <td><span v-for="o in settingChips(c.spec.settings).other" :key="o.key" class="chip">{{ o.text }}</span><span v-if="!settingChips(c.spec.settings).other.length" class="muted">–</span></td>
              </tr>
              <tr v-if="!configs.length"><td colspan="8" class="muted" style="padding: 20px">No configs yet.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="card flush">
        <div class="card-head"><h2>2 · Tasks <span class="muted" style="font-weight: 400">({{ taskMode === 'all' ? `all ${tasks.length}` : `${pickedTasks.length} selected` }})</span></h2>
          <span class="spacer" />
          <button v-if="taskMode === 'some' && pickedTasks.length" class="btn small" @click="pickedTasks = []">Clear selection</button>
          <div class="seg">
            <button :class="{ on: taskMode === 'all' }" @click="taskMode = 'all'">All ({{ tasks.length }})</button>
            <button :class="{ on: taskMode === 'some' }" @click="taskMode = 'some'">Choose…</button>
          </div></div>
        <div v-if="taskMode === 'some'">
          <div class="row" style="padding: 0 24px 12px">
            <label class="inline-select">Search<input v-model="search" type="text" placeholder="name or description" style="width: 190px" /></label>
            <label class="inline-select">Category<select v-model="category"><option value="">All ({{ countAll('category') }})</option><option v-for="[c, n] in cats" :key="c" :value="c">{{ c }} ({{ n }})</option></select></label>
            <label class="inline-select">Grader<select v-model="grader"><option value="">All ({{ countAll('grader') }})</option><option v-for="[g, n] in graderTypes" :key="g" :value="g">{{ g }} ({{ n }})</option></select></label>
            <span class="spacer" /><span class="muted">{{ shown.length }} shown</span>
          </div>
          <div class="pick-scroll">
            <table class="compact">
              <thead><tr>
                <th style="width: 32px"><input type="checkbox" :checked="allShownPicked" :indeterminate.prop="someShownPicked && !allShownPicked" :disabled="!shown.length" aria-label="Select all shown tasks" @change="toggleShown(($event.target as HTMLInputElement).checked)" /></th>
                <th>Task</th><th>Category</th><th>Graders</th><th>Description</th>
              </tr></thead>
              <tbody>
                <tr v-for="t in shown" :key="t.id" class="click" :class="{ picked: pickedTasks.includes(t.id) }" @click="toggleTask(t.id)">
                  <td @click.stop><input v-model="pickedTasks" type="checkbox" :value="t.id" :aria-label="`Select ${t.id}`" /></td>
                  <td class="nowrap"><b>{{ t.id }}</b><div v-if="t.n_phases || t.n_tools" style="margin-top: 3px"><span v-if="t.n_phases" class="chip">{{ t.n_phases }} phases</span><span v-if="t.n_tools" class="chip b-good">{{ t.n_tools }} mock {{ t.n_tools === 1 ? 'tool' : 'tools' }}</span></div></td>
                  <td class="nowrap">{{ t.category }}</td>
                  <td><span v-for="[g, n] in graderCounts(t.graders)" :key="g" class="chip" :class="{ 'b-warn': g === 'llm_judge' }">{{ g }}<template v-if="n > 1"> × {{ n }}</template></span></td>
                  <td class="muted"><div class="desc" :title="t.description">{{ t.description }}</div></td>
                </tr>
                <tr v-if="!shown.length"><td colspan="5" class="muted" style="padding: 20px">No tasks match.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div v-else class="muted" style="padding: 0 24px 20px">Every task runs, across {{ new Set(tasks.map((t) => t.category)).size }} categories. Choose… to pick a subset by name, category or grader.</div>
      </div>
    </div>

    <div style="position: sticky; top: 92px">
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
        <details v-if="est" style="margin-top: 8px"><summary>Formula</summary><div class="hint">{{ est.formula }}</div></details>
      </div>
      <div v-if="submitErr" class="alert err">{{ submitErr }}</div>
      <button class="btn primary" :disabled="!canLaunch" @click="launch">{{ busy ? 'Launching…' : 'Launch experiment' }}</button>
    </div>
  </div>
  </div>
</template>

<style scoped>
/* Long task lists scroll inside the card with the header row pinned, so the Plan panel stays in view. */
.pick-scroll { max-height: 440px; overflow: auto; border-top: 1px solid var(--line); }
.pick-scroll thead th { position: sticky; top: 0; z-index: 1; }
.desc { min-width: 200px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
</style>
