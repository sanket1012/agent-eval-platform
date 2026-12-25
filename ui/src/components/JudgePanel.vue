<script setup lang="ts">
/**
 * LLM-judge quality, one row per dimension. Dimensions are never combined into one score and never mixed with the task pass rate
 * (the Results tab). Score = passed / applicable criteria, averaged over tasks (each task counts once); N/A = nothing was evaluated.
 */
import { computed } from 'vue';
import { DIMENSION_LABEL, DIMENSION_ORDER, NA, scoreText } from '../judge';
import { pp } from '../format';
import type { Analysis, JudgeDimension } from '../types';

const props = defineProps<{ analysis: Analysis }>();
const board = computed(() => props.analysis.leaderboard);
const defs = computed(() => props.analysis.judge?.dimensions ?? {});
const tasks = computed(() => props.analysis.judge?.tasks ?? []);
/** Only dimensions that at least one config has criteria for; the others would be a row of N/A. */
const dims = computed(() => DIMENSION_ORDER.filter((k) => board.value.some((l) => (l.judge?.dimensions[k]?.n_criteria ?? 0) + (l.judge?.dimensions[k]?.n_not_applicable ?? 0) > 0)));
const label = computed(() => (k: string) => DIMENSION_LABEL[k] ?? k);
const cellText = (l: (typeof board.value)[number], k: JudgeDimension) => scoreText(l.judge?.dimensions[k]?.score);
const tone = (d: number) => (Math.abs(d) < 1e-9 ? '' : d > 0 ? 'good' : 'bad');
const taskCell = (c: (typeof tasks.value)[number]['per_config'][number], k: string) => {
  const d = c.dimensions[k];
  return d && d.score !== null ? `${scoreText(d.score)} (${d.passed}/${d.applicable})` : d?.not_applicable ? `${NA} (${d.not_applicable} not applicable)` : '';
};
</script>

<template>
  <div class="card flush">
    <div class="card-head"><h2>Judge quality by dimension</h2><span class="hint">Judge tasks only. Score = passed ÷ applicable criteria, then the average over the tasks the dimension was evaluated on (each task counts once). N/A = nothing was evaluated, which is not 0.</span></div>
    <table v-if="dims.length">
      <thead><tr><th>Dimension</th><th v-for="l in board" :key="l.config_hash" class="num">{{ l.label }}</th></tr></thead>
      <tbody>
        <tr v-for="k in dims" :key="k">
          <td><b>{{ label(k) }}</b><div class="hint">{{ defs[k]?.means }}</div></td>
          <td v-for="l in board" :key="l.config_hash" class="num">
            <b>{{ cellText(l, k) }}</b>
            <div class="hint">evaluated on {{ l.judge?.dimensions[k]?.n_tasks ?? 0 }} of {{ l.judge?.dimensions[k]?.n_tasks_total ?? 0 }} tasks<template v-if="l.judge?.dimensions[k]?.coverage != null"> · coverage {{ scoreText(l.judge.dimensions[k].coverage) }}</template></div>
            <div v-if="l.judge?.dimensions[k]?.n_not_applicable" class="hint">{{ l.judge.dimensions[k].n_not_applicable }} criteria N/A</div>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else class="muted" style="padding: 14px">No judge criteria were scored in this experiment.</div>
  </div>
  <div class="hint">“Coverage” is the share of the config's scored tasks the dimension applied to, so a high score on low coverage is a statement about few tasks. The task success rate (Results tab) and tool-use metrics are separate; there is deliberately no combined quality score.</div>

  <div class="card flush" v-if="analysis.comparisons.some((c) => c.judge)">
    <div class="card-head"><h2>Change vs {{ analysis.baseline?.label }}</h2><span class="hint">Candidate minus baseline, on the tasks where both had the dimension evaluated. Green = higher. Descriptive: no verdict, as few tasks carry each dimension.</span></div>
    <table>
      <thead><tr><th>Dimension</th><th v-for="c in analysis.comparisons" :key="c.candidate.hash" class="num">{{ c.candidate.label }}</th></tr></thead>
      <tbody>
        <tr v-for="k in dims" :key="k">
          <td>{{ label(k) }}</td>
          <td v-for="c in analysis.comparisons" :key="c.candidate.hash" class="num">
            <template v-if="c.judge?.[k]"><b :class="tone(c.judge[k]!.delta)">{{ pp(c.judge[k]!.delta, 0) }}</b>
              <div class="hint">{{ scoreText(c.judge[k]!.a) }} → {{ scoreText(c.judge[k]!.b) }} · {{ c.judge[k]!.n_tasks }} task{{ c.judge[k]!.n_tasks === 1 ? '' : 's' }}</div></template>
            <template v-else>{{ NA }}</template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="card flush" v-if="tasks.length">
    <div class="card-head"><h2>Per task</h2><span class="hint">passed / applicable criteria, pooled over the task's trials. Blank = the task has no criterion of that dimension.</span></div>
    <div style="overflow-x: auto"><table>
      <thead><tr><th>Task</th><th>Config</th><th class="num">Trials</th><th v-for="k in dims" :key="k" class="num">{{ label(k) }}</th></tr></thead>
      <tbody>
        <template v-for="t in tasks" :key="t.task_id">
          <tr v-for="(p, i) in t.per_config" :key="p.config_hash">
            <td class="nowrap"><b v-if="i === 0">{{ t.task_id }}</b></td><td class="nowrap">{{ board.find((l) => l.config_hash === p.config_hash)?.label }}</td>
            <td class="num">{{ p.n_trials }}</td>
            <td v-for="k in dims" :key="k" class="num">{{ taskCell(p, k) }}</td>
          </tr>
        </template>
      </tbody>
    </table></div>
  </div>
</template>
