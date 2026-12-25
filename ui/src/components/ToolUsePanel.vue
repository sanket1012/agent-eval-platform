<script setup lang="ts">
/**
 * Tool-use quality of tool-trace tasks. Three separate things are shown side by side and never merged into one number:
 * outcome correctness (did the answer come out right), trajectory quality (how tools were used) and, on the Cost & speed tab, efficiency.
 */
import { computed } from 'vue';
import { pp } from '../format';
import IntervalBar from './IntervalBar.vue';
import MiniBar from './MiniBar.vue';
import { NA, rateText, TOOL_METRIC_INFO, TOOL_METRIC_KEYS } from '../toolUse';
import type { Analysis } from '../types';

const props = defineProps<{ analysis: Analysis; reference: string }>();
const board = computed(() => props.analysis.leaderboard);
const tasks = computed(() => props.analysis.tool_use?.tasks ?? []);
const cell = (m: { rate: number | null; mean_per_trial: number | null } | null | undefined, count: boolean) =>
  !m || m.rate == null ? NA : count ? `${rateText(m.rate)} · ${m.mean_per_trial!.toFixed(1)} / trial` : rateText(m.rate);
const tone = (k: (typeof TOOL_METRIC_KEYS)[number], d: number) => (Math.abs(d) < 1e-9 ? '' : (d > 0) === (TOOL_METRIC_INFO[k].better === 'higher') ? 'good' : 'bad');
const na = (m: unknown, why: string) => (m ? '' : why);

// Bars: each row is scaled on its own (rates are 0..1; call shares are scaled to the largest config), and coloured green / blue / red
// by where a config sits among the configs (all within 5 points of each other: nothing is called best or worst).
// Exception: a lower-is-better rate of exactly 0% is always green.
type Tone = 'good' | 'mid' | 'bad';
const toneOf = (vals: (number | null | undefined)[], v: number | null | undefined, higherBetter: boolean): Tone => {
  const xs = vals.filter((x): x is number => x != null);
  if (!higherBetter && v === 0) return 'good'; // nothing bad happened: green regardless of how the other configs did
  if (v == null || xs.length < 2) return 'mid';
  const min = Math.min(...xs), max = Math.max(...xs);
  if (max - min < 0.05) return 'mid';
  const t = ((v - min) / (max - min)) * (higherBetter ? 1 : -1) + (higherBetter ? 0 : 1);
  return t >= 2 / 3 ? 'good' : t <= 1 / 3 ? 'bad' : 'mid';
};
const rowRates = (k: (typeof TOOL_METRIC_KEYS)[number]) => board.value.map((l) => l.tool_use?.metrics[k]?.rate);
const maxOf = (xs: (number | null | undefined)[]) => Math.max(0, ...xs.filter((x): x is number => x != null));
const deltaScale = computed(() => {
  const m = Math.max(0, ...props.analysis.comparisons.flatMap((c) => Object.values(c.tool_use ?? {}).flatMap((d) => (d ? [Math.abs(d.delta), Math.abs(d.ci?.lo ?? 0), Math.abs(d.ci?.hi ?? 0)] : []))));
  return [0.1, 0.2, 0.5, 1].find((x) => x >= m * 1.1) ?? 1;
});
const lowerBetter = (k: string) => k in TOOL_METRIC_INFO && TOOL_METRIC_INFO[k as keyof typeof TOOL_METRIC_INFO].better === 'lower';
</script>

