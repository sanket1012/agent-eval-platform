<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import PageHeader from '../components/PageHeader.vue';
import Pager from '../components/Pager.vue';
import { usePager } from '../pager';
import ComparePanel from '../components/ComparePanel.vue';
import ToolUsePanel from '../components/ToolUsePanel.vue';
import JudgePanel from '../components/JudgePanel.vue';
import SuccessPanel from '../components/SuccessPanel.vue';
import ForestPlot from '../components/ForestPlot.vue';
import MiniBar from '../components/MiniBar.vue';
import InfoTip from '../components/InfoTip.vue';
import SortTh from '../components/SortTh.vue';
import { useSort } from '../sort';
import StackBar from '../components/StackBar.vue';
import { CAUSE_COLOR } from '../causes';
import ProgressBar from '../components/ProgressBar.vue';
import DesignMatrix from '../components/DesignMatrix.vue';
import HypothesisCard from '../components/HypothesisCard.vue';
import { ciText, compact, dt, expCode, pctv, secs, usd } from '../format';
import type { Analysis, CauseKey, Diagnosis, ExperimentDetail, TaskRow, TrialRow } from '../types';

const props = defineProps<{ id: string }>();
const route = useRoute();
const router = useRouter();
const exp = ref<ExperimentDetail | null>(null);
const analysis = ref<Analysis | null>(null);
const trials = ref<TrialRow[]>([]);
const trialsAll = ref<TrialRow[]>([]);
const error = ref('');
const baseline = ref<string | undefined>();
const baselineRate = computed(() => analysis.value?.leaderboard.find((l) => l.config_hash === (baseline.value ?? analysis.value?.baseline?.hash))?.pass_rate?.est ?? null);
type Tab = 'results' | 'compare' | 'cost' | 'tools' | 'judge' | 'diagnosis' | 'trials' | 'setup';
const tab = ref<Tab>((route.query.tab as Tab) ?? 'results');
const diag = ref<Diagnosis | null>(null);
const taskCat = ref<Record<string, string>>({});
const openTask = ref<string | null>(null);
const f = ref({ config: '', task: (route.query.task as string) ?? '', status: '', verdict: '' });
let timer: ReturnType<typeof setInterval>;

const resCols = [{ k: 'cost_usd', fmt: usd }, { k: 'latency_s', fmt: secs }, { k: 'tokens', fmt: compact }, { k: 'steps', fmt: (n: number) => n.toFixed(1) }] as const;
// Each bar column is scaled to its largest value. Lower is better for all four: lowest third green, highest third red, the rest blue;
// when the configs are within 5% of each other nothing is called best or worst.
const costCols = computed(() => {
  const ls = analysis.value?.leaderboard ?? [];
  const col = (f: (l: (typeof ls)[number]) => number | null | undefined) => {
    const v = ls.map(f).filter((x): x is number => x != null);
    return { max: Math.max(0, ...v), min: v.length ? Math.min(...v) : 0 };
  };
  return { cost: col((l) => l.cost_per_trial), time: col((l) => l.latency_s?.mean), tokens: col((l) => l.tokens_per_trial), steps: col((l) => l.steps_per_trial) };
});
const tone = (v: number | null | undefined, c: { min: number; max: number }): 'good' | 'mid' | 'bad' => {
  if (v == null || !(c.max > 0) || c.max <= c.min * 1.05) return 'mid';
  const t = (v - c.min) / (c.max - c.min);
  return t <= 1 / 3 ? 'good' : t >= 2 / 3 ? 'bad' : 'mid';
};
const count = (s: string) => exp.value?.progress.find((p) => p.status === s)?.n ?? 0;
const total = computed(() => exp.value?.progress.reduce((a, p) => a + p.n, 0) ?? 0);
const running = computed(() => !!exp.value && !exp.value.cancelled && count('pending') + count('running') > 0);

