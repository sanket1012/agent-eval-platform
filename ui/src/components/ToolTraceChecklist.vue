<script setup lang="ts">
/** The tool_trace grader's verdict as a checklist: each expected step / constraint with ✓ or ✗, next to the calls the agent made, each labelled by class. */
type CallClass = 'matched' | 'unnecessary' | 'invalid' | 'forbidden' | undefined;
interface Details { trajectory?: string; checks: { check: string; ok: boolean; detail?: string }[]; calls: { tool: string; args: unknown; error?: boolean; class?: CallClass }[] }
defineProps<{ details: Details }>();

// Older trials were graded before calls were labelled: they show as plain calls.
const tone = (c: CallClass) => (c === 'forbidden' || c === 'invalid' ? 'bad' : c === 'unnecessary' ? 'warn' : 'ok');
const mark = (c: CallClass) => (c === 'forbidden' || c === 'invalid' ? '✗' : c === 'unnecessary' ? '!' : '✓');
const note = (c: { class?: CallClass; error?: boolean }) =>
  ({ unnecessary: 'unnecessary: no step of the expected trajectory needs it', invalid: 'rejected: invalid arguments', forbidden: 'forbidden call' } as Record<string, string>)[c.class ?? ''] ?? (c.error ? 'the tool returned an error' : '');
</script>

<template>
  <div class="tt">
    <div>
      <h3>Expected <span class="hint">trajectory “{{ details.trajectory }}”</span></h3>
      <ul class="list"><li v-for="(c, i) in details.checks" :key="i" :class="c.ok ? 'ok' : 'bad'"><span class="mark">{{ c.ok ? '✓' : '✗' }}</span><span>{{ c.check }}<em v-if="c.detail">{{ c.detail }}</em></span></li></ul>
    </div>
    <div>
      <h3>Calls the Agent Made <span class="hint">{{ details.calls.length }} in total</span></h3>
      <ul v-if="details.calls.length" class="list"><li v-for="(c, i) in details.calls" :key="i" :class="tone(c.class)">
        <span class="mark">{{ mark(c.class) }}</span>
        <span><b class="mono">{{ c.tool }}</b> <span class="mono muted">{{ JSON.stringify(c.args) }}</span><em v-if="note(c)">{{ note(c) }}</em></span></li></ul>
      <div v-else class="muted">No tool calls.</div>
    </div>
  </div>
</template>

<style scoped>
.tt { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin: 8px 0 6px; } @media (max-width: 900px) { .tt { grid-template-columns: 1fr; } }
h3 { margin: 0 0 4px; font-size: 13px; }
.list { list-style: none; margin: 0; padding: 0; }
.list li { display: flex; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--line); font-size: 12px; }
.mark { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; flex: none; font-size: 11px; font-weight: 700; background: var(--good-bg); color: var(--good); }
.bad .mark { background: var(--bad-bg); color: var(--bad); } .warn .mark { background: var(--warn-bg); color: var(--warn); }
em { display: block; font-style: normal; color: var(--muted); } .bad em { color: var(--bad); } .warn em { color: var(--warn); }
</style>
