<script setup lang="ts">
/**
 * The three success numbers of each config with their numerators, denominators and evaluated task counts. Agent success leaves out
 * trials the infrastructure never let finish; end-to-end success keeps them as failures; the infrastructure failure rate is their share.
 * Retried attempts are shown apart: one trial is one trial however many attempts it took.
 */
import { computed } from 'vue';
import ForestPlot from './ForestPlot.vue';
import { ciText, pct } from '../format';
import type { Analysis, SuccessRate } from '../types';

const props = defineProps<{ analysis: Analysis }>();
const board = computed(() => props.analysis.leaderboard);
const frac = (r: SuccessRate) => (r.den ? `${r.num} / ${r.den} trials · ${r.n_tasks} task${r.n_tasks === 1 ? '' : 's'}` : 'no trials');
const system = computed(() => board.value.filter((l) => l.system_pass_rate).map((l) => ({ label: l.label, ...l.system_pass_rate!, note: `${l.success.n_finalized} finalized trials` })));
const cats = (l: (typeof board.value)[number]) => Object.entries(l.success.errors_by_category).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ');
</script>

<template>
  <div class="card flush">
    <div class="card-head"><h2>Success metrics</h2><span class="hint">Each is a rate per task first, then the average over tasks (every task counts once). Pending, running and cancelled trials are in none of them.</span></div>
    <table>
      <thead><tr><th>Metric</th><th v-for="l in board" :key="l.config_hash" class="num">{{ l.label }}</th><th>Definition</th></tr></thead>
      <tbody>
        <tr>
          <td><b>Agent success</b></td>
          <td v-for="l in board" :key="l.config_hash" class="num"><b>{{ pct(l.success.agent.rate, 1) }}</b><div class="hint">{{ frac(l.success.agent) }}</div></td>
          <td class="muted">passed ÷ <b>scored</b> trials. Infrastructure failures are left out.</td>
        </tr>
        <tr>
          <td><b>End-to-end success</b></td>
          <td v-for="l in board" :key="l.config_hash" class="num"><b>{{ pct(l.success.system.rate, 1) }}</b><div class="hint">{{ frac(l.success.system) }}</div></td>
          <td class="muted">passed ÷ all <b>finalized</b> trials. An infrastructure failure that survived every retry counts as not successful.</td>
        </tr>
        <tr>
          <td><b>Infrastructure failure rate</b></td>
          <td v-for="l in board" :key="l.config_hash" class="num" :class="{ bad: l.success.n_infra_failed > 0 }"><b>{{ pct(l.success.infra.rate, 1) }}</b><div class="hint">{{ frac(l.success.infra) }}</div><div v-if="cats(l)" class="hint">{{ cats(l) }}</div></td>
          <td class="muted">infrastructure failures ÷ finalized trials. By who failed: provider, judge or platform.</td>
        </tr>
        <tr>
          <td><b>Trials and attempts</b></td>
          <td v-for="l in board" :key="l.config_hash" class="num">{{ l.success.n_finalized }} trials<div class="hint">{{ l.success.attempts.total }} attempts · {{ l.success.attempts.retried_trials }} retried<template v-if="l.success.n_open"> · {{ l.success.n_open }} unfinished</template></div></td>
          <td class="muted">A retry is another attempt of the same trial, not another trial.</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div v-if="system.length" class="card"><h2>End-to-end success by config <span class="muted" style="font-weight: 400">(95% interval over tasks)</span></h2>
    <ForestPlot :rows="system" :domain="[0, 1]" :format="(n: number) => (n * 100).toFixed(0) + '%'" :label-width="210" />
    <div class="hint">{{ board.map((l) => `${l.label}: ${ciText(l.system_pass_rate)}`).join(' · ') }}</div></div>
</template>
