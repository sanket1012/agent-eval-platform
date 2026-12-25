<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import PageHeader from '../components/PageHeader.vue';
import DesignFormula from '../components/DesignFormula.vue';
import { graderCounts, harnessName, modelParts, settingChips, usd } from '../format';
import { useTaskFilter } from '../taskFilter';
import type { ConfigVersion, Estimate, TaskRow } from '../types';

const router = useRouter();
const route = useRoute();
// Same tab pattern as the experiment page; the Plan panel on the right stays visible on every tab.
type Tab = 'setup' | 'configs' | 'tasks';
const tab = ref<Tab>(['setup', 'configs', 'tasks'].includes(String(route.query.tab)) ? (route.query.tab as Tab) : 'setup');
watch(tab, (t) => router.replace({ query: { ...route.query, tab: t } }));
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
// The table is always shown. Until the user changes anything every task is ticked ("all" mode); any edit that
// leaves fewer than all ticked switches to an explicit list, and ticking everything again switches back to "all".
const current = computed(() => (taskMode.value === 'all' ? tasks.value.map((t) => t.id) : pickedTasks.value));
function setTasks(ids: string[]) {
  pickedTasks.value = ids;
  taskMode.value = ids.length === tasks.value.length ? 'all' : 'some';
}
// The header checkbox acts on the tasks currently shown, so filtering and then ticking it picks "all tasks in this category" (or with this grader).
const shownIds = computed(() => shown.value.map((t) => t.id));
const allShownPicked = computed(() => shownIds.value.length > 0 && shownIds.value.every((i) => current.value.includes(i)));
const someShownPicked = computed(() => shownIds.value.some((i) => current.value.includes(i)));
function toggleShown(on: boolean) {
  setTasks(on ? [...new Set([...current.value, ...shownIds.value])] : current.value.filter((i) => !shownIds.value.includes(i)));
}
const toggleTask = (id: string) => setTasks(current.value.includes(id) ? current.value.filter((x) => x !== id) : [...current.value, id]);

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
  <div class="grid2" style="grid-template-columns: minmax(0, 1fr) 380px; align-items: start">
    <div>
      <div class="tabs">
        <button :class="{ on: tab === 'setup' }" @click="tab = 'setup'">Setup</button>
        <button :class="{ on: tab === 'configs' }" @click="tab = 'configs'">Configs <span class="muted">({{ picked.length }})</span></button>
        <button :class="{ on: tab === 'tasks' }" @click="tab = 'tasks'">Tasks <span class="muted">({{ taskCount }})</span></button>
      </div>
      <div v-if="tab === 'setup'" class="card">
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
      <div v-if="tab === 'configs'" class="card flush">
        <div class="card-head"><h2>Configs <span class="muted" style="font-weight: 400">({{ picked.length }} selected, pick at least two)</span></h2></div>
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
      <div v-if="tab === 'tasks'" class="card flush">
        <div class="card-head"><h2>Tasks <span class="muted" style="font-weight: 400">({{ taskMode === 'all' ? `all ${tasks.length}` : `${pickedTasks.length} of ${tasks.length} selected` }})</span></h2>
          <span class="spacer" />
          <button class="btn small" :disabled="taskMode === 'all'" @click="setTasks(tasks.map((t) => t.id))">Select all</button>
          <button class="btn small" :disabled="!current.length" @click="setTasks([])">Clear selection</button>
        </div>
        <div>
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
                <tr v-for="t in shown" :key="t.id" class="click" :class="{ picked: current.includes(t.id) }" @click="toggleTask(t.id)">
                  <td @click.stop><input type="checkbox" :checked="current.includes(t.id)" @change="toggleTask(t.id)" :aria-label="`Select ${t.id}`" /></td>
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
      </div>
    </div>

    <div style="position: sticky; top: 92px">
      <div class="card plan">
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
.pick-scroll { max-height: 560px; overflow: auto; border-top: 1px solid var(--line); }
.pick-scroll thead th { position: sticky; top: 0; z-index: 1; }
/* The Plan panel is a reference readout, so it is set smaller than the form beside it. */
.plan { font-size: 13px; }
.plan h2 { font-size: 15px; }
.plan .kpi { font-size: 16px; }
.plan .kpi small { font-size: 11px; }
.plan small.muted { font-size: 11px; }
.plan :deep(.formula) { gap: 6px; flex-wrap: nowrap; }
.plan :deep(.formula .term) { padding: 4px 8px; min-width: 0; }
.plan :deep(.formula .term b) { font-size: 15px; }
.plan :deep(.formula .term span) { font-size: 11px; }
.plan :deep(.formula i) { font-size: 13px; }
.plan .alert { padding: 8px 12px; font-size: 12px; }
.plan table { font-size: 12px; }
.plan td, .plan th { padding-left: 6px; padding-right: 6px; }
.plan td:first-child { min-width: 130px; }
.plan .hint, .plan summary { font-size: 11px; }
.desc { min-width: 200px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
</style>
