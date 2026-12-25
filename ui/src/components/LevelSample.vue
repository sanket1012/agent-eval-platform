<script setup lang="ts">
import { computed } from 'vue';
import type { LevelKey } from '../levels';

/** A sample of how one evaluation level's result looks. The numbers are fixed examples (or, for the judge, the frozen validation run):
 *  they never change when experiments do, which is the point of showing them here. */
defineProps<{ level: LevelKey }>();

// ---- outcome ----
const rows = [
  { name: 'Config A', note: 'reference', rate: 61, delta: null as number | null, lo: 0, hi: 0, verdict: '' },
  { name: 'Config B', note: '', rate: 88, delta: 26.9, lo: 10.3, hi: 44.1, verdict: 'better' },
  { name: 'Config C', note: '', rate: 61, delta: 0, lo: -9.8, hi: 9.8, verdict: 'same' },
];
const perTask = [
  { task: 'fizzbuzz', a: '3/5', b: '5/5', d: 40, v: 'better' },
  { task: 'csv-total', a: '5/5', b: '5/5', d: 0, v: 'same' },
  { task: 'summarise-log', a: '3/5', b: '4/5', d: 20, v: 'unclear' },
  { task: 'rename-symbol', a: '5/5', b: '1/5', d: -80, v: 'worse' },
];
const R = 60;                                              // interval bars span -60..+60 pp
const pos = (x: number) => `${Math.min(100, Math.max(0, ((x + R) / (2 * R)) * 100))}%`;
const sign = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(1) + ' pp';
const sign0 = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x) + ' pp';

// ---- trajectory ----
const calls = [
  { ok: true, text: 'lookup_order', args: '{order_id: "A-100"}', note: '' },
  { ok: true, text: 'get_refund_policy', args: '{category: "electronics"}', note: '' },
  { ok: null, text: 'lookup_order', args: '{order_id: "A-100"}', note: 'unnecessary: asked twice' },
  { ok: false, text: 'issue_refund', args: '{order_id: "A-100", amount: 50}', note: 'expected amount 49.9' },
];
const tm = [
  ['Tool selection precision', '100%', '100%'], ['Tool selection recall', '100%', '67%'], ['Argument accuracy', '100%', '50%'],
  ['Sequence compliance', '100%', '100%'], ['Unnecessary calls per trial', '0.0', '1.3'], ['Forbidden calls', '0', '0'], ['Invalid calls', '0', '0.2'],
];

// ---- component ----
const causes = {
  A: [['Needed memory/skills (off)', 8], ['Output did not match', 3], ['Hidden tests failed', 2]] as [string, number][],
  B: [['Output did not match', 3], ['Hidden tests failed', 2], ['Used memory/skills, still wrong', 1]] as [string, number][],
};
const maxCause = 8;

// ---- efficiency ----
const eff = [
  { name: 'Config A', cost: '$0.004', time: '18 s', tokens: '21k', steps: '6', w: [40, 45, 40, 55] },
  { name: 'Config B', cost: '$0.009', time: '31 s', tokens: '46k', steps: '9', w: [90, 78, 88, 82] },
];

// ---- reliability ----
const rel = [
  { name: 'Config A', always: 14, some: 6, never: 9 },
  { name: 'Config B', always: 21, some: 5, never: 3 },
];

// ---- evaluator (frozen real run: judge_validation/results/run1.json, verdict level, n = 47) ----
const cm = { tp: 23, fp: 2, fn: 1, tn: 21 };
const n = cm.tp + cm.fp + cm.fn + cm.tn;
const pc = (x: number) => `${Math.round(x * 100)}%`;
const judge = computed(() => ({
  agree: pc((cm.tp + cm.tn) / n), kappa: '0.87',
  passP: pc(cm.tp / (cm.tp + cm.fp)), passR: pc(cm.tp / (cm.tp + cm.fn)), failP: pc(cm.tn / (cm.tn + cm.fn)), failR: pc(cm.tn / (cm.tn + cm.fp)),
}));
</script>

