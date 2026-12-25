<script setup lang="ts">
import Icon from '../components/Icon.vue';
import { DIMENSION_LABEL, DIMENSION_ORDER, failureReason, verdictOf, dimensionOf } from '../judge';
import PageHeader from '../components/PageHeader.vue';
import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '../api';
import { compact, dt, expCode, parseToolResult, secs, truncate, usd } from '../format';
import type { JudgeCriterionResult, TraceEvent, TrialDetail } from '../types';
import { NA, ratioText, TOOL_METRIC_INFO, TOOL_METRIC_KEYS } from '../toolUse';

const props = defineProps<{ id: string }>();
const t = ref<TrialDetail | null>(null);
const error = ref('');
const showResults = ref(true);
const tab = ref<'summary' | 'steps' | 'details'>('summary');
const open = ref(new Set<number>());   // seqs whose long output is expanded
const LIMIT = 1400;

onMounted(async () => { try { t.value = await api.trial(props.id); } catch (e) { error.value = (e as Error).message; } });

type Item =
  | { type: 'phase'; seq: number; phase: number; prompt: string }
  | { type: 'msg'; seq: number; phase: number; role: 'assistant' | 'user' | 'system'; content: string }
  | { type: 'tool'; seq: number; phase: number; call: TraceEvent; result?: TraceEvent }
  | { type: 'note'; seq: number; phase: number; label: string; ev: TraceEvent };

/** Merge each tool call with its result (matched by call id) so the timeline reads as "did X, got Y". */
const items = computed<Item[]>(() => {
  const evs = t.value?.events ?? [];
  const results = new Map<string, TraceEvent>();
  for (const e of evs) if (e.tool_call_id && e.kind !== 'tool_call') results.set(e.tool_call_id, e);
  const phasePrompt = new Map<number, string>();
  const out: Item[] = [];
  for (const e of evs) {
    if (e.kind === 'phase_start') { phasePrompt.set(e.phase, e.prompt ?? ''); out.push({ type: 'phase', seq: e.seq, phase: e.phase, prompt: e.prompt ?? '' }); }
    else if (e.kind === 'user_message') { if ((e.content ?? '') !== phasePrompt.get(e.phase)) out.push({ type: 'msg', seq: e.seq, phase: e.phase, role: 'user', content: e.content ?? '' }); }
    else if (e.kind === 'assistant_message') out.push({ type: 'msg', seq: e.seq, phase: e.phase, role: 'assistant', content: e.content ?? '' });
    else if (e.kind === 'system') out.push({ type: 'msg', seq: e.seq, phase: e.phase, role: 'system', content: e.content ?? '' });
    else if (e.kind === 'tool_call') out.push({ type: 'tool', seq: e.seq, phase: e.phase, call: e, result: results.get(e.tool_call_id ?? '') });
    else if (e.kind === 'memory_read') out.push({ type: 'note', seq: e.seq, phase: e.phase, label: 'Memory injected into the prompt', ev: e });
    else if (e.kind === 'error') out.push({ type: 'note', seq: e.seq, phase: e.phase, label: 'Harness error', ev: e });
    else if (e.kind === 'skill_list') out.push({ type: 'note', seq: e.seq, phase: e.phase, label: 'Skill list', ev: e });
    else if (!e.tool_call_id) out.push({ type: 'note', seq: e.seq, phase: e.phase, label: e.kind, ev: e });
  }
  return out;
});

const isErr = (i: Item) => i.type === 'tool' && !!(i.result?.is_error);
const nCalls = computed(() => items.value.filter((i) => i.type === 'tool').length);
const nErr = computed(() => items.value.filter(isErr).length);
const special = (r?: TraceEvent) => (r?.kind === 'memory_write' ? 'memory write' : r?.kind === 'skill_invoked' ? 'skill loaded' : r?.kind === 'memory_read' ? 'memory read' : '');