async function loadProgress() {
  try { exp.value = await api.experiment(props.id); error.value = ''; } catch (e) { error.value = (e as Error).message; }
}
async function loadAnalysis() {
  try { analysis.value = await api.analysis(props.id, baseline.value); if (!baseline.value) baseline.value = analysis.value.baseline?.hash; } catch (e) { error.value = (e as Error).message; }
}
async function loadTrials() {
  if (!trialsAll.value.length) trialsAll.value = await api.trials(props.id, {});
  trials.value = await api.trials(props.id, { config: f.value.config, task: f.value.task, status: f.value.status });
}
async function loadDiagnosis() { diag.value = await api.diagnosis(props.id); }
async function refresh() {
  await loadProgress();
  if (tab.value === 'trials') await loadTrials(); else if (tab.value === 'diagnosis') await loadDiagnosis(); else if (tab.value !== 'setup') await loadAnalysis();
}
onMounted(async () => {
  api.tasks().then((ts: TaskRow[]) => { taskCat.value = Object.fromEntries(ts.map((x) => [x.id, x.category])); }).catch(() => {});
  await refresh(); timer = setInterval(() => { if (running.value) refresh(); }, 6000); });
onBeforeUnmount(() => clearInterval(timer));
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); refresh(); });
// Links on this page that point at this same page (Per-Task Results -> Trials filtered by task) only change the URL query;
// the component is reused, so the tab and the filter must follow the query, and the query must follow the filter.
watch(() => route.query.tab, (q) => { if (q && q !== tab.value) tab.value = q as Tab; });
watch(() => route.query.task, (q) => { const v = (q as string) ?? ''; if (v !== f.value.task) f.value.task = v; });
watch(() => f.value.task, (v) => { if (((route.query.task as string) ?? '') !== v) router.replace({ query: { ...route.query, task: v || undefined } }); });
watch(() => [f.value.config, f.value.task, f.value.status], loadTrials);
watch(baseline, (b, old) => { if (old !== undefined && b !== analysis.value?.baseline?.hash) loadAnalysis(); });

const taskOptions = computed(() => {
  const ids = [...new Set(trialsAll.value.map((t) => t.task_id))].sort();
  const g: Record<string, string[]> = {};
  for (const id of ids) (g[taskCat.value[id] ?? 'other'] ??= []).push(id);
  return Object.entries(g).sort((a, b) => a[0].localeCompare(b[0]));
});
const shownTrials = computed(() => trials.value.filter((t) => !f.value.verdict || (f.value.verdict === 'pass' ? t.passed === true : f.value.verdict === 'fail' ? t.passed === false && t.status === 'done' : false)));
const trialSort = useSort(() => shownTrials.value, {
  task: (t) => t.task_id, config: (t) => t.config, trial: (t) => t.trial_index,
  result: (t) => (t.status === 'done' ? (t.passed ? 'Passed' : 'Failed') : t.status), ended: (t) => (t.outcome ?? t.error_class ?? ''),
});
const trialPager = usePager(trialSort.sorted);
const forest = computed(() => (analysis.value?.leaderboard ?? []).filter((l) => l.pass_rate).map((l) => ({ label: l.label, ...l.pass_rate!, note: `${l.n_done} scored trials` })));
const cancel = async () => { if (confirm('Cancel all pending trials of this experiment? Finished trials are kept.')) { await api.cancel(props.id); await refresh(); } };
const cfgLabel = (h: string) => diag.value?.configs.find((c) => c.config_hash === h)?.label ?? h.slice(0, 7);
const diagTasks = computed(() => diag.value?.tasks ?? []);
// Click-to-sort for the per-config tables (same rows, separate sort state per table).
const leaderSort = useSort(() => analysis.value?.leaderboard ?? [], {
  label: (l) => l.label, agent: (l) => l.pass_rate?.est, e2e: (l) => l.system_pass_rate?.est, passed: (l) => (l.n_done ? l.n_passed / l.n_done : null),
  tasks: (l) => l.task_mix.always_pass, score: (l) => l.mean_score?.est, errors: (l) => l.n_error,
});
const costSort = useSort(() => analysis.value?.leaderboard ?? [], {
  label: (l) => l.label, total: (l) => l.cost_total, trial: (l) => l.cost_per_trial, pass: (l) => l.cost_per_pass?.est, mean: (l) => l.latency_s?.mean,
  p50: (l) => l.latency_s?.p50, p95: (l) => l.latency_s?.p95, tokens: (l) => l.tokens_per_trial, steps: (l) => l.steps_per_trial,
});
const resSort = useSort(() => analysis.value?.comparisons ?? [], (k) => (k === 'label' ? (c) => c.candidate.label : (c) => c.resources[k as 'cost_usd']?.delta.est));
const diagConfigSort = useSort(() => diag.value?.configs ?? [], {
  label: (c) => c.label, failed: (c) => (c.n_scored ? c.n_failed / c.n_scored : null),
});
const diagTaskSort = useSort(() => diagTasks.value, (k) => {
  if (k === 'task') return (t) => t.task_id;
  if (k === 'category') return (t) => t.category;
  if (k.startsWith('cfg:')) return (t) => t.per_config.find((p) => p.config_hash === k.slice(4))?.failed;
});
const diagPager = usePager(diagTaskSort.sorted);
const failedFor = (taskId: string) => (diag.value?.trials ?? []).filter((t) => t.task_id === taskId);
const causeSegs = (by: Partial<Record<CauseKey, number>>) => causeChips(by).map(([k, n]) => ({ value: n, label: diag.value?.causes[k].label ?? k, color: CAUSE_COLOR[k] }));
const causeChips = (by: Partial<Record<CauseKey, number>>) => Object.entries(by).sort((a, b) => b[1]! - a[1]!) as [CauseKey, number][];
const goTrials = (task: string) => { f.value.task = task; f.value.status = ''; tab.value = 'trials'; };
</script>