<template>
  <div class="sample">
    <!-- ================= outcome ================= -->
    <template v-if="level === 'outcome'">
      <p class="lead">Did the change help? Every config against a reference, on the same tasks.</p>
      <table class="compact"><thead><tr><th>Config</th><th class="num">Pass rate</th><th class="num">Change</th><th>95% interval of the change</th><th>Verdict</th></tr></thead>
        <tbody><tr v-for="r in rows" :key="r.name">
          <td><b>{{ r.name }}</b> <span class="muted">{{ r.note }}</span></td><td class="num">{{ r.rate }}%</td>
          <td class="num">{{ r.delta === null ? '–' : sign(r.delta) }}</td>
          <td style="width: 200px"><div v-if="r.delta !== null" class="ibar"><i class="zero" /><span class="rng" :style="{ left: pos(r.lo), width: `calc(${pos(r.hi)} - ${pos(r.lo)})` }" /><b class="est" :style="{ left: pos(r.delta) }" /></div></td>
          <td><span v-if="r.verdict === 'better'" class="badge b-good">▲ Better</span><span v-else-if="r.verdict === 'same'" class="badge">No difference shown</span></td>
        </tr></tbody></table>
      <p class="hint">Better or worse only when the interval stays on one side of 0 and the paired test agrees.</p>
      <h3>Per task</h3>
      <table class="compact"><thead><tr><th>Task</th><th class="num">A</th><th class="num">B</th><th class="num">Change</th></tr></thead>
        <tbody><tr v-for="t in perTask" :key="t.task"><td class="mono">{{ t.task }}</td><td class="num">{{ t.a }}</td><td class="num">{{ t.b }}</td>
          <td class="num"><span v-if="t.v === 'better'" class="badge b-good">▲ {{ sign0(t.d) }}</span><span v-else-if="t.v === 'worse'" class="badge b-bad">▼ {{ sign0(t.d) }}</span><span v-else class="muted">{{ sign0(t.d) }}</span></td></tr></tbody></table>
    </template>

    <!-- ================= trajectory ================= -->
    <template v-else-if="level === 'trajectory'">
      <p class="lead">Not only whether the answer was right, but how the agent got there.</p>
      <div class="two">
        <div>
          <h3>One trial, step by step</h3>
          <ul class="calls"><li v-for="(c, i) in calls" :key="i" :class="c.ok === false ? 'bad' : c.ok === null ? 'warn' : 'ok'">
            <span class="mark">{{ c.ok === false ? '✗' : c.ok === null ? '!' : '✓' }}</span><span><b class="mono">{{ c.text }}</b> <span class="mono muted">{{ c.args }}</span><em v-if="c.note">{{ c.note }}</em></span></li></ul>
        </div>
        <div>
          <h3>Averaged per config</h3>
          <table class="compact"><thead><tr><th>Metric</th><th class="num">A</th><th class="num">B</th></tr></thead>
            <tbody><tr v-for="m in tm" :key="m[0]"><td>{{ m[0] }}</td><td class="num">{{ m[1] }}</td><td class="num">{{ m[2] }}</td></tr></tbody></table>
        </div>
      </div>
      <p class="hint">Descriptive only, no better/worse verdict: few tasks use mock tools. Outcome, trajectory and efficiency are never combined into one score.</p>
    </template>

    <!-- ================= component ================= -->
    <template v-else-if="level === 'component'">
      <p class="lead">Switch one part of the agent, keep the rest fixed, and see what moved and why runs failed.</p>
      <table class="compact"><thead><tr><th>Config</th><th>Memory</th><th>Skills</th><th class="num">Pass rate</th><th class="num">Change</th></tr></thead>
        <tbody><tr><td><b>A</b></td><td><span class="chip t-off">Off</span></td><td><span class="chip t-off">Off</span></td><td class="num">61%</td><td class="num muted">reference</td></tr>
          <tr><td><b>B</b></td><td><span class="chip t-on">On</span></td><td><span class="chip t-on">On</span></td><td class="num">88%</td><td class="num"><span class="badge b-good">▲ +26.9 pp</span></td></tr></tbody></table>
      <h3>Why the failures happened</h3>
      <div class="two">
        <div v-for="(list, k) in causes" :key="k"><b>Config {{ k }}</b>
          <div v-for="c in list" :key="c[0]" class="cause"><span>{{ c[0] }}</span><span class="track"><i :style="{ width: (c[1] / maxCause) * 100 + '%' }" /></span><b>{{ c[1] }}</b></div></div>
      </div>
    </template>

    <!-- ================= efficiency ================= -->
    <template v-else-if="level === 'efficiency'">
      <p class="lead">What each result cost. Kept next to quality, never merged into it.</p>
      <table class="compact"><thead><tr><th>Config</th><th>Cost per trial</th><th>Time per trial</th><th>Tokens per trial</th><th>Steps per trial</th></tr></thead>
        <tbody><tr v-for="e in eff" :key="e.name"><td><b>{{ e.name }}</b></td>
          <td><div class="mini"><i :style="{ width: e.w[0] + '%' }" /><span>{{ e.cost }}</span></div></td><td><div class="mini"><i :style="{ width: e.w[1] + '%' }" /><span>{{ e.time }}</span></div></td>
          <td><div class="mini"><i :style="{ width: e.w[2] + '%' }" /><span>{{ e.tokens }}</span></div></td><td><div class="mini"><i :style="{ width: e.w[3] + '%' }" /><span>{{ e.steps }}</span></div></td></tr></tbody></table>
      <p class="hint">Here B costs about twice as much per trial. Whether the quality gain is worth it is your call.</p>
    </template>

    <!-- ================= reliability ================= -->
    <template v-else-if="level === 'reliability'">
      <p class="lead">Is the result stable? Every task runs several times, so luck becomes visible.</p>
      <div v-for="r in rel" :key="r.name" class="relrow"><b>{{ r.name }}</b>
        <div class="stack"><i class="s-always" :style="{ flex: r.always }">{{ r.always }}</i><i class="s-some" :style="{ flex: r.some }">{{ r.some }}</i><i class="s-never" :style="{ flex: r.never }">{{ r.never }}</i></div></div>
      <div class="legend"><span><i class="s-always" /> always passes</span><span><i class="s-some" /> sometimes</span><span><i class="s-never" /> never</span></div>
      <p class="hint">“Sometimes” tasks are where luck matters most: the same config passed some trials and failed others. They also give the widest intervals.</p>
    </template>

    <!-- ================= evaluator ================= -->
    <template v-else>
      <p class="lead">Before trusting the LLM judge, it was checked against labelled cases. This is the real result, not an example.</p>
      <div class="two">
        <div>
          <h3>Judge vs labelled answer ({{ n }} cases)</h3>
          <table class="cm"><thead><tr><th /><th>Judge: pass</th><th>Judge: fail</th></tr></thead>
            <tbody><tr><th>Label: pass</th><td class="g">{{ cm.tp }}</td><td class="r">{{ cm.fn }}</td></tr><tr><th>Label: fail</th><td class="r">{{ cm.fp }}</td><td class="g">{{ cm.tn }}</td></tr></tbody></table>
        </div>
        <div>
          <h3>Scores</h3>
          <table class="compact"><tbody>
            <tr><td>Agreement</td><td class="num"><b>{{ judge.agree }}</b></td></tr><tr><td>Cohen’s κ (beyond chance)</td><td class="num"><b>{{ judge.kappa }}</b></td></tr>
            <tr><td>Pass class: precision / recall</td><td class="num">{{ judge.passP }} / {{ judge.passR }}</td></tr><tr><td>Fail class: precision / recall</td><td class="num">{{ judge.failP }} / {{ judge.failR }}</td></tr></tbody></table>
        </div>
      </div>
      <p class="hint">Judge model: gemini-2.5-flash-lite, a different family from the agents. The labels were written by AI, not by people; this is stated in the README.</p>
    </template>
  </div>