function args(a: unknown): string {
  if (a && typeof a === 'object' && typeof (a as any).command === 'string' && Object.keys(a as object).length === 1) return '$ ' + (a as any).command;
  return JSON.stringify(a, null, 2);
}
const clip = (seq: number, s: string) => (open.value.has(seq) ? { text: s, cut: 0 } : truncate(s, LIMIT));
const toggle = (seq: number) => { const s = new Set(open.value); s.has(seq) ? s.delete(seq) : s.add(seq); open.value = s; };
const u = computed(() => t.value?.usage);
/** What a grader checks, in one line: "plan.md must match /…/". graders[i] in the task lines up with grader_results[i]. */
function checks(i: number): string {
  const g = (t.value?.task?.graders?.[i] ?? {}) as Record<string, unknown>;
  const bits = [g.path && String(g.path), g.negate ? 'must NOT' : g.regex ? 'must' : '', g.regex && `match /${g.regex}/`, g.text && `contain "${g.text}"`, g.expected !== undefined && `equal ${JSON.stringify(g.expected)}`, g.files && `pass hidden tests (${Object.keys(g.files as object).join(', ')})`].filter(Boolean);
  return bits.join(' ');
}
const finalReply = computed(() => [...(t.value?.events ?? [])].reverse().find((e) => e.kind === 'assistant_message')?.content ?? '');
/** One plain sentence on what happened, so nobody has to read the trace to know the result. */
const verdict = computed(() => {
  const x = t.value;
  if (!x) return null;
  if (x.status === 'error') return { cls: 'other', icon: 'alert', title: 'Not scored: infrastructure error', text: `${x.error_class ?? 'error'}${x.error_message ? ': ' + x.error_message : ''}. This is a failure of our setup, not of the agent, so it is excluded from the results.` };
  if (x.status !== 'done') return { cls: 'other', icon: 'clock', title: `Not finished yet (${x.status})`, text: 'The result appears here when the trial completes.' };
  const gs = x.grader_results ?? [];
  const bad = gs.filter((g) => !g.passed);
  const lim = x.outcome && x.outcome !== 'completed' ? `The agent was stopped (${x.outcome.replace('_', ' ')}), which counts as a failure. ` : '';
  if (x.passed) return { cls: 'pass', icon: 'check', title: 'Passed', text: `${lim}${gs.length} of ${gs.length} checks passed (${gs.map((g) => g.grader).join(', ')}).` };
  const why = bad.map((g) => (g.grader === 'llm_judge' ? judgeWhy(g.details) : '')).filter(Boolean);
  return { cls: 'fail', icon: 'x', title: 'Failed', text: `${lim}${bad.length ? `Failed: ${gs.map((g, i) => (g.passed ? '' : `${g.grader}${checks(i) ? ' (' + checks(i) + ')' : ''}`)).filter(Boolean).join('; ')}.` : ''}${why.length ? ` The judge: ${why.join('; ')}.` : ''}` };
});
const judgeCriteria = (d: Record<string, any>) => (Array.isArray(d.criteria) ? (d.criteria as JudgeCriterionResult[]) : []);
/** Dimension scores a judge grader stored, in display order; absent on results from before dimensions existed. */
const judgeDims = (d: Record<string, any>) => DIMENSION_ORDER.filter((k) => d.dimensions?.[k]).map((k) => ({ k, ...(d.dimensions[k] as { passed: number; applicable: number; not_applicable: number; score: number | null }) }));
const verdictGlyph = (c: JudgeCriterionResult) => ({ pass: '✓', fail: '✗', not_applicable: '–' })[verdictOf(c)];
const verdictClass = (c: JudgeCriterionResult) => ({ pass: 'good', fail: 'bad', not_applicable: 'muted' })[verdictOf(c)];
const verdictWord = (c: JudgeCriterionResult) => ({ pass: 'pass', fail: 'fail', not_applicable: 'N/A' })[verdictOf(c)];
const judgeWhy = (d: Record<string, any>) => failureReason(judgeCriteria(d), d.failure, d.pass_threshold);
// tool_trace grading: how each call the agent made was classified (the worker labels them; older trials have no label and show as plain calls).
type CallClass = 'matched' | 'unnecessary' | 'invalid' | 'forbidden' | undefined;
const callTone = (c: CallClass) => (c === 'forbidden' || c === 'invalid' ? 'bad' : c === 'unnecessary' ? 'warn' : 'ok');
const callMark = (c: CallClass) => (c === 'forbidden' || c === 'invalid' ? '✗' : c === 'unnecessary' ? '!' : '✓');
const callNote = (c: { class?: CallClass; error?: boolean }) =>
  ({ unnecessary: 'unnecessary: no step of the expected trajectory needs it', invalid: 'rejected: invalid arguments', forbidden: 'forbidden call' } as Record<string, string>)[c.class ?? ''] ?? (c.error ? 'the tool returned an error' : '');