<template>
  <div v-if="error && !exp" class="alert err">{{ error }}</div>
  <template v-if="exp">
    <PageHeader back="/experiments">
      <template #title><span class="code">{{ expCode(exp.seq) }}</span>{{ exp.name }}</template>
      <template #caption>created {{ dt(exp.created_at) }} · <span class="mono" :title="exp.id">id {{ exp.id.slice(0, 8) }}</span></template>
      <a class="btn small" :href="api.exportUrl(id, 'csv')">Export CSV</a><a class="btn small" :href="api.exportUrl(id, 'json')">Export JSON</a>
      <a class="btn small" :href="api.analysisUrl(id, baseline)">Analysis JSON</a>
      <button v-if="running" class="btn small danger" @click="cancel">Cancel</button>
    </PageHeader>
    <div class="page-content">
    <div v-if="route.query.launched && running" class="alert info">Launched. Trials are queued; this page updates itself.</div>
    <!-- Progress only matters while trials are running; once finished, only surface what is off. -->
    <div v-if="running" class="card">
      <div class="row"><b>{{ count('done') + count('error') + count('cancelled') }} / {{ total }}</b> trials finished <span class="badge b-warn">running</span><InfoTip>Provisional until all trials finish.</InfoTip>
        <span class="spacer" /><span class="muted">{{ count('done') }} scored · {{ count('running') }} running · {{ count('pending') }} queued<template v-if="count('error')"> · <span class="bad">{{ count('error') }} infra errors</span></template></span></div>
      <ProgressBar :done="count('done')" :error="count('error')" :running="count('running')" :total="total" style="margin-top: 8px" />
      
    </div>
    <div v-else-if="exp.cancelled || count('error') || count('done') < total" class="alert warn">
      <template v-if="exp.cancelled">Cancelled. </template>{{ count('done') }} of {{ total }} trials scored<template v-if="count('error')"> · {{ count('error') }} infra errors</template>.
    </div>

    <div class="tabs pinned"><button :class="{ on: tab === 'results' }" @click="tab = 'results'">Results</button><button :class="{ on: tab === 'compare' }" @click="tab = 'compare'">Compare</button><button :class="{ on: tab === 'cost' }" @click="tab = 'cost'">Cost &amp; speed</button><button v-if="analysis?.tool_use" :class="{ on: tab === 'tools' }" @click="tab = 'tools'">Tool use</button><button v-if="analysis?.judge" :class="{ on: tab === 'judge' }" @click="tab = 'judge'">Judge</button><button :class="{ on: tab === 'diagnosis' }" @click="tab = 'diagnosis'">Diagnosis</button><button :class="{ on: tab === 'trials' }" @click="tab = 'trials'">Trials</button><button :class="{ on: tab === 'setup' }" @click="tab = 'setup'">Setup</button>
      <label v-if="tab === 'compare' && analysis" class="baseline-pick"><span class="bl">Baseline</span><select v-model="baseline"><option v-for="l in analysis.leaderboard" :key="l.config_hash" :value="l.config_hash">{{ l.label }}</option></select><b>{{ pctv(baselineRate) }}%</b><InfoTip>Every other config on this tab is measured against this one, on the same tasks. Pick any config. The percentage is its agent success.</InfoTip></label></div>

    <template v-if="tab === 'setup'">
      <DesignMatrix :configs="exp.configs" :n-tasks="exp.configs[0]?.n_tasks ?? 0" :n-trials="exp.n_trials" />
      <HypothesisCard :text="exp.hypothesis" />
    </template>

    <template v-if="tab === 'results' && analysis">
      <div class="card"><h2>Agent Success by Config, % <span class="muted" style="font-weight: 400">(95% interval over tasks)</span><InfoTip>Overlap here does not mean “no difference”: see the paired Compare tab.</InfoTip></h2>
        <ForestPlot :rows="forest" :domain="[0, 1]" :format="(n: number) => (n * 100).toFixed(0)" :label-width="210" />
        </div>
      <div class="card flush">
        <table class="wrap-head">
          <thead><tr>
            <SortTh :s="leaderSort.state" k="label">Config</SortTh>
            <SortTh :s="leaderSort.state" k="agent" class="num" title="Agent success: passed ÷ scored trials per task, averaged over tasks, with a 95% interval. Every task counts equally. Infrastructure failures are not in the denominator.">Agent success, % (95% interval)</SortTh>
            <SortTh :s="leaderSort.state" k="e2e" class="num" title="End-to-end success: passed ÷ all finalized trials per task, averaged over tasks. Infrastructure failures that survived every retry count as not successful.">End-to-end success, % (95% interval)</SortTh>
            <SortTh :s="leaderSort.state" k="passed" title="Scored trials that passed, out of all scored trials">Trials passed</SortTh>
            <SortTh :s="leaderSort.state" k="tasks" title="Tasks the config passed in every trial (green) / in some trials (amber) / in none (red). Sorts by tasks passed every time.">Tasks: always / sometimes / never</SortTh>
            <SortTh :s="leaderSort.state" k="score" class="num">Mean score</SortTh><SortTh :s="leaderSort.state" k="errors" class="num" title="Trials that infrastructure never let finish (after every retry). Excluded from agent success, counted as failures in end-to-end success.">Infra errors</SortTh>
          </tr></thead>
          <tbody>
            <tr v-for="l in leaderSort.sorted.value" :key="l.config_hash">
              <td><b>{{ l.label }}</b><div class="hint">{{ l.harness }} · {{ l.model }}</div></td>
              <td class="num">{{ ciText(l.pass_rate, pctv) }}<div class="hint">{{ l.success.agent.num }} / {{ l.success.agent.den }} scored</div></td>
              <td class="num">{{ ciText(l.system_pass_rate, pctv) }}<div class="hint">{{ l.success.system.num }} / {{ l.success.system.den }} finalized</div></td>
              <td style="min-width: 110px"><MiniBar :value="l.n_passed" :max="l.n_done"><b>{{ l.n_passed }}</b> / {{ l.n_done }}</MiniBar></td>
              <td style="min-width: 150px"><StackBar :segments="[{ value: l.task_mix.always_pass, tone: 'good', label: 'always pass' }, { value: l.task_mix.mixed, tone: 'warn', label: 'sometimes' }, { value: l.task_mix.always_fail, tone: 'bad', label: 'never' }]" /><div class="hint" style="margin-top: 2px">of {{ l.n_tasks }} tasks</div></td>
              <td class="num">{{ l.mean_score ? l.mean_score.est.toFixed(3) : '–' }}</td>
              <td class="num" :class="{ bad: l.n_error > 0 }">{{ l.n_error }}<div v-if="l.n_error" class="hint">of {{ l.success.infra.den }} finalized</div><div v-if="l.success.attempts.retried_trials" class="hint">{{ l.success.attempts.retried_trials }} retried</div></td>
            </tr>
          </tbody>
        </table>
      </div>
      <SuccessPanel :analysis="analysis" />
    </template>

    <template v-if="tab === 'compare' && analysis">
      <ComparePanel :comparisons="analysis.comparisons" :leaderboard="analysis.leaderboard" :reference="baseline ?? analysis.baseline?.hash ?? ''" :experiment-id="id" />
      <div class="card flush"><div class="card-head"><h2>How This Was Computed</h2></div><table class="plain"><tbody><tr v-for="(v, k) in analysis.method" :key="k"><td class="muted nowrap">{{ String(k).replace(/_/g, ' ') }}</td><td>{{ v }}</td></tr></tbody></table></div>
    </template>

    <template v-if="tab === 'cost' && analysis">
      <div class="card flush">
        <div class="card-head"><h2>Cost and Speed per Config<InfoTip>Bars are scaled to the largest config in each column; green = lowest, red = highest, blue = in between (lower is better). Agent spend only. The judge costs {{ usd(analysis.leaderboard.reduce((a, l) => a + l.judge_cost_total, 0)) }} in total and is not charged to any config.</InfoTip></h2></div>
        <table>
          <thead><tr><SortTh :s="costSort.state" k="label">Config</SortTh><SortTh :s="costSort.state" k="total" class="num">Agent cost (total)</SortTh><SortTh :s="costSort.state" k="trial" class="num">$ / trial</SortTh><SortTh :s="costSort.state" k="pass" class="num">$ / pass</SortTh><SortTh :s="costSort.state" k="mean" class="num">Latency mean</SortTh><SortTh :s="costSort.state" k="p50" class="num">p50</SortTh><SortTh :s="costSort.state" k="p95" class="num">p95</SortTh><SortTh :s="costSort.state" k="tokens" class="num">Tokens / trial</SortTh><SortTh :s="costSort.state" k="steps" class="num">Steps / trial</SortTh></tr></thead>
          <tbody>
            <tr v-for="l in costSort.sorted.value" :key="l.config_hash">
              <td><b>{{ l.label }}</b><div class="hint">{{ l.n_done }} scored trials</div></td>
              <td class="num">{{ usd(l.cost_total) }}</td>
              <td><MiniBar :value="l.cost_per_trial" :max="costCols.cost.max" :tone="tone(l.cost_per_trial, costCols.cost)">{{ usd(l.cost_per_trial) }}</MiniBar></td>
              <td class="num">{{ l.cost_per_pass ? usd(l.cost_per_pass.est) : '–' }}</td>
              <td><MiniBar :value="l.latency_s?.mean" :max="costCols.time.max" :tone="tone(l.latency_s?.mean, costCols.time)">{{ secs(l.latency_s?.mean) }}</MiniBar></td>
              <td class="num">{{ secs(l.latency_s?.p50) }}</td><td class="num">{{ secs(l.latency_s?.p95) }}</td>
              <td><MiniBar :value="l.tokens_per_trial" :max="costCols.tokens.max" :tone="tone(l.tokens_per_trial, costCols.tokens)">{{ compact(l.tokens_per_trial) }}</MiniBar></td>
              <td><MiniBar :value="l.steps_per_trial" :max="costCols.steps.max" :tone="tone(l.steps_per_trial, costCols.steps)">{{ l.steps_per_trial == null ? '–' : l.steps_per_trial.toFixed(1) }}</MiniBar></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card flush" v-if="analysis.comparisons.length">
        <div class="card-head"><select v-model="baseline" style="width: 260px"><option v-for="l in analysis.leaderboard" :key="l.config_hash" :value="l.config_hash">{{ l.label }}</option></select><InfoTip>Paired on the same tasks, with a 95% interval. Red = significantly more, green = significantly less.</InfoTip></div>
        <table>
          <thead><tr><SortTh :s="resSort.state" k="label">Config</SortTh><SortTh :s="resSort.state" k="cost_usd" class="num" title="Sorts by the change versus the baseline">Cost / trial</SortTh><SortTh :s="resSort.state" k="latency_s" class="num">Latency / trial</SortTh><SortTh :s="resSort.state" k="tokens" class="num">Tokens / trial</SortTh><SortTh :s="resSort.state" k="steps" class="num">Steps / trial</SortTh></tr></thead>
          <tbody>
            <tr v-for="c in resSort.sorted.value" :key="c.candidate.hash">
              <td><b>{{ c.candidate.label }}</b></td>
              <td v-for="m in resCols" :key="m.k" class="num">
                <template v-if="c.resources[m.k]">
                  <b :class="c.resources[m.k]!.delta.lo > 0 ? 'bad' : c.resources[m.k]!.delta.hi < 0 ? 'good' : ''">{{ c.resources[m.k]!.delta.est >= 0 ? '+' : '−' }}{{ m.fmt(Math.abs(c.resources[m.k]!.delta.est)) }}</b>
                  <div class="hint">{{ m.fmt(c.resources[m.k]!.delta.lo) }} to {{ m.fmt(c.resources[m.k]!.delta.hi) }}</div>
                </template><template v-else>–</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="tab === 'tools' && analysis">
      <div class="card row">
        <label class="inline-select">Compare against<select v-model="baseline" style="width: 280px"><option v-for="l in analysis.leaderboard" :key="l.config_hash" :value="l.config_hash">{{ l.label }}</option></select></label>
      </div>
      <ToolUsePanel :analysis="analysis" :reference="baseline ?? ''" />
    </template>

    <template v-if="tab === 'judge' && analysis">
      <div class="card row">
        <label class="inline-select">Compare against<select v-model="baseline" style="width: 280px"><option v-for="l in analysis.leaderboard" :key="l.config_hash" :value="l.config_hash">{{ l.label }}</option></select></label>
      </div>
      <JudgePanel :analysis="analysis" />
    </template>

    <template v-if="tab === 'diagnosis'">
      <div v-if="!diag" class="muted">Loading…</div>
      <template v-else>
        <div class="card flush">
          <div class="card-head"><h2>Failures by Config<InfoTip>Why trials failed, grouped by cause. Rule-based, so treat the labels as a guide; open any trial to read what happened.</InfoTip></h2></div>
          <table>
            <thead><tr><SortTh :s="diagConfigSort.state" k="label">Config</SortTh><SortTh :s="diagConfigSort.state" k="failed">Failed / scored</SortTh><th>Causes</th></tr></thead>
            <tbody>
              <tr v-for="c in diagConfigSort.sorted.value" :key="c.config_hash">
                <td><b>{{ c.label }}</b></td>
                <td style="min-width: 150px"><MiniBar :value="c.n_failed" :max="c.n_scored" tone="bad"><b>{{ c.n_failed }}</b> / {{ c.n_scored }}</MiniBar></td>
                <td style="min-width: 260px">
                  <StackBar v-if="c.n_failed" :segments="causeSegs(c.by_cause)" />
                  <div v-if="c.n_failed" class="causes"><span v-for="[k, n] in causeChips(c.by_cause)" :key="k" class="cause-key" :title="diag.causes[k].hint"><i :style="{ background: CAUSE_COLOR[k] }" />{{ diag.causes[k].label }} × {{ n }}</span></div>
                  <span v-else class="muted">No failures</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="card flush" v-if="diag.infra.some((i) => i.n)">
          <div class="card-head"><h2>Infrastructure Failures<InfoTip>Trials that never finished after every retry. They are not agent failures and are not in the causes above; they count as failures only in end-to-end success.</InfoTip></h2></div>
          <table>
            <thead><tr><th>Config</th><th class="num">Trials</th><th class="num">Attempts</th><th class="num" :title="diag.infra_categories.provider">Provider</th><th class="num" :title="diag.infra_categories.judge">Judge</th><th class="num" :title="diag.infra_categories.platform">Platform</th><th>Classes</th></tr></thead>
            <tbody><tr v-for="i in diag.infra" :key="i.config_hash">
              <td><b>{{ i.label }}</b></td><td class="num">{{ i.n }}</td><td class="num">{{ i.attempts }}</td>
              <td class="num">{{ i.by_category.provider }}</td><td class="num">{{ i.by_category.judge }}</td><td class="num">{{ i.by_category.platform }}</td>
              <td class="muted">{{ Object.entries(i.by_class).map(([k, n]) => `${k} × ${n}`).join(', ') || '–' }}</td>
            </tr></tbody>
          </table>
        </div>
        <div v-if="diag.contamination.length" class="alert action"><b>Check these passes.</b> A trial passed a memory/skill task under a config with that feature switched off:
          <div v-for="c in diag.contamination" :key="c.config_hash + c.task_id">{{ cfgLabel(c.config_hash) }} · {{ c.task_id }} · {{ c.passes }} pass(es)<span v-if="c.touched_library" class="bad"> · {{ c.touched_library }} read the skill library on disk (isolation bug)</span>.</div></div>
        <div v-else class="alert info" style="background: var(--good-bg); color: var(--good); border-color: var(--good-line)">Contamination check clear: no trial passed a memory/skill task without that feature switched on.</div>

        <div class="card flush">
          <div class="card-head"><h2>Tasks with Failures <span class="count">{{ diagTasks.length }}</span><InfoTip>Click a task to see which trials failed and why.</InfoTip></h2></div>
          <table>
            <thead><tr><SortTh :s="diagTaskSort.state" k="task">Task</SortTh><SortTh :s="diagTaskSort.state" k="category">Category</SortTh><SortTh v-for="c in diag.configs" :key="c.config_hash" :s="diagTaskSort.state" :k="`cfg:${c.config_hash}`" title="Sorts by failed trials">{{ c.label }}</SortTh></tr></thead>
            <tbody>
              <template v-for="t in diagPager.slice.value" :key="t.task_id">
                <tr class="click" @click="openTask = openTask === t.task_id ? null : t.task_id">
                  <td class="nowrap"><b>{{ t.task_id }}</b></td><td>{{ t.category }}</td>
                  <td v-for="p in t.per_config" :key="p.config_hash" style="min-width: 130px"><MiniBar :value="p.failed" :max="p.n" tone="bad"><span :class="{ muted: !p.failed }">{{ p.failed }} / {{ p.n }} failed</span></MiniBar></td>
                </tr>
                <tr v-if="openTask === t.task_id"><td :colspan="2 + diag.configs.length" style="background: var(--gray50); height: auto">
                  <table class="plain compact"><thead><tr><th>Config</th><th class="num">Trial</th><th>Cause</th><th>Detail</th><th /></tr></thead>
                    <tbody><tr v-for="x in failedFor(t.task_id)" :key="x.id"><td>{{ cfgLabel(x.config_hash) }}</td><td class="num">#{{ x.trial_index }}</td>
                      <td><span class="cause-key" :title="diag.causes[x.cause].hint"><i :style="{ background: CAUSE_COLOR[x.cause] }" />{{ diag.causes[x.cause].label }}</span></td><td class="muted">{{ x.detail }}</td>
                      <td class="num"><RouterLink class="btn small" :to="`/trials/${x.id}`">Open trial</RouterLink></td></tr></tbody></table>
                  <div style="padding: 8px 10px"><a href="#" @click.prevent="goTrials(t.task_id)">See all trials of this task →</a></div>
                </td></tr>
              </template>
              <tr v-if="!diagTasks.length"><td :colspan="2 + diag.configs.length" class="muted" style="padding: 20px">No failures in this experiment.</td></tr>
            </tbody>
          </table>
          <Pager v-model:page="diagPager.page.value" v-model:size="diagPager.size.value" :total="diagPager.total.value" />
        </div>
      </template>
    </template>

    <template v-if="tab === 'trials'">
      <div class="card row">
        <label class="inline-select">Config<select v-model="f.config"><option value="">All</option><option v-for="c in exp.configs" :key="c.config_hash" :value="c.config_hash">{{ c.label }}</option></select></label>
        <label class="inline-select">Task<select v-model="f.task"><option value="">All</option><optgroup v-for="[cat, ids] in taskOptions" :key="cat" :label="cat"><option v-for="id in ids" :key="id" :value="id">{{ id }}</option></optgroup></select></label>
        <label class="inline-select">Status<select v-model="f.status"><option value="">Any</option><option>done</option><option>error</option><option>pending</option><option>running</option></select></label>
        <label class="inline-select">Result<select v-model="f.verdict"><option value="">Any</option><option value="pass">Passed</option><option value="fail">Failed</option></select></label>
        <span class="spacer" /><span class="muted">{{ shownTrials.length }} trials</span>
      </div>
      <div class="card flush">
        <table>
          <thead><tr><SortTh :s="trialSort.state" k="task">Task</SortTh><SortTh :s="trialSort.state" k="config">Config</SortTh><SortTh :s="trialSort.state" k="trial" class="num">Trial</SortTh><SortTh :s="trialSort.state" k="result">Result</SortTh><SortTh :s="trialSort.state" k="ended">How it ended</SortTh><th /></tr></thead>
          <tbody>
            <tr v-for="t in trialPager.slice.value" :key="t.id" class="click" @click="router.push(`/trials/${t.id}`)">
              <td class="nowrap"><b>{{ t.task_id }}</b></td><td>{{ t.config }}</td><td class="num">#{{ t.trial_index }}</td>
              <td><span v-if="t.status === 'done'" class="badge" :class="t.passed ? 'b-good' : 'b-bad'">{{ t.passed ? 'Passed' : 'Failed' }}</span><span v-else class="badge" :class="t.status === 'error' ? 'b-bad' : 'b-neutral'">{{ t.status }}</span></td>
              <td class="muted">{{ t.outcome ? t.outcome.replace('_', ' ') : t.error_class ?? '' }}<span v-if="t.attempts > 1"> · {{ t.attempts }} attempts</span></td>
              <td class="num"><RouterLink class="btn small" :to="`/trials/${t.id}`" @click.stop>Open</RouterLink></td>
            </tr>
            <tr v-if="!shownTrials.length"><td colspan="6" class="muted" style="padding: 20px">No trials match.</td></tr>
          </tbody>
        </table>
        <Pager v-model:page="trialPager.page.value" v-model:size="trialPager.size.value" :total="trialPager.total.value" />
      </div>
    </template>
    </div>
  </template>
</template>

<style scoped>
.causes { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 5px; font-size: 12px; color: var(--ink2); }
.cause-key { display: inline-flex; align-items: center; gap: 5px; cursor: help; white-space: nowrap; }
.cause-key i { width: 10px; height: 10px; border-radius: 2px; flex: none; }
</style>