<template>
  <div class="card flush">
    <div class="card-head"><h2>Tool use per config</h2><span class="hint">Tool-use tasks only. Each task counts once; N/A = the metric does not apply, or has nothing to divide by (for example no calls were made).</span></div>
    <table>
      <thead><tr><th>Metric</th><th v-for="l in board" :key="l.config_hash" class="num">{{ l.label }}</th><th>Denominator</th></tr></thead>
      <tbody>
        <tr><td><b>Outcome correct</b><div class="hint">every other required grader passed</div></td><td v-for="l in board" :key="l.config_hash"><MiniBar v-if="l.tool_use?.outcome_pass_rate != null" :value="l.tool_use.outcome_pass_rate" :max="1" :tone="toneOf(board.map((b) => b.tool_use?.outcome_pass_rate), l.tool_use.outcome_pass_rate, true)">{{ rateText(l.tool_use.outcome_pass_rate) }}</MiniBar><span v-else class="num muted">{{ NA }}</span></td><td class="muted">trials</td></tr>
        <tr><td><b>Trajectory compliant</b><div class="hint">the tool_trace grader passed</div></td><td v-for="l in board" :key="l.config_hash"><MiniBar v-if="l.tool_use?.trajectory_pass_rate != null" :value="l.tool_use.trajectory_pass_rate" :max="1" :tone="toneOf(board.map((b) => b.tool_use?.trajectory_pass_rate), l.tool_use.trajectory_pass_rate, true)">{{ rateText(l.tool_use.trajectory_pass_rate) }}</MiniBar><span v-else class="num muted">{{ NA }}</span></td><td class="muted">trials</td></tr>
        <tr v-for="k in TOOL_METRIC_KEYS" :key="k">
          <td>{{ TOOL_METRIC_INFO[k].label }}<div class="hint">{{ TOOL_METRIC_INFO[k].better }} is better</div></td>
          <td v-for="l in board" :key="l.config_hash" :title="na(l.tool_use?.metrics[k], 'not applicable to these tasks')">
            <MiniBar v-if="l.tool_use?.metrics[k]?.rate != null" :value="l.tool_use.metrics[k]!.rate" :max="TOOL_METRIC_INFO[k].count ? maxOf(rowRates(k)) : 1"
              :tone="toneOf(rowRates(k), l.tool_use.metrics[k]!.rate, TOOL_METRIC_INFO[k].better === 'higher')">{{ cell(l.tool_use.metrics[k], TOOL_METRIC_INFO[k].count) }}</MiniBar>
            <span v-else class="num muted">{{ NA }}</span></td>
          <td class="muted">{{ TOOL_METRIC_INFO[k].denominator }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="hint">Efficiency (cost, latency, tokens, steps) is on its own tab. There is deliberately no combined tool score.</div>

  <div class="card flush" v-if="analysis.comparisons.length">
    <div class="card-head"><h2>Change vs {{ analysis.baseline?.label }}</h2><span class="hint">Paired over the tool tasks both configs ran. Green = better, red = worse; bars run from −{{ Math.round(deltaScale * 100) }} to +{{ Math.round(deltaScale * 100) }} pp. Descriptive: no verdict with so few tasks.</span></div>
    <table>
      <thead><tr><th>Metric</th><th v-for="c in analysis.comparisons" :key="c.candidate.hash" class="num">{{ c.candidate.label }}</th></tr></thead>
      <tbody>
        <tr v-for="k in (['outcome_pass_rate', 'trajectory_pass_rate', ...TOOL_METRIC_KEYS] as const)" :key="k">
          <td>{{ k === 'outcome_pass_rate' ? 'Outcome correct' : k === 'trajectory_pass_rate' ? 'Trajectory compliant' : TOOL_METRIC_INFO[k].label }}</td>
          <td v-for="c in analysis.comparisons" :key="c.candidate.hash" class="num">
            <template v-if="c.tool_use?.[k]">
              <b :class="tone(k === 'outcome_pass_rate' || k === 'trajectory_pass_rate' ? 'selection_recall' : k, c.tool_use[k]!.delta)">{{ pp(c.tool_use[k]!.delta, 0) }}</b>
              <IntervalBar :est="c.tool_use[k]!.delta" :lo="c.tool_use[k]!.ci?.lo ?? c.tool_use[k]!.delta" :hi="c.tool_use[k]!.ci?.hi ?? c.tool_use[k]!.delta" :domain="deltaScale" :flip="lowerBetter(k)" style="margin-top: 3px" />
              <div class="hint">{{ rateText(c.tool_use[k]!.a) }} → {{ rateText(c.tool_use[k]!.b) }} · {{ c.tool_use[k]!.n_tasks }} task{{ c.tool_use[k]!.n_tasks === 1 ? '' : 's' }}<template v-if="c.tool_use[k]!.ci"> · {{ pp(c.tool_use[k]!.ci!.lo, 0) }} to {{ pp(c.tool_use[k]!.ci!.hi, 0) }}</template></div>
            </template><template v-else>{{ NA }}</template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="card flush">
    <div class="card-head"><h2>Per task</h2><span class="hint">Pooled over the task's trials.</span></div>
    <div style="overflow-x: auto"><table>
      <thead><tr><th>Task</th><th>Config</th><th class="num">Trials</th><th class="num">Outcome</th><th class="num">Trajectory</th><th v-for="k in TOOL_METRIC_KEYS" :key="k" class="num" :title="TOOL_METRIC_INFO[k].denominator">{{ TOOL_METRIC_INFO[k].label.replace('Tool selection ', 'Sel. ').replace(' calls', '') }}</th></tr></thead>
      <tbody>
        <template v-for="t in tasks" :key="t.task_id">
          <tr v-for="(p, i) in t.per_config" :key="p.config_hash">
            <td class="nowrap"><b v-if="i === 0">{{ t.task_id }}</b></td><td class="nowrap">{{ board.find((l) => l.config_hash === p.config_hash)?.label }}</td>
            <td class="num">{{ p.n_trials }}</td><td class="num">{{ rateText(p.outcome_pass_rate) }}</td><td class="num">{{ rateText(p.trajectory_pass_rate) }}</td>
            <td v-for="k in TOOL_METRIC_KEYS" :key="k" class="num">{{ p.metrics ? rateText(p.metrics[k]?.rate) : NA }}</td>
          </tr>
        </template>
      </tbody>
    </table></div>
  </div>
</template>
