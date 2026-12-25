<script setup lang="ts">
/**
 * All configs side by side. The statistics are paired (one config against a reference), so every other config gets its
 * change measured against the same reference; the reference is just the yardstick, chosen in the select above.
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
const refLabel = computed(() => props.leaderboard.find((l) => l.config_hash === props.reference)?.label ?? props.comparisons[0]?.baseline.label ?? 'reference');

const sub = (c: Comparison) => c.subsets[subset.value];
const summary = computed(() => props.comparisons.map((c) => ({ c, s: sub(c) })));
const refRate = computed(() => summary.value.find((r) => r.s)?.s?.pass.a ?? null);
// One symmetric scale for all interval bars of the table, rounded up to a tidy number, so the bars are comparable.
const scale = computed(() => {
  const m = Math.max(0, ...summary.value.flatMap(({ s }) => (s ? [Math.abs(s.pass.delta.lo), Math.abs(s.pass.delta.hi)] : [])));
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
// Click-to-sort. The reference row stays pinned on top of the two summary tables; only the compared configs reorder.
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
    <div class="card">
      <div class="row" style="margin-bottom: 8px">
        <h2 style="margin: 0">Agent success, every config against <span class="muted">{{ refLabel }}</span></h2><span class="spacer" />
        <div class="seg">
          <button v-for="k in (['all', 'deterministic', 'judge'] as const)" :key="k" :class="{ on: subset === k }" :disabled="!comparisons.some((c) => c.subsets[k])" @click="subset = k">{{ names[k] }} <span v-if="comparisons[0]?.subsets[k]" style="opacity: .7">({{ comparisons[0].subsets[k]!.n_tasks }})</span></button>
        </div>
      </div>
      <div v-for="w in warnings" :key="w" class="alert warn">{{ w }}</div>
      <div style="overflow-x: auto"><table>
        <thead><tr><SortTh :s="sumSort.state" k="label">Config</SortTh><SortTh :s="sumSort.state" k="rate" class="num">Agent success, %</SortTh><SortTh :s="sumSort.state" k="change" class="num" title="Pass rate of this config minus the reference, in percentage points">Change, pp</SortTh><SortTh :s="sumSort.state" k="interval" title="Sorts by interval width">95% interval, pp</SortTh><SortTh :s="sumSort.state" k="p" class="num" title="Paired sign-flip test">p</SortTh><SortTh :s="sumSort.state" k="verdict">Verdict</SortTh><SortTh :s="sumSort.state" k="differ" class="num" title="Tasks whose pass rate differs from the reference. Only these carry information about the difference.">Tasks differ</SortTh></tr></thead>
        <tbody>
          <tr>
            <td class="nowrap"><b>{{ refLabel }}</b> <span class="chip">reference</span></td><td class="num">{{ pctv(refRate) }}</td><td class="num muted">–</td><td class="muted">–</td><td class="num muted">–</td><td class="muted">–</td><td class="num muted">–</td>
          </tr>
          <tr v-for="{ c, s } in sumSort.sorted.value" :key="c.candidate.hash">
            <td class="nowrap"><b>{{ c.candidate.label }}</b></td>
            <template v-if="s">
              <td class="num">{{ pctv(s.pass.b) }}</td>
              <td class="num"><b :class="s.pass.delta.lo > 0 ? 'good' : s.pass.delta.hi < 0 ? 'bad' : ''">{{ ppv(s.pass.delta.est) }}</b></td>
              <td style="min-width: 190px"><IntervalBar :est="s.pass.delta.est" :lo="s.pass.delta.lo" :hi="s.pass.delta.hi" :domain="scale" :neutral="s.pass.delta.degenerate" />
                <div class="hint nowrap" style="margin-top: 2px">{{ s.pass.delta.degenerate ? 'bound ' : '' }}{{ ppv(s.pass.delta.lo) }} to {{ ppv(s.pass.delta.hi) }}</div></td>
              <td class="num">{{ s.pass.p_signflip.toFixed(4) }}</td>
              <td><VerdictBadge :verdict="s.pass.verdict" /></td>
              <td class="num">{{ s.n_differing }} of {{ s.n_tasks }}</td>
            </template>
            <td v-else colspan="6" class="muted">No paired tasks in this subset yet.</td>
          </tr>
        </tbody>
      </table></div>
      <div class="hint">Each change is measured on the same tasks as the reference (paired). Bars run from −{{ Math.round(scale * 100) }} to +{{ Math.round(scale * 100) }} pp; the dashed line is no change. A config is “better” or “worse” only when its interval excludes 0 and the paired test agrees.</div>
    </div>

    <div class="card flush" v-if="comparisons.some((c) => c.system)">
      <div class="card-head"><h2>End-to-end success, every config against <span class="muted">{{ refLabel }}</span></h2><span class="hint">passed ÷ all finalized trials: an infrastructure failure that survived every retry counts as not successful. Same paired statistics as above, on the tasks both configs have a finalized trial for.</span></div>
      <div style="overflow-x: auto"><table>
        <thead><tr><SortTh :s="sysSort.state" k="label">Config</SortTh><SortTh :s="sysSort.state" k="rate" class="num">End-to-end success, %</SortTh><SortTh :s="sysSort.state" k="change" class="num">Change, pp</SortTh><SortTh :s="sysSort.state" k="interval" title="Sorts by interval width">95% interval, pp</SortTh><SortTh :s="sysSort.state" k="p" class="num">p</SortTh><SortTh :s="sysSort.state" k="verdict">Verdict</SortTh><SortTh :s="sysSort.state" k="differ" class="num">Tasks that differ</SortTh></tr></thead>
        <tbody>
          <tr><td class="nowrap"><b>{{ refLabel }}</b> <span class="chip">reference</span></td><td class="num">{{ pctv(comparisons.find((c) => c.system)?.system?.a ?? null) }}</td><td class="num muted">–</td><td class="muted">–</td><td class="num muted">–</td><td class="muted">–</td><td class="num muted">–</td></tr>
          <tr v-for="c in sysSort.sorted.value" :key="c.candidate.hash">
            <td class="nowrap"><b>{{ c.candidate.label }}</b></td>
            <template v-if="c.system">
              <td class="num">{{ pctv(c.system.b) }}</td>
              <td class="num"><b :class="c.system.delta.lo > 0 ? 'good' : c.system.delta.hi < 0 ? 'bad' : ''">{{ ppv(c.system.delta.est) }}</b></td>
              <td class="nowrap">{{ c.system.delta.degenerate ? 'bound ' : '' }}{{ ppv(c.system.delta.lo) }} to {{ ppv(c.system.delta.hi) }}</td>
              <td class="num">{{ c.system.p_signflip.toFixed(4) }}</td>
              <td><VerdictBadge :verdict="c.system.verdict" /></td>
              <td class="num">{{ c.system.n_differing }} of {{ c.system.n_tasks }}</td>
            </template>
            <td v-else colspan="6" class="muted">No paired tasks yet.</td>
          </tr>
        </tbody>
      </table></div>
    </div>

    <div class="card">
      <h2>Per task, side by side</h2>
      <div class="row" style="margin-bottom: 8px">
        <label><input v-model="onlyDiff" type="checkbox" /> only tasks where some config differs from the reference <span class="muted">({{ nSame }} identical hidden)</span></label>
      </div>
      <div style="overflow-x: auto">
        <table>
          <thead>
            <tr><SortTh :s="taskSort.state" k="task">Task</SortTh><SortTh :s="taskSort.state" k="ref" class="num">{{ refLabel }}</SortTh><template v-for="c in comparisons" :key="c.candidate.hash"><SortTh :s="taskSort.state" :k="`rate:${c.candidate.hash}`" class="num">{{ c.candidate.label }}</SortTh><SortTh :s="taskSort.state" :k="`delta:${c.candidate.hash}`" class="num">Δ vs ref</SortTh></template></tr>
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

    <div class="card">
      <div class="row" style="margin-bottom: 6px">
        <h2 style="margin: 0">Details for</h2>
        <select v-if="comparisons.length > 1" v-model="detail" style="width: 260px"><option v-for="c in comparisons" :key="c.candidate.hash" :value="c.candidate.hash">{{ c.candidate.label }}</option></select>
        <b v-else>{{ comparisons[0].candidate.label }}</b>
        <span class="muted">vs {{ refLabel }}: noise, categories and the second test</span>
      </div>
      <div v-if="!ds" class="muted">No paired tasks in this subset yet.</div>
      <template v-else>
        <div class="muted">
          McNemar (per-task majority) p = <b>{{ ds.pass.mcnemar.p.toFixed(4) }}</b>
          <span class="hint"> ({{ ds.pass.mcnemar.b_only }} tasks only {{ dc!.candidate.label }} passes, {{ ds.pass.mcnemar.a_only }} only {{ refLabel }}<span v-if="ds.pass.mcnemar.tied_excluded">, {{ ds.pass.mcnemar.tied_excluded }} tied</span>)</span>
          · mean score {{ signed(ds.score.delta.est, 3) }} [{{ signed(ds.score.delta.lo, 3) }}, {{ signed(ds.score.delta.hi, 3) }}]
        </div>
        <div v-if="share" class="grid2" style="margin-top: 16px">
          <div>
            <h3>How noisy is this?</h3>
            <p class="hint" style="margin-top: 0">Uncertainty = <b>which tasks</b> were sampled + <b>run-to-run noise</b>. Only noise shrinks with N.</p>
            <table><tbody>
              <tr><td>Share of uncertainty from trial noise, %</td><td class="num">{{ pctv(share.trial_share_raw, 0) }} – {{ pctv(share.trial_share_smoothed, 0) }}</td></tr>
              <tr><td>Smallest difference detectable (80% power), pp</td><td class="num">≈ {{ ppv(share.mde_80) }}</td></tr>
              <tr><td>Trials per task per config</td><td class="num">{{ share.mean_trials_per_cell.toFixed(1) }}</td></tr>
            </tbody></table>
            <div class="hint">raw → smoothed</div>
          </div>
          <div>
            <h3>What if we ran more trials?</h3>
            <table>
              <thead><tr><th>N per task</th><th class="num">Interval half-width</th></tr></thead>
              <tbody><tr v-for="p in share.projected_halfwidth" :key="p.n"><td>{{ p.n }}</td><td class="num">± {{ pp(p.halfwidth) }}</td></tr></tbody>
            </table>
            <div class="hint">More tasks help more than more trials.</div>
          </div>
        </div>
        <template v-if="subset === 'all'">
          <h3 style="margin-top: 18px">Where does the difference come from? (by category)</h3>
          <ForestPlot :rows="catRows" :domain="[-1, 1]" zero :format="(n: number) => (n * 100).toFixed(0) + 'pp'" :label-width="170" />
        </template>
      </template>
    </div>
  </template>
</template>
