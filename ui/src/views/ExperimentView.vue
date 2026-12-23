<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import ComparisonCard from '../components/ComparisonCard.vue';
import ForestPlot from '../components/ForestPlot.vue';
import ProgressBar from '../components/ProgressBar.vue';
import DesignMatrix from '../components/DesignMatrix.vue';
import HypothesisCard from '../components/HypothesisCard.vue';
import { ciText, compact, dt, expCode, pct, secs, usd } from '../format';
import type { Analysis, ExperimentDetail, TrialRow } from '../types';

const props = defineProps<{ id: string }>();
const route = useRoute();
const router = useRouter();
const exp = ref<ExperimentDetail | null>(null);
const analysis = ref<Analysis | null>(null);
const trials = ref<TrialRow[]>([]);
const error = ref('');
const baseline = ref<string | undefined>();
const tab = ref<'results' | 'compare' | 'trials'>((route.query.tab as 'results' | 'compare' | 'trials') ?? 'results');
const f = ref({ config: '', task: (route.query.task as string) ?? '', status: '', verdict: '' });
let timer: ReturnType<typeof setInterval>;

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
  trials.value = await api.trials(props.id, { config: f.value.config, task: f.value.task, status: f.value.status });
}
async function refresh() {
  await loadProgress();
  if (tab.value !== 'trials') await loadAnalysis(); else await loadTrials();
}
onMounted(async () => { await refresh(); timer = setInterval(() => { if (running.value) refresh(); }, 6000); });
onBeforeUnmount(() => clearInterval(timer));
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); refresh(); });
watch(() => [f.value.config, f.value.task, f.value.status], loadTrials);
watch(baseline, (b, old) => { if (old !== undefined && b !== analysis.value?.baseline?.hash) loadAnalysis(); });

const shownTrials = computed(() => trials.value.filter((t) => !f.value.verdict || (f.value.verdict === 'pass' ? t.passed === true : f.value.verdict === 'fail' ? t.passed === false && t.status === 'done' : false)));
const forest = computed(() => (analysis.value?.leaderboard ?? []).filter((l) => l.pass_rate).map((l) => ({ label: l.label, ...l.pass_rate!, note: `${l.n_done} scored trials` })));
const cancel = async () => { if (confirm('Cancel all pending trials of this experiment? Finished trials are kept.')) { await api.cancel(props.id); await refresh(); } };
const errorsTotal = computed(() => analysis.value?.leaderboard.reduce((a, l) => a + l.n_error, 0) ?? 0);
</script>

