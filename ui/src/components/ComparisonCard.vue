<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { ciText, compact, pct, pp, secs, signed, usd } from '../format';
import type { Comparison, PerTask } from '../types';
import { usePager } from '../pager';
import ForestPlot from './ForestPlot.vue';
import Pager from './Pager.vue';
import VerdictBadge from './VerdictBadge.vue';

const props = defineProps<{ cmp: Comparison; experimentId: string }>();
type SubsetKey = 'all' | 'deterministic' | 'judge';
const subset = ref<SubsetKey>('all');
const onlyDiff = ref(true);
const s = computed(() => props.cmp.subsets[subset.value]);
const names: Record<SubsetKey, string> = { all: 'All tasks', deterministic: 'Deterministic graders only', judge: 'LLM-judge tasks only' };

const rows = computed<PerTask[]>(() => props.cmp.per_task.filter((t) => (subset.value === 'all' || (subset.value === 'judge') === t.judge) && (!onlyDiff.value || t.a.rate !== t.b.rate)));
const pager = usePager(rows);
const nSame = computed(() => props.cmp.per_task.filter((t) => t.a.rate === t.b.rate).length);
const tone = (t: PerTask) => ({ better: 'b-good', worse: 'b-bad', same: 'b-neutral', unclear: 'b-warn' })[t.verdict];
const toneText = (t: PerTask) => ({ better: '▲ better', worse: '▼ worse', same: 'same', unclear: '? can’t tell' })[t.verdict];
const toneHint = (t: PerTask) => ({
  better: 'The 95% interval for this task excludes 0: the candidate passes more often.',
  worse: 'The 95% interval for this task excludes 0: the candidate passes less often.',
  same: 'Identical pass rates.',
  unclear: 'The pass rates differ, but with so few trials per task the gap could be luck (the interval includes 0). Run more trials to settle it.',
})[t.verdict];

const catRows = computed(() => props.cmp.by_category.map((c) => ({ label: `${c.category} (${c.n_tasks})`, ...c.delta })));
const resRows = computed(() => (['cost_usd', 'latency_s', 'tokens', 'steps'] as const).flatMap((k) => (props.cmp.resources[k] ? [{ k, ...props.cmp.resources[k]! }] : [])));
const fmtRes: Record<string, (n: number) => string> = { cost_usd: usd, latency_s: secs, tokens: compact, steps: (n) => n.toFixed(1) };
const nameRes: Record<string, string> = { cost_usd: 'Cost / trial', latency_s: 'Latency / trial', tokens: 'Tokens / trial', steps: 'Tool steps / trial' };
const share = computed(() => s.value?.pass.noise);
</script>