</script>

<template>
  <div v-if="error" class="alert err">{{ error }}</div>
  <template v-if="t">
    <PageHeader :back="`/experiments/${t.experiment_id}?tab=trials`">
      <template #title><span class="code">{{ expCode(t.experiment_seq) }}</span>{{ t.task_id }} <span class="muted" style="font-weight: 400">· trial {{ t.trial_index }}</span></template>
      <template #caption>{{ t.config.name }} v{{ t.config.version }} · {{ t.config.harness }} · {{ t.config.model }}</template>
    </PageHeader>
    <div class="page-content">
    <div v-if="verdict" class="card verdict" :class="verdict.cls">
      <div class="icon-box"><Icon :name="verdict.icon" :size="22" /></div>
      <div><h2>{{ verdict.title }}</h2><p class="lead" style="margin: 0">{{ verdict.text }}</p></div>
    </div>
    <div v-if="t.attempt_log.length" class="alert warn">This trial was retried after infrastructure errors: <span v-for="a in t.attempt_log" :key="a.attempt" class="chip b-warn">attempt {{ a.attempt }}: {{ a.error_class }}</span> Only the last attempt is graded.</div>

    <div class="tabs">
      <button :class="{ on: tab === 'summary' }" @click="tab = 'summary'">Summary</button>
      <button :class="{ on: tab === 'steps' }" @click="tab = 'steps'">Step by step <span class="count">{{ items.length }}</span></button>
      <button :class="{ on: tab === 'details' }" @click="tab = 'details'">Details</button>
    </div>

    <template v-if="tab === 'summary'">
      <div class="card stats">
        <div><span class="overline">Cost</span><div class="v">{{ usd(u?.cost_usd) }}</div><div v-if="u?.judge_cost_usd" class="hint">+ {{ usd(u.judge_cost_usd) }} judge</div></div>
        <div><span class="overline">Time</span><div class="v">{{ secs(u?.latency_s) }}</div></div>
        <div><span class="overline">Tokens in / out</span><div class="v">{{ compact(u?.input_tokens) }} / {{ compact(u?.output_tokens) }}</div></div>
        <div><span class="overline">Tool calls</span><div class="v">{{ nCalls }}<span v-if="nErr" class="bad"> ({{ nErr }} errors)</span></div></div>
        <div><span class="overline">Task</span><div class="v" style="font-size: 14px; font-weight: 500">{{ t.task?.description || t.task_id }}</div></div>
      </div>

    <div class="card">
      <h2>Grading</h2>
      <div v-if="!t.grader_results" class="muted">Not graded.</div>
      <div v-for="(g, gi) in t.grader_results ?? []" :key="gi" style="margin-bottom: 14px">
        <div class="row"><span class="badge" :class="g.passed ? 'b-good' : 'b-bad'">{{ g.passed ? 'pass' : 'fail' }}</span><b>{{ g.grader }}</b><span class="muted">score {{ g.score.toFixed(2) }}</span></div>
        <div v-if="checks(gi)" class="hint" style="margin-left: 2px">Checks that {{ checks(gi) }}</div>
        <div v-if="judgeCriteria(g.details).length" style="margin: 6px 0 0 4px">
          <div v-if="!g.passed && judgeWhy(g.details)" class="alert warn" style="margin: 4px 0 8px"><b>Why it failed:</b> {{ judgeWhy(g.details) }}.</div>
          <div v-if="g.details.error" class="alert err" style="margin: 4px 0 8px">{{ g.details.error }}</div>
          <div v-if="judgeDims(g.details).length" class="dim-scores">
            <span v-for="d in judgeDims(g.details)" :key="d.k" class="chip" :title="`${d.passed} of ${d.applicable} applicable criteria passed${d.not_applicable ? `, ${d.not_applicable} N/A` : ''}`">{{ DIMENSION_LABEL[d.k] }}: <b>{{ d.score === null ? NA : `${d.passed}/${d.applicable}` }}</b><span v-if="d.not_applicable" class="muted"> · {{ d.not_applicable }} N/A</span></span>
          </div>
          <div v-for="c in judgeCriteria(g.details)" :key="c.id" class="crit-row">
            <span :class="verdictClass(c)" class="crit-mark" :title="verdictWord(c)">{{ verdictGlyph(c) }}</span>
            <span>
              <b>{{ c.id }}</b>
              <span class="chip">{{ DIMENSION_LABEL[dimensionOf(c)] ?? dimensionOf(c) }}</span>
              <span class="chip" :class="c.required ? 'b-warn' : ''">{{ c.required ? 'required' : 'optional' }}</span>
              <span class="badge" :class="{ pass: 'b-good', fail: 'b-bad', not_applicable: '' }[verdictOf(c)]">{{ verdictWord(c) }}</span>
              <div v-if="c.text" class="hint">{{ c.text }}</div>
              <div class="muted">{{ c.evidence }}</div>
            </span>
          </div>
          <details v-if="g.details.submission"><summary>Text the judge saw</summary><pre class="block light">{{ g.details.submission }}</pre></details>
        </div>
        <div v-if="g.details?.checks" class="tt">
          <div class="tt-col">
            <h3>Expected <span class="hint">trajectory “{{ g.details.trajectory }}”</span></h3>
            <ul class="tt-list"><li v-for="(c, i) in g.details.checks" :key="i" :class="c.ok ? 'ok' : 'bad'"><span class="mark">{{ c.ok ? '✓' : '✗' }}</span><span>{{ c.check }}<em v-if="c.detail">{{ c.detail }}</em></span></li></ul>
          </div>
          <div class="tt-col">
            <h3>Calls the agent made <span class="hint">{{ g.details.calls.length }} in total</span></h3>
            <ul v-if="g.details.calls.length" class="tt-list"><li v-for="(c, i) in g.details.calls" :key="i" :class="callTone(c.class)">
              <span class="mark">{{ callMark(c.class) }}</span>
              <span><b class="mono">{{ c.tool }}</b> <span class="mono muted">{{ JSON.stringify(c.args) }}</span><em v-if="callNote(c)">{{ callNote(c) }}</em></span></li></ul>
            <div v-else class="muted">No tool calls.</div>
          </div>
        </div>
        <table v-if="g.details?.metrics" class="compact" style="margin: 6px 0 8px">
          <thead><tr><th>Trajectory metric</th><th class="num">Value</th><th class="num">Count</th><th>Denominator</th></tr></thead>
          <tbody><tr v-for="k in TOOL_METRIC_KEYS" :key="k"><td>{{ TOOL_METRIC_INFO[k].label }}</td><td class="num">{{ ratioText(g.details.metrics[k]) }}</td>
            <td class="num muted">{{ g.details.metrics[k] ? `${g.details.metrics[k].num} / ${g.details.metrics[k].den}` : NA }}</td><td class="muted">{{ TOOL_METRIC_INFO[k].denominator }}</td></tr></tbody>
        </table>
        <pre v-if="g.reasoning && !judgeCriteria(g.details).length && !g.details?.checks" class="block light">{{ g.reasoning }}</pre>
        <details v-else-if="g.reasoning"><summary>{{ g.details?.checks ? 'Raw grader output' : 'Judge reasoning' }}</summary><pre class="block light">{{ g.reasoning }}</pre></details>
      </div>
    </div>

      <div class="card"><h2>The agent's final reply</h2>
        <div v-if="finalReply" class="bubble">{{ finalReply }}</div><div v-else class="muted">No final reply was recorded.</div></div>
    </template>

    <template v-if="tab === 'steps'">
    <div class="card">
      <div class="row"><h2 style="margin: 0">Everything the agent did, in order</h2><span class="spacer" /><label><input v-model="showResults" type="checkbox" /> show tool output</label></div>
      <p class="hint" style="margin: 4px 0 0"><span class="key phase" /> task given · <span class="key msg" /> agent message · <span class="key tool" /> tool call and what came back · <span class="key special" /> memory or skill use</p>
      <div v-if="!items.length" class="muted" style="margin-top: 8px">No trace was stored for this trial.</div>
      <div v-for="i in items" :id="`ev-${i.seq}`" :key="i.seq" class="ev" :class="i.type">
        <template v-if="i.type === 'phase'">
          <div class="evh">Phase {{ i.phase + 1 }} · task prompt</div><pre class="block light" style="max-height: 220px">{{ i.prompt }}</pre>
        </template>
        <template v-else-if="i.type === 'msg'">
          <div class="evh">{{ i.role }}</div><div class="bubble" :class="i.role">{{ i.content }}</div>
        </template>
        <template v-else-if="i.type === 'tool'">
          <div class="evh"><span class="chip">{{ i.call.tool_name }}</span><span v-if="i.call.mock" class="chip b-good" title="A task-defined mock tool: its answer comes from the task's fixed responses">mock</span><span v-if="special(i.result)" class="chip b-warn">{{ special(i.result) }}</span>
            <span v-if="i.result?.latency_ms != null" class="muted">{{ i.result.latency_ms }} ms</span>
            <span v-if="!i.result" class="badge b-bad">no result recorded</span></div>
          <pre class="block">{{ args(i.call.arguments) }}</pre>
          <template v-if="showResults && i.result">
            <div class="row" style="margin-top: 4px"><span class="badge" :class="i.result.is_error ? 'b-bad' : 'b-neutral'">{{ i.result.is_error ? 'error' : 'result' }}</span>
              <span v-if="parseToolResult(i.result.result).exitCode !== null" class="muted">exit {{ parseToolResult(i.result.result).exitCode }}</span></div>
            <pre class="block res" :class="{ bad: i.result.is_error }">{{ clip(i.seq, parseToolResult(i.result.result).text).text }}</pre>
            <a v-if="truncate(parseToolResult(i.result.result).text, LIMIT).cut" href="#" @click.prevent="toggle(i.seq)">{{ open.has(i.seq) ? 'show less' : `show ${truncate(parseToolResult(i.result.result).text, LIMIT).cut} more characters` }}</a>
          </template>
        </template>
        <template v-else>
          <div class="evh"><span class="chip b-warn">{{ i.label }}</span></div><pre class="block light">{{ i.ev.content ?? i.ev.result ?? '' }}</pre>
        </template>
      </div>
    </div>

    </template>

    <template v-if="tab === 'details'">
      <div class="grid2">
        <div class="card"><h3>Usage</h3>
          <table class="kv plain"><tbody>
            <tr><td>Cost</td><td class="num">{{ usd(u?.cost_usd) }}<span v-if="u?.judge_cost_usd" class="muted"> + {{ usd(u.judge_cost_usd) }} judge</span></td></tr>
            <tr><td>Latency</td><td class="num">{{ secs(u?.latency_s) }}</td></tr>
            <tr><td>Tokens in / out</td><td class="num">{{ compact(u?.input_tokens) }} / {{ compact(u?.output_tokens) }}</td></tr>
            <tr><td>Cached read / write</td><td class="num">{{ compact(u?.cache_read_tokens) }} / {{ compact(u?.cache_write_tokens) }}</td></tr>
            <tr><td>Model calls · tool steps</td><td class="num">{{ u?.api_calls ?? '–' }} · {{ u?.steps ?? '–' }}</td></tr>
          </tbody></table></div>
        <div class="card"><h3>Execution</h3>
          <table class="kv plain"><tbody>
            <tr><td>How it ended</td><td class="num">{{ t.outcome ? t.outcome.replace('_', ' ') : '–' }}</td></tr><tr><td>Attempts</td><td class="num">{{ t.attempts }} / {{ t.max_attempts }}</td></tr>
            <tr><td>Started</td><td class="num">{{ dt(t.started_at) }}</td></tr>
            <tr><td title="Fingerprint of the exact skill text the agent could read. Two trials are only comparable if their digests match.">Skills available</td><td class="num"><span v-if="t.harness_meta?.skills?.digest" class="mono">{{ t.harness_meta.skills.installed.length }} · {{ t.harness_meta.skills.digest }}</span><span v-else-if="t.harness_meta?.skills" class="muted">none installed</span><span v-else class="muted" title="This trial ran before skill digests were recorded">not recorded</span></td></tr>
          </tbody></table></div>
      </div>
    <div class="grid2">
      <details class="card"><summary>Task as run (version {{ t.task_hash }})</summary><pre class="block light">{{ JSON.stringify(t.task, null, 2) }}</pre></details>
      <details class="card"><summary>Config as run (version {{ t.config_hash }})</summary><pre class="block light">{{ JSON.stringify(t.config, null, 2) }}</pre><div v-if="t.harness_meta" class="hint">Harness metadata (tools, system prompt) is stored with the trace.</div></details>
    </div>
    </template>
    </div>
  </template>