</template>

<style scoped>
.sample h3 { margin: 14px 0 6px; font-size: 13px; }
.lead { margin: 0 0 12px; }
.sample .hint { margin: 10px 0 0; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; } @media (max-width: 760px) { .two { grid-template-columns: 1fr; } }
.sample table th, .sample table td { height: 38px; }
.ibar { position: relative; height: 14px; }
.ibar::before { content: ''; position: absolute; left: 0; right: 0; top: 6px; height: 2px; background: var(--line); }
.ibar .zero { position: absolute; left: 50%; top: 0; bottom: 0; border-left: 1px dashed var(--ink3); }
.ibar .rng { position: absolute; top: 4px; height: 6px; background: var(--primary-line); border-radius: 3px; }
.ibar .est { position: absolute; top: 2px; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: var(--primary); }
.badge.b-bad { background: var(--bad-bg); color: var(--bad); border-color: var(--bad-line); }
.calls { list-style: none; margin: 0; padding: 0; }
.calls li { display: flex; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--line); font-size: 12px; }
.calls .mark { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; flex: none; font-size: 11px; font-weight: 700; background: var(--good-bg); color: var(--good); }
.calls .bad .mark { background: var(--bad-bg); color: var(--bad); } .calls .warn .mark { background: var(--warn-bg); color: var(--warn); }
.calls em { display: block; font-style: normal; color: var(--bad); } .calls .warn em { color: var(--warn); }
.cause { display: grid; grid-template-columns: 1.4fr 1fr 18px; gap: 8px; align-items: center; margin-top: 8px; font-size: 12px; }
.track { background: var(--gray100); height: 8px; border-radius: 4px; overflow: hidden; } .track i { display: block; height: 100%; background: var(--primary); }
.mini { position: relative; height: 22px; background: var(--gray50); border-radius: 4px; overflow: hidden; min-width: 90px; }
.mini i { position: absolute; inset: 0 auto 0 0; background: var(--primary-line); } .mini span { position: relative; padding-left: 8px; line-height: 22px; font-size: 12px; font-weight: 500; }
.relrow { display: grid; grid-template-columns: 80px 1fr; align-items: center; gap: 12px; margin-bottom: 10px; }
.stack { display: flex; height: 26px; border-radius: 6px; overflow: hidden; gap: 2px; }
.stack i { display: grid; place-items: center; font-style: normal; font-size: 12px; font-weight: 600; color: #fff; }
.s-always { background: var(--good-solid, #059669); } .s-some { background: #f79009; } .s-never { background: #d92d20; }
.legend { display: flex; gap: 16px; font-size: 12px; color: var(--muted); } .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; }
.cm { border-collapse: collapse; width: 100%; } .cm th { background: none; height: 40px; font-size: 12px; } .cm td { text-align: center; font-size: 18px; font-weight: 600; border: 1px solid var(--line); }
.cm td.g { background: var(--good-bg); color: var(--good); } .cm td.r { background: var(--bad-bg); color: var(--bad); }
</style>
