<script setup lang="ts">
import InfoTip from './InfoTip.vue';
/**
 * All configs side by side. The statistics are paired (one config against the baseline), so every other config gets its
 * change measured against the same baseline; the baseline is just the yardstick, chosen in the tab bar.
 */
import { computed, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { pctv, pp, ppv, signed } from '../format';
import type { Comparison, LeaderRow, PerTask } from '../types';
import { usePager } from '../pager';
import ForestPlot from './ForestPlot.vue';
import IntervalBar from './IntervalBar.vue';
import Pager from './Pager.vue';
import SortTh from './SortTh.vue';
import { useSort } from '../sort';
import VerdictBadge from './VerdictBadge.vue';

const props = defineProps<{ comparisons: Comparison[]; leaderboard: LeaderRow[]; reference: string; experimentId: string }>();
type SubsetKey = 'all' | 'deterministic' | 'judge';
const subset = ref<SubsetKey>('all');
const onlyDiff = ref(true);
const names: Record<SubsetKey, string> = { all: 'All tasks', deterministic: 'Deterministic graders only', judge: 'LLM-judge tasks only' };
const absPp = (x: number) => (Math.abs(x) * 100).toFixed(1);
const refLabel = computed(() => props.leaderboard.find((l) => l.config_hash === props.reference)?.label ?? props.comparisons[0]?.baseline.label ?? 'reference');

const sub = (c: Comparison) => c.subsets[subset.value];
const summary = computed(() => props.comparisons.map((c) => ({ c, s: sub(c) })));
const refRate = computed(() => summary.value.find((r) => r.s)?.s?.pass.a ?? null);
// One symmetric scale for all interval bars of the table, rounded up to a tidy number, so the bars are comparable.
const scale = computed(() => {
  const m = Math.max(0, ...summary.value.flatMap(({ s }) => (s ? [Math.abs(s.pass.delta.lo), Math.abs(s.pass.delta.hi)] : [])));
  return [0.1, 0.2, 0.3, 0.5, 0.75, 1].find((x) => x >= m * 1.1) ?? 1;
});
const scaleSys = computed(() => {
  const m = Math.max(0, ...props.comparisons.flatMap((c) => (c.system ? [Math.abs(c.system.delta.lo), Math.abs(c.system.delta.hi)] : [])));
  return [0.1, 0.2, 0.3, 0.5, 0.75, 1].find((x) => x >= m * 1.1) ?? 1;
});
const warnings = computed(() => summary.value.flatMap(({ c, s }) => [
  ...(s?.warning ? [`${c.candidate.label}: ${s.warning}`] : []),
  ...(c.tasks_excluded.length ? [`${c.candidate.label}: ${c.tasks_excluded.length} task(s) not paired (no scored trial): ${c.tasks_excluded.join(', ')}`] : []),
]));

// one row per task; one cell per config
interface Row { task: string; category: string; judge: boolean; ref: PerTask['a']; by: Record<string, PerTask>; maxAbs: number; differs: boolean }
const matrix = computed<Row[]>(() => {
  const m = new Map<string, Row>();
  for (const c of props.comparisons) for (const t of c.per_task) {
    if (subset.value !== 'all' && (subset.value === 'judge') !== t.judge) continue;
    const r = m.get(t.task_id) ?? { task: t.task_id, category: t.category, judge: t.judge, ref: t.a, by: {}, maxAbs: 0, differs: false };
    r.by[c.candidate.hash] = t; r.maxAbs = Math.max(r.maxAbs, Math.abs(t.delta)); if (t.a.rate !== t.b.rate) r.differs = true;
    m.set(t.task_id, r);
  }
  return [...m.values()].sort((x, y) => y.maxAbs - x.maxAbs || x.task.localeCompare(y.task));
});
const rows = computed(() => matrix.value.filter((r) => !onlyDiff.value || r.differs));
const nSame = computed(() => matrix.value.filter((r) => !r.differs).length);
// Click-to-sort. Only the compared configs are listed in the two summary tables; the reference and its rate are in the heading.
const sumSort = useSort(() => summary.value, {
  label: (r) => r.c.candidate.label, rate: (r) => r.s?.pass.b, change: (r) => r.s?.pass.delta.est, interval: (r) => (r.s ? r.s.pass.delta.hi - r.s.pass.delta.lo : null),
  p: (r) => r.s?.pass.p_signflip, verdict: (r) => r.s?.pass.verdict, differ: (r) => r.s?.n_differing,
});
const sysSort = useSort(() => props.comparisons, {
  label: (c) => c.candidate.label, rate: (c) => c.system?.b, change: (c) => c.system?.delta.est, interval: (c) => (c.system ? c.system.delta.hi - c.system.delta.lo : null),
  p: (c) => c.system?.p_signflip, verdict: (c) => c.system?.verdict, differ: (c) => c.system?.n_differing,
});
const taskSort = useSort(() => rows.value, (k) => {
  if (k === 'task') return (r) => r.task;
  if (k === 'ref') return (r) => (r.ref.n ? r.ref.passes / r.ref.n : null);
  if (k.startsWith('rate:')) return (r) => { const t = r.by[k.slice(5)]; return t && t.b.n ? t.b.passes / t.b.n : null; };
  if (k.startsWith('delta:')) return (r) => r.by[k.slice(6)]?.delta;
});
const pager = usePager(taskSort.sorted);
// Only a reliable per-task change (its own interval excludes 0) gets an arrow and a colour; anything else is a plain grey number.
const reliable = (t: PerTask) => t.verdict === 'better' || t.verdict === 'worse';
const changeText = (t: PerTask) => (t.verdict === 'better' ? '▲ ' : t.verdict === 'worse' ? '▼ ' : '') + (t.verdict === 'same' ? '0 pp' : pp(t.delta, 0));
const changeHint = (t: PerTask) => (reliable(t) ? `95% interval ${pp(t.ci[0], 0)} to ${pp(t.ci[1], 0)}` : t.verdict === 'same' ? 'Identical pass rates.' : `Within what luck can produce at this number of trials (95% interval ${pp(t.ci[0], 0)} to ${pp(t.ci[1], 0)}).`);

// details (noise, categories) for one config at a time
const detail = ref(props.comparisons[0]?.candidate.hash ?? '');
watch(() => props.comparisons, (cs) => { if (!cs.some((c) => c.candidate.hash === detail.value)) detail.value = cs[0]?.candidate.hash ?? ''; });
const dc = computed(() => props.comparisons.find((c) => c.candidate.hash === detail.value));
const ds = computed(() => (dc.value ? sub(dc.value) : null));
const share = computed(() => ds.value?.pass.noise);
const catRows = computed(() => (dc.value?.by_category ?? []).map((c) => ({ label: `${c.category} (${c.n_tasks})`, ...c.delta })));
</script>

<template>
  <div v-if="!comparisons.length" class="card muted">Add a second config to compare.</div>
  <template v-else>
    <div class="card flush">
      <div class="card-head"><h2>Agent Success vs Baseline<InfoTip>Each change is measured on the same tasks as the reference (paired). Bars run from −{{ Math.round(scale * 100) }} to +{{ Math.round(scale * 100) }} pp; the dashed line is no change. A config is “better” or “worse” only when its interval excludes 0 and the paired test agrees.</InfoTip></h2>
        <div class="seg">
  <button v-for="k in (['all', 'deterministic', 'judge'] as const)" :key="k" :class="{ on: subset === k }" :disabled="!comparisons.some((c) => c.subsets[k])" @click="subset = k">{{ names[k] }} <span v-if="comparisons[0]?.subsets[k]" style="opacity: .7">({{ comparisons[0].subsets[k]!.n_tasks }})</span></button>
</div>
      </div>
      <div v-for="w in warnings" :key="w" class="alert warn" style="margin: 12px 24px 0">{{ w }}</div>
      <div style="overflow-x: auto"><table class="cmp">
        <colgroup><col style="width: 21%" /><col style="width: 10%" /><col style="width: 10%" /><col style="width: 24%" /><col style="width: 9%" /><col style="width: 13%" /><col style="width: 13%" /></colgroup>
        <thead><tr><SortTh :s="sumSort.state" k="label">Config</SortTh><SortTh :s="sumSort.state" k="rate" class="num">Success %</SortTh><SortTh :s="sumSort.state" k="change" class="num" title="Pass rate of this config minus the reference, in percentage points">Change (pp)</SortTh><SortTh :s="sumSort.state" k="interval" title="Sorts by interval width">95% interval (pp)</SortTh><SortTh :s="sumSort.state" k="p" class="num" title="Paired sign-flip test">p-value</SortTh><SortTh :s="sumSort.state" k="verdict">Verdict</SortTh><SortTh :s="sumSort.state" k="differ" class="num" title="Tasks whose pass rate differs from the reference. Only these carry information about the difference.">Tasks differing</SortTh></tr></thead>
        <tbody>
          <tr v-for="{ c, s } in sumSort.sorted.value" :key="c.candidate.hash">
            <td class="nowrap"><b>{{ c.candidate.label }}</b></td>
            <template v-if="s">
              <td class="num">{{ pctv(s.pass.b) }}</td>
              <td class="num"><b :class="s.pass.delta.lo > 0 ? 'good' : s.pass.delta.hi < 0 ? 'bad' : ''">{{ ppv(s.pass.delta.est) }}</b></td>
              <td><IntervalBar :est="s.pass.delta.est" :lo="s.pass.delta.lo" :hi="s.pass.delta.hi" :domain="scale" :neutral="s.pass.delta.degenerate" />
                <div class="hint nowrap" style="margin-top: 2px">{{ s.pass.delta.degenerate ? 'bound ' : '' }}{{ ppv(s.pass.delta.lo) }} to {{ ppv(s.pass.delta.hi) }}</div></td>
              <td class="num">{{ s.pass.p_signflip.toFixed(4) }}</td>
              <td><VerdictBadge :verdict="s.pass.verdict" /></td>
              <td class="num">{{ s.n_differing }} of {{ s.n_tasks }}</td>
            </template>
            <td v-else colspan="6" class="muted">No paired tasks in this subset yet.</td>
          </tr>
        </tbody>
      </table></div>
    </div>

    <div class="card flush" v-if="comparisons.some((c) => c.system)">
      <div class="card-head"><h2>End-to-End Success vs Baseline<InfoTip>passed ÷ all finalized trials: an infrastructure failure that survived every retry counts as not successful. Same paired statistics as above, on the tasks both configs have a finalized trial for.</InfoTip></h2></div>
      <div style="overflow-x: auto"><table class="cmp">
        <colgroup><col style="width: 21%" /><col style="width: 10%" /><col style="width: 10%" /><col style="width: 24%" /><col style="width: 9%" /><col style="width: 13%" /><col style="width: 13%" /></colgroup>
        <thead><tr><SortTh :s="sysSort.state" k="label">Config</SortTh><SortTh :s="sysSort.state" k="rate" class="num">Success %</SortTh><SortTh :s="sysSort.state" k="change" class="num" title="Pass rate of this config minus the reference, in percentage points">Change (pp)</SortTh><SortTh :s="sysSort.state" k="interval" title="Sorts by interval width">95% interval (pp)</SortTh><SortTh :s="sysSort.state" k="p" class="num" title="Paired sign-flip test">p-value</SortTh><SortTh :s="sysSort.state" k="verdict">Verdict</SortTh><SortTh :s="sysSort.state" k="differ" class="num" title="Tasks whose pass rate differs from the reference. Only these carry information about the difference.">Tasks differing</SortTh></tr></thead>
        <tbody>
          <tr v-for="c in sysSort.sorted.value" :key="c.candidate.hash">
            <td class="nowrap"><b>{{ c.candidate.label }}</b></td>
            <template v-if="c.system">
              <td class="num">{{ pctv(c.system.b) }}</td>
              <td class="num"><b :class="c.system.delta.lo > 0 ? 'good' : c.system.delta.hi < 0 ? 'bad' : ''">{{ ppv(c.system.delta.est) }}</b></td>
              <td><IntervalBar :est="c.system.delta.est" :lo="c.system.delta.lo" :hi="c.system.delta.hi" :domain="scaleSys" :neutral="c.system.delta.degenerate" />
                <div class="hint nowrap" style="margin-top: 2px">{{ c.system.delta.degenerate ? 'bound ' : '' }}{{ ppv(c.system.delta.lo) }} to {{ ppv(c.system.delta.hi) }}</div></td>
              <td class="num">{{ c.system.p_signflip.toFixed(4) }}</td>
              <td><VerdictBadge :verdict="c.system.verdict" /></td>
              <td class="num">{{ c.system.n_differing }} of {{ c.system.n_tasks }}</td>
            </template>
            <td v-else colspan="6" class="muted">No paired tasks yet.</td>
          </tr>
        </tbody>
      </table></div>
    </div>

    <div class="card flush">
      <div class="card-head"><h2>Per-Task Results</h2>
        <label><input v-model="onlyDiff" type="checkbox" /> only tasks where some config differs from the baseline <span class="muted">({{ nSame }} identical hidden)</span></label>
      </div>
      <div class="scroll-table">
        <table>
          <thead>
            <tr><SortTh :s="taskSort.state" k="task">Task</SortTh><SortTh :s="taskSort.state" k="ref" class="num">{{ refLabel }}</SortTh><template v-for="c in comparisons" :key="c.candidate.hash"><SortTh :s="taskSort.state" :k="`rate:${c.candidate.hash}`" class="num">{{ c.candidate.label }}</SortTh><SortTh :s="taskSort.state" :k="`delta:${c.candidate.hash}`" class="num">Δ vs baseline</SortTh></template></tr>
          </thead>
          <tbody>
            <tr v-for="r in pager.slice.value" :key="r.task">
              <td class="nowrap"><RouterLink :to="{ name: 'experiment', params: { id: experimentId }, query: { tab: 'trials', task: r.task } }">{{ r.task }}</RouterLink> <span v-if="r.judge" class="chip b-warn">judge</span><div class="hint">{{ r.category }}</div></td>
              <td class="num">{{ r.ref.passes }}/{{ r.ref.n }}</td>
              <template v-for="c in comparisons" :key="c.candidate.hash">
                <template v-if="r.by[c.candidate.hash]">
                  <td class="num">{{ r.by[c.candidate.hash].b.passes }}/{{ r.by[c.candidate.hash].b.n }}</td>
                  <td class="num"><span v-if="reliable(r.by[c.candidate.hash])" class="badge" :class="r.by[c.candidate.hash].verdict === 'better' ? 'b-good' : 'b-bad'" :title="changeHint(r.by[c.candidate.hash])">{{ changeText(r.by[c.candidate.hash]) }}</span><span v-else class="muted" :title="changeHint(r.by[c.candidate.hash])">{{ changeText(r.by[c.candidate.hash]) }}</span></td>
                </template>
                <td v-else colspan="2" class="muted num">not paired</td>
              </template>
            </tr>
            <tr v-if="!rows.length"><td :colspan="2 + comparisons.length * 2" class="muted">No differing tasks.</td></tr>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="pager.page.value" v-model:size="pager.size.value" :total="pager.total.value" />
    </div>

    <div class="card flush">
      <div class="card-head">
        <h2>Deep Dive<InfoTip>One config against the baseline: a second statistical test, how much of the uncertainty is run-to-run noise, what more trials would buy, and where the change comes from.</InfoTip></h2>
        <label class="inline-select">Config
          <select v-if="comparisons.length > 1" v-model="detail" style="width: 260px"><option v-for="c in comparisons" :key="c.candidate.hash" :value="c.candidate.hash">{{ c.candidate.label }}</option></select>
          <b v-else>{{ comparisons[0].candidate.label }}</b></label>
      </div>
      <div v-if="!ds" class="muted" style="padding: 16px 24px">No paired tasks in this subset yet.</div>
      <div v-else class="scroll-body">
        <div class="dd-sec">
          <h3>Second Test: Task by Task<InfoTip>McNemar on each task's majority result: a task counts for one config only if it passes there and fails on the other. Tied tasks carry no information and are left out.</InfoTip></h3>
          <div class="dd-stats">
            <div><span class="overline">p-value</span><div class="v">{{ ds.pass.mcnemar.p.toFixed(4) }}</div></div>
            <div><span class="overline">Passes only here</span><div class="v">{{ ds.pass.mcnemar.b_only }} <span class="muted">tasks</span></div></div>
            <div><span class="overline">Passes only on baseline</span><div class="v">{{ ds.pass.mcnemar.a_only }} <span class="muted">tasks</span></div></div>
            <div v-if="ds.pass.mcnemar.tied_excluded"><span class="overline">Tied (left out)</span><div class="v">{{ ds.pass.mcnemar.tied_excluded }} <span class="muted">tasks</span></div></div>
            <div><span class="overline">Mean score change</span><div class="v">{{ signed(ds.score.delta.est, 3) }}</div><div class="hint">{{ signed(ds.score.delta.lo, 3) }} to {{ signed(ds.score.delta.hi, 3) }}</div></div>
          </div>
        </div>
        <div v-if="share" class="dd-sec">
          <h3>Run-to-Run Noise<InfoTip>Uncertainty = <b>which tasks</b> were sampled + <b>run-to-run noise</b>. Only noise shrinks with N. The share is shown as raw – smoothed.</InfoTip></h3>
          <div class="dd-stats">
            <div><span class="overline">Uncertainty from trial noise</span><div class="v">{{ pctv(share.trial_share_raw, 0) }}–{{ pctv(share.trial_share_smoothed, 0) }}<span class="muted"> %</span></div></div>
            <div><span class="overline">Smallest detectable difference</span><div class="v">≈ {{ absPp(share.mde_80) }} <span class="muted">pp</span></div><div class="hint">80% power</div></div>
            <div><span class="overline">Trials per task per config</span><div class="v">{{ share.mean_trials_per_cell.toFixed(1) }}</div></div>
          </div>
        </div>
        <div v-if="share" class="dd-sec">
          <h3>Effect of More Trials<InfoTip>Half-width of the 95% interval if each task were run this many times per config. More tasks help more than more trials.</InfoTip></h3>
          <div class="dd-stats">
            <div v-for="p in share.projected_halfwidth" :key="p.n"><span class="overline">{{ p.n }} trials per task</span><div class="v">± {{ absPp(p.halfwidth) }} <span class="muted">pp</span></div></div>
          </div>
        </div>
        <div v-if="subset === 'all'" class="dd-sec">
          <h3>Change by Category<InfoTip>Change in pass rate versus the baseline, per task category (number of tasks in brackets).</InfoTip></h3>
          <ForestPlot :rows="catRows" :domain="[-1, 1]" zero :format="(n: number) => (n * 100).toFixed(0) + 'pp'" :label-width="170" />
        </div>
      </div>
    </div>
  </template>
</template>

<style scoped>
.dd-sec { padding: 16px 24px 18px; }
@media (max-width: 1000px) { .dd-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.dd-sec + .dd-sec { border-top: 1px solid var(--line); }
.dd-sec h3 { font-size: 14px; margin: 0 0 10px; }
/* every Deep dive section uses the same four columns, so the numbers line up from one section to the next */
.dd-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px 24px; }
.dd-stats .v { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.3; }
</style>