</template>

<style scoped>
.kv td:first-child { white-space: nowrap; color: var(--ink3); } .kv td { padding: 6px 8px; } .kv td.num { white-space: normal; }
.key.msg { background: var(--primary); } .key.tool { background: var(--good-solid); } .key.err { background: var(--bad-solid); } .key.special { background: #7a5af8; } .key.phase { background: var(--ink); }
.key { display: inline-block; width: 10px; height: 10px; border-radius: 2px; vertical-align: middle; }
.ev { border-left: 3px solid var(--line); padding: 4px 0 8px 14px; margin: 10px 0; }
.ev.tool { border-left-color: var(--good-solid); } .ev.msg { border-left-color: var(--primary); } .ev.phase { border-left-color: var(--ink); } .ev.note { border-left-color: #7a5af8; }
.evh { display: flex; gap: 8px; align-items: center; font-weight: 600; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; margin-bottom: 4px; }
.bubble { white-space: pre-wrap; word-break: break-word; background: var(--primary-bg); border-radius: 8px; padding: 9px 12px; } .bubble.user { background: var(--gray100); } .bubble.system { background: var(--warn-bg); font-size: 12.5px; }
pre.res.bad { border-left: 3px solid var(--bad-solid); }
.tt { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin: 8px 0 6px; } @media (max-width: 900px) { .tt { grid-template-columns: 1fr; } }
.tt h3 { margin: 0 0 4px; font-size: 13px; }
.tt-list { list-style: none; margin: 0; padding: 0; }
.tt-list li { display: flex; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--line); font-size: 12px; }
.tt-list .mark { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; flex: none; font-size: 11px; font-weight: 700; background: var(--good-bg); color: var(--good); }
.tt-list .bad .mark { background: var(--bad-bg); color: var(--bad); } .tt-list .warn .mark { background: var(--warn-bg); color: var(--warn); }
.tt-list em { display: block; font-style: normal; color: var(--muted); } .tt-list .bad em { color: var(--bad); } .tt-list .warn em { color: var(--warn); }
</style>