<template>
  <div class="card">
    <div class="row" style="margin-bottom: 6px">
      <h2 style="margin: 0"><span class="muted">{{ cmp.baseline.label }}</span> → {{ cmp.candidate.label }}</h2><span class="spacer" />
      <div class="seg">
        <button v-for="k in (['all', 'deterministic', 'judge'] as const)" :key="k" :class="{ on: subset === k }" :disabled="!cmp.subsets[k]" @click="subset = k">{{ names[k] }} <span v-if="cmp.subsets[k]" style="opacity: .7">({{ cmp.subsets[k]!.n_tasks }})</span></button>
      </div>
    </div>
    <div v-if="!s" class="muted">No paired tasks in this subset yet.</div>
    <template v-else>
      <div v-if="s.warning" class="alert warn">{{ s.warning }}</div>
      <div v-if="cmp.tasks_excluded.length" class="alert warn">{{ cmp.tasks_excluded.length }} task(s) not paired (no scored trial): {{ cmp.tasks_excluded.join(', ') }}</div>
      <div class="muted">Change in pass rate (candidate − baseline)</div>
      <div class="row"><span class="kpi" :class="s.pass.delta.lo > 0 ? 'good' : s.pass.delta.hi < 0 ? 'bad' : ''">{{ pp(s.pass.delta.est) }}</span><VerdictBadge :verdict="s.pass.verdict" /></div>
      <div class="muted">{{ s.pass.delta.degenerate ? '95% bound (no task differs)' : '95% interval' }} {{ pp(s.pass.delta.lo) }} to {{ pp(s.pass.delta.hi) }} · {{ pct(s.pass.a) }} → {{ pct(s.pass.b) }} · {{ s.n_tasks }} paired tasks, {{ s.n_differing }} differ</div>
      <ForestPlot :rows="[{ label: 'Δ pass rate', ...s.pass.delta }]" :domain="[-1, 1]" zero :format="(n: number) => (n * 100).toFixed(0) + 'pp'" :label-width="110" />
      <div class="muted" style="margin-top: 6px">
        Paired sign-flip test p = <b>{{ s.pass.p_signflip.toFixed(4) }}</b> ·
        McNemar (per-task majority) p = <b>{{ s.pass.mcnemar.p.toFixed(4) }}</b>
        <span class="hint"> ({{ s.pass.mcnemar.b_only }} tasks only the candidate passes, {{ s.pass.mcnemar.a_only }} only the baseline<span v-if="s.pass.mcnemar.tied_excluded">, {{ s.pass.mcnemar.tied_excluded }} tied</span>)</span>
        · mean score {{ signed(s.score.delta.est, 3) }} [{{ signed(s.score.delta.lo, 3) }}, {{ signed(s.score.delta.hi, 3) }}]
      </div>

      <div v-if="share" class="grid2" style="margin-top: 16px">
        <div>
          <h3>How noisy is this?</h3>
          <p class="hint" style="margin-top: 0">Uncertainty = <b>which tasks</b> were sampled + <b>run-to-run noise</b>. Only noise shrinks with N.</p>
          <table>
            <tbody>
              <tr><td>Share of uncertainty from trial noise</td><td class="num">{{ pct(share.trial_share_raw, 0) }} – {{ pct(share.trial_share_smoothed, 0) }}</td></tr>
              <tr><td>Smallest difference detectable (80% power)</td><td class="num">≈ {{ pp(share.mde_80) }}</td></tr>
              <tr><td>Trials per task per config</td><td class="num">{{ share.mean_trials_per_cell.toFixed(1) }}</td></tr>
            </tbody>
          </table>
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
    </template>

    <template v-if="subset === 'all'">
      <h3 style="margin-top: 18px">Cost, speed and effort (paired, per trial)</h3>
      <table>
        <thead><tr><th /><th class="num">Baseline</th><th class="num">Candidate</th><th class="num">Change</th><th>95% interval</th></tr></thead>
        <tbody>
          <tr v-for="r in resRows" :key="r.k">
            <td>{{ nameRes[r.k] }}</td><td class="num">{{ fmtRes[r.k](r.a) }}</td><td class="num">{{ fmtRes[r.k](r.b) }}</td>
            <td class="num" :class="r.delta.lo > 0 ? 'bad' : r.delta.hi < 0 ? 'good' : ''">{{ r.delta.est >= 0 ? '+' : '−' }}{{ fmtRes[r.k](Math.abs(r.delta.est)) }}</td>
            <td class="muted">{{ fmtRes[r.k](r.delta.lo) }} to {{ fmtRes[r.k](r.delta.hi) }}</td>
          </tr>
        </tbody>
      </table>
      <div class="hint">Agent spend only; judge cost is under Results.</div>

      <h3 style="margin-top: 18px">Where does the difference come from? (by category)</h3>
      <ForestPlot :rows="catRows" :domain="[-1, 1]" zero :format="(n: number) => (n * 100).toFixed(0) + 'pp'" :label-width="170" />
    </template>

    <h3 style="margin-top: 18px">Per-task changes</h3>
    <div class="row" style="margin-bottom: 8px">
      <label><input v-model="onlyDiff" type="checkbox" /> only tasks where the pass rate differs <span class="muted">({{ nSame }} identical hidden)</span></label>
    </div>
    <table>
      <thead><tr><th>Task</th><th>Category</th><th class="num">Baseline</th><th class="num">Candidate</th><th class="num">Δ</th><th>95% interval</th><th title="Does this task alone show a real change? Per-task samples are small, so most are unclear.">Verdict</th></tr></thead>
      <tbody>
        <tr v-for="t in pager.slice.value" :key="t.task_id">
          <td><RouterLink :to="{ name: 'experiment', params: { id: experimentId }, query: { tab: 'trials', task: t.task_id } }">{{ t.task_id }}</RouterLink> <span v-if="t.judge" class="chip b-warn">judge</span></td>
          <td class="muted">{{ t.category }}</td><td class="num">{{ t.a.passes }}/{{ t.a.n }}</td><td class="num">{{ t.b.passes }}/{{ t.b.n }}</td>
          <td class="num">{{ pp(t.delta, 0) }}</td><td class="muted nowrap">{{ pp(t.ci[0], 0) }} to {{ pp(t.ci[1], 0) }}</td><td><span class="badge" :class="tone(t)" :title="toneHint(t)">{{ toneText(t) }}</span></td>
        </tr>
        <tr v-if="!rows.length"><td colspan="7" class="muted">No differing tasks.</td></tr>
      </tbody>
    </table>
    <Pager v-model:page="pager.page.value" v-model:size="pager.size.value" :total="pager.total.value" />
    <div class="hint">Per-task intervals are wide (few trials). Treat flags as leads, not findings.</div>
  </div>
</template>