<template>
  <div v-if="error && !exp" class="alert err">{{ error }}</div>
  <template v-if="exp">
    <div class="page-head">
      <div>
        <p class="sub crumbs"><RouterLink to="/experiments">Experiments</RouterLink> / {{ expCode(exp.seq) }}</p>
        <h1><span class="code">{{ expCode(exp.seq) }}</span> {{ exp.name }}</h1>
        <p class="sub">created {{ dt(exp.created_at) }} · <span class="mono" :title="exp.id">id {{ exp.id.slice(0, 8) }}</span></p>
      </div>
      <div class="row">
        <a class="btn small" :href="api.exportUrl(id, 'csv')">Export CSV</a><a class="btn small" :href="api.exportUrl(id, 'json')">Export JSON</a>
        <a class="btn small" :href="api.analysisUrl(id, baseline)">Analysis JSON</a>
        <button v-if="running" class="btn small danger" @click="cancel">Cancel</button>
      </div>
    </div>
    <div v-if="route.query.launched && running" class="alert info">Launched. Trials are queued and workers pick them up automatically; this page refreshes itself. You can also follow progress on the <RouterLink to="/dashboard">dashboard</RouterLink>.</div>
    <DesignMatrix :configs="exp.configs" :n-tasks="exp.configs[0]?.n_tasks ?? 0" :n-trials="exp.n_trials" />
    <HypothesisCard :text="exp.hypothesis" />
    <div class="card">
      <div class="row"><b>{{ count('done') + count('error') + count('cancelled') }} / {{ total }}</b> trials finished
        <span v-if="running" class="badge b-warn">running</span><span v-else-if="exp.cancelled" class="badge b-neutral">cancelled</span><span v-else class="badge b-good">finished</span>
        <span class="spacer" /><span class="muted">{{ count('done') }} scored · {{ count('running') }} running · {{ count('pending') }} queued · {{ count('error') }} infra errors</span></div>
      <ProgressBar :done="count('done')" :error="count('error')" :running="count('running')" :total="total" style="margin-top: 8px" />
      <div v-if="running" class="hint">Numbers below are provisional until all trials finish. They refresh automatically.</div>
    </div>

    <div class="tabs"><button :class="{ on: tab === 'results' }" @click="tab = 'results'">Results</button><button :class="{ on: tab === 'compare' }" @click="tab = 'compare'">Compare</button><button :class="{ on: tab === 'trials' }" @click="tab = 'trials'">Trials</button></div>

    <template v-if="tab === 'results' && analysis">
      <div v-if="errorsTotal" class="alert warn">{{ errorsTotal }} trial(s) failed for infrastructure reasons (provider outage, grader outage, …) and are <b>excluded</b> from every score below. See the “Infra errors” column to check that no config lost many more than another.</div>
      <div class="card"><h2>Pass rate by config <span class="muted" style="font-weight: 400">(95% interval over tasks)</span></h2>
        <ForestPlot :rows="forest" :domain="[0, 1]" :format="(n: number) => (n * 100).toFixed(0) + '%'" :label-width="210" />
        <div class="hint">Interval = {{ analysis.method.ci }}. Overlapping intervals here do not by themselves mean “no difference”: configs ran the same tasks, so the paired comparison (next tab) is more sensitive.</div></div>
      <div class="card" style="padding: 0; overflow-x: auto">
        <table>
          <thead><tr><th>Config</th><th class="num">Pass rate</th><th class="num">Mean score</th><th class="num">$ / trial</th><th class="num">$ / pass</th><th class="num">Latency p50 / p95</th><th class="num">Tokens / trial</th><th class="num">Flaky tasks</th><th class="num">Infra errors</th></tr></thead>
          <tbody>
            <tr v-for="l in analysis.leaderboard" :key="l.config_hash">
              <td><b>{{ l.label }}</b><div class="hint">{{ l.harness }} · {{ l.model }}</div></td>
              <td class="num">{{ ciText(l.pass_rate) }}</td><td class="num">{{ l.mean_score ? l.mean_score.est.toFixed(3) : '–' }}</td>
              <td class="num">{{ usd(l.cost_per_trial) }}</td><td class="num">{{ l.cost_per_pass ? usd(l.cost_per_pass.est) : '–' }}</td>
              <td class="num">{{ l.latency_s ? `${secs(l.latency_s.p50)} / ${secs(l.latency_s.p95)}` : '–' }}</td><td class="num">{{ compact(l.tokens_per_trial) }}</td>
              <td class="num" :title="`always pass ${l.task_mix.always_pass}, always fail ${l.task_mix.always_fail}, mixed ${l.task_mix.mixed}`">{{ pct(l.flaky_fraction, 0) }}</td>
              <td class="num" :class="{ bad: l.n_error > 0 }">{{ l.n_error }}<span class="muted" v-if="l.n_error"> ({{ pct(l.infra_error_rate, 0) }})</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="hint">“Flaky tasks” = share of tasks where the same config sometimes passes and sometimes fails: direct evidence of run-to-run noise. Cost excludes LLM-judge spend ({{ usd(analysis.leaderboard.reduce((a, l) => a + l.judge_cost_total, 0)) }} total in this experiment).</div>
    </template>

    <template v-if="tab === 'compare' && analysis">
      <div class="card row">
        <span><b>Baseline:</b></span>
        <select v-model="baseline" style="width: 280px"><option v-for="l in analysis.leaderboard" :key="l.config_hash" :value="l.config_hash">{{ l.label }}</option></select>
        <span class="muted">Every other config is compared to this one on the same tasks (paired).</span>
      </div>
      <ComparisonCard v-for="c in analysis.comparisons" :key="c.candidate.hash" :cmp="c" :experiment-id="id" />
      <div v-if="!analysis.comparisons.length" class="muted">Add a second config to compare.</div>
      <div class="card"><h3>Method</h3><table><tbody><tr v-for="(v, k) in analysis.method" :key="k"><td class="muted nowrap">{{ String(k).replace(/_/g, ' ') }}</td><td>{{ v }}</td></tr></tbody></table></div>
    </template>

    <template v-if="tab === 'trials'">
      <div class="card row">
        <select v-model="f.config" style="width: 240px"><option value="">All configs</option><option v-for="c in exp.configs" :key="c.config_hash" :value="c.config_hash">{{ c.label }}</option></select>
        <input v-model="f.task" type="text" placeholder="task id" style="width: 220px" />
        <select v-model="f.status" style="width: 150px"><option value="">Any status</option><option>done</option><option>error</option><option>pending</option><option>running</option></select>
        <select v-model="f.verdict" style="width: 150px"><option value="">Pass or fail</option><option value="pass">Passed</option><option value="fail">Failed</option></select>
        <span class="muted">{{ shownTrials.length }} trials</span>
      </div>
      <div class="card" style="padding: 0; overflow-x: auto">
        <table>
          <thead><tr><th>Task</th><th>Config</th><th class="num">#</th><th>Result</th><th>Outcome</th><th class="num">Score</th><th class="num">Tries</th><th class="num">Cost</th><th class="num">Time</th><th class="num">Tokens</th><th /></tr></thead>
          <tbody>
            <tr v-for="t in shownTrials" :key="t.id" class="click" @click="router.push(`/trials/${t.id}`)">
              <td>{{ t.task_id }}</td><td>{{ t.config }}</td><td class="num">{{ t.trial_index }}</td>
              <td><span v-if="t.status === 'done'" class="badge" :class="t.passed ? 'b-good' : 'b-bad'">{{ t.passed ? 'pass' : 'fail' }}</span><span v-else class="badge" :class="t.status === 'error' ? 'b-bad' : 'b-neutral'">{{ t.status }}</span></td>
              <td class="muted">{{ t.outcome ?? t.error_class ?? '' }}</td><td class="num">{{ t.score?.toFixed(2) ?? '–' }}</td><td class="num">{{ t.attempts }}</td>
              <td class="num">{{ usd(t.usage?.cost_usd) }}</td><td class="num">{{ secs(t.usage?.latency_s) }}</td><td class="num">{{ compact((t.usage?.input_tokens ?? 0) + (t.usage?.output_tokens ?? 0)) }}</td>
              <td><RouterLink :to="`/trials/${t.id}`" @click.stop>inspect</RouterLink></td>
            </tr>
            <tr v-if="!shownTrials.length"><td colspan="11" class="muted" style="padding: 20px">No trials match.</td></tr>
          </tbody>
        </table>
      </div>
    </template>
  </template>
</template>
