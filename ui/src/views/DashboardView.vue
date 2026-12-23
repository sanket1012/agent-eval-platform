<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import DesignFormula from '../components/DesignFormula.vue';
import KpiTile from '../components/KpiTile.vue';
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
const finishedRows = computed(() => [...completed.value, ...cancelled.value].sort((a, b) => b.seq - a.seq));
</script>

<template>
  <div class="page-head">
    <div><h1>Dashboard</h1><p class="sub">What is running, what has finished, and what needs attention. Updates every few seconds<span v-if="updated"> · last update {{ updated }}</span>.</p></div>
    <RouterLink class="btn primary" to="/new">New experiment</RouterLink>
  </div>
  <div v-if="state.error" class="alert err">Cannot reach the API: {{ state.error }}</div>

  <div class="tiles">
    <KpiTile label="Experiments" :value="state.rows.length" :sub="`${inProgress.length} in progress · ${completed.length} completed`" to="/experiments" />
    <KpiTile label="Trials finished" :value="totals.finished" :sub="`of ${totals.trials} created`" tone="good" />
    <KpiTile label="Running / queued" :value="`${totals.running} / ${totals.pending}`" :sub="totals.running ? 'workers are busy' : totals.pending ? 'waiting for a worker' : 'idle'" :tone="totals.pending && !totals.running ? 'warn' : undefined" />
    <KpiTile label="Infra errors" :value="totals.errors" :sub="totals.errors ? 'excluded from scores' : 'none'" :tone="totals.errors ? 'bad' : undefined" />
    <KpiTile label="Total spend" :value="usd(totals.cost)" sub="agents + judge, all experiments" />
  </div>

  <h2 class="section">In progress <span class="count">{{ inProgress.length }}</span></h2>
  <div v-if="!inProgress.length" class="card empty">
    <b>Nothing is running.</b>
    <span class="muted"> Launch an experiment and it will appear here with live progress.</span>
    <div style="margin-top: 10px"><RouterLink class="btn small primary" to="/new">New experiment</RouterLink></div>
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
    <div v-if="stalled(r)" class="alert warn" style="margin: 10px 0 0">No trial has started after a minute. Check that the worker is up: <span class="mono">docker compose ps</span>.</div>
  </div>

  <h2 class="section">Finished <span class="count">{{ finishedRows.length }}</span></h2>
  <div class="card" style="padding: 0; overflow-x: auto">
    <table>
      <thead><tr><th>Experiment</th><th>Design (configs × tasks × trials)</th><th class="num">Trials</th><th class="num">Infra errors</th><th class="num">Spend</th><th>State</th><th /></tr></thead>
      <tbody>
        <tr v-for="r in finishedRows" :key="r.id">
          <td><RouterLink :to="`/experiments/${r.id}`"><b>{{ expCode(r.seq) }}</b></RouterLink> <span class="muted">{{ r.name }}</span><div class="hint">{{ dt(r.created_at) }}</div></td>
          <td class="nowrap">{{ r.n_configs }} × {{ r.n_tasks }} × {{ r.n_trials }}</td>
          <td class="num">{{ r.finished }}</td><td class="num" :class="{ bad: r.errors > 0 }">{{ r.errors }}</td><td class="num">{{ usd(r.cost_usd) }}</td>
          <td><span class="badge" :class="expState(r).cls">{{ expState(r).label }}</span></td>
          <td><RouterLink class="btn small" :to="`/experiments/${r.id}?tab=compare`">View results</RouterLink></td>
        </tr>
        <tr v-if="state.loaded && !finishedRows.length"><td colspan="7" class="muted" style="padding: 20px">No finished experiments yet.</td></tr>
      </tbody>
    </table>
  </div>

  <template v-if="withErrors.length">
    <h2 class="section">Needs attention</h2>
    <div class="alert warn">
      <div v-for="r in withErrors" :key="r.id"><RouterLink :to="`/experiments/${r.id}?tab=trials`"><b>{{ expCode(r.seq) }}</b></RouterLink>: {{ r.errors }} trial(s) hit infrastructure errors (provider outage, crash, …). They are excluded from scores; check that no config lost many more than another.</div>
    </div>
  </template>
</template>
