<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import DesignFormula from '../components/DesignFormula.vue';
import PageHeader from '../components/PageHeader.vue';
import KpiTile from '../components/KpiTile.vue';
import SortTh from '../components/SortTh.vue';
import { useSort } from '../sort';
import ProgressBar from '../components/ProgressBar.vue';
import { dt, etaMinutes, expCode, expState, usd } from '../format';
import { useExperiments } from '../live';
import type { ExperimentRow } from '../types';

const { state, inProgress, completed, cancelled, totals } = useExperiments();
const updated = computed(() => state.updated?.toLocaleTimeString() ?? '');
const eta = (r: ExperimentRow) => { const m = etaMinutes(r); return m == null ? '' : m < 1 ? 'under a minute left' : `about ${Math.round(m)} min left`; };
/** Queued trials but none ever started: almost always "the worker container is not running". */
const stalled = (r: ExperimentRow) => expState(r).key === 'queued' && r.finished === 0 && Date.now() - new Date(r.created_at).getTime() > 60_000;
const withErrors = computed(() => state.rows.filter((r) => r.errors > 0));
const allFinished = computed(() => [...completed.value, ...cancelled.value].sort((a, b) => b.seq - a.seq));
const finSort = useSort(() => allFinished.value, {
  id: (r) => r.seq, design: (r) => r.trials, errors: (r) => r.errors, spend: (r) => r.cost_usd, state: (r) => expState(r).label,
});
const finishedRows = computed(() => finSort.sorted.value.slice(0, 10));
// Same tab pattern as the experiment page. Until the user picks one, open on In progress when something runs, else Finished.
type Tab = 'progress' | 'finished' | 'attention';
const route = useRoute();
const router = useRouter();
const picked = ref<Tab | null>(['progress', 'finished', 'attention'].includes(String(route.query.tab)) ? (route.query.tab as Tab) : null);
const tab = computed<Tab>(() => picked.value ?? (inProgress.value.length ? 'progress' : 'finished'));
const pick = (t: Tab) => { picked.value = t; };
watch(picked, (t) => { if (t) router.replace({ query: { ...route.query, tab: t } }); });
</script>

<template>
  <PageHeader title="Dashboard" :caption="updated ? `Live status · updated ${updated}` : 'Live status'"><RouterLink class="btn primary" to="/new">New experiment</RouterLink></PageHeader>
  <div class="page-content">
  <div v-if="state.error" class="alert err">Cannot reach the API: {{ state.error }}</div>

  <div class="grid5">
    <KpiTile label="Experiments" :value="state.rows.length" :sub="`${inProgress.length} in progress · ${completed.length} completed`" to="/experiments" tone="primary" icon="flask" />
    <KpiTile label="Trials finished" :value="totals.finished" :sub="`of ${totals.trials} created`" tone="success" icon="check" />
    <KpiTile label="Running / queued" :value="`${totals.running} / ${totals.pending}`" :sub="totals.running ? 'workers are busy' : totals.pending ? 'waiting for a worker' : 'idle'" tone="warning" icon="activity" />
    <KpiTile label="Infra errors" :value="totals.errors" :sub="totals.errors ? 'excluded from scores' : 'none'" :tone="totals.errors ? 'error' : 'success'" icon="alert" />
    <KpiTile label="Total spend" :value="usd(totals.cost)" sub="agents + judge, all experiments" tone="primary" icon="dollar" />
  </div>

  <div class="tabs" style="margin-top: 24px">
    <button :class="{ on: tab === 'progress' }" @click="pick('progress')">In progress <span class="muted">({{ inProgress.length }})</span></button>
    <button :class="{ on: tab === 'finished' }" @click="pick('finished')">Finished <span class="muted">({{ allFinished.length }})</span></button>
    <button :class="{ on: tab === 'attention' }" @click="pick('attention')">Needs attention <span class="muted">({{ withErrors.length }})</span></button>
  </div>

  <template v-if="tab === 'progress'">
  <div v-if="!inProgress.length" class="card empty">
    <b>Nothing running.</b>
  </div>
  <div v-for="r in inProgress" :key="r.id" class="card prog">
    <div class="row" style="justify-content: space-between; align-items: flex-start">
      <div>
        <RouterLink :to="`/experiments/${r.id}`"><b>{{ expCode(r.seq) }}</b> · {{ r.name }}</RouterLink>
        <div class="hint">started {{ dt(r.created_at) }}</div>
      </div>
      <span class="badge" :class="expState(r).cls">{{ expState(r).label }}</span>
    </div>
    <DesignFormula :configs="r.n_configs" :tasks="r.n_tasks" :trials="r.n_trials" compact style="margin: 10px 0" />
    <ProgressBar :done="r.finished - r.errors" :error="r.errors" :running="r.running" :total="r.trials" />
    <div class="row hint" style="margin-top: 4px">
      <span><b>{{ r.finished }}</b> / {{ r.trials }} trials finished</span><span>· {{ r.running }} running</span><span>· {{ r.pending }} queued</span>
      <span v-if="r.errors" class="bad">· {{ r.errors }} infra errors</span><span class="spacer" /><span>{{ eta(r) }}</span>
    </div>
    <div v-if="stalled(r)" class="alert warn" style="margin: 10px 0 0">No trial started after 1 min. Is the worker up? <span class="mono">docker compose ps</span></div>
  </div>
  </template>

  <template v-if="tab === 'finished'">
  <div class="card flush">
    <table>
      <thead><tr><SortTh :s="finSort.state" k="id">Experiment</SortTh><SortTh :s="finSort.state" k="design" title="configs × tasks × trials; sorts by total trials">Design</SortTh><SortTh :s="finSort.state" k="errors" class="num">Infra errors</SortTh><SortTh :s="finSort.state" k="spend" class="num">Spend</SortTh><SortTh :s="finSort.state" k="state">State</SortTh><th /></tr></thead>
      <tbody>
        <tr v-for="r in finishedRows" :key="r.id">
          <td><RouterLink :to="`/experiments/${r.id}`"><b>{{ expCode(r.seq) }}</b></RouterLink> <span class="muted">{{ r.name }}</span><div class="hint">{{ dt(r.created_at) }}</div></td>
          <td class="nowrap">{{ r.n_configs }} × {{ r.n_tasks }} × {{ r.n_trials }}</td>
          <td class="num" :class="{ bad: r.errors > 0 }">{{ r.errors }}</td><td class="num">{{ usd(r.cost_usd) }}</td>
          <td><span class="badge" :class="expState(r).cls">{{ expState(r).label }}</span></td>
          <td><RouterLink class="btn small" :to="`/experiments/${r.id}?tab=compare`">View results</RouterLink></td>
        </tr>
        <tr v-if="state.loaded && !finishedRows.length"><td colspan="6" class="muted" style="padding: 20px">None yet.</td></tr>
      </tbody>
    </table>
  </div>
  <div v-if="allFinished.length > finishedRows.length" class="row" style="margin-top: 8px"><span class="spacer" /><RouterLink to="/experiments">View all {{ allFinished.length }} →</RouterLink></div>
  </template>

  <template v-if="tab === 'attention'">
    <div v-if="!withErrors.length" class="card empty"><b>Nothing needs attention.</b></div>
    <div v-else class="alert action">
      <div v-for="r in withErrors" :key="r.id"><RouterLink :to="`/experiments/${r.id}?tab=trials`"><b>{{ expCode(r.seq) }}</b></RouterLink>: {{ r.errors }} infra error(s), excluded from scores.</div>
    </div>
  </template>
  </div>
</template>
