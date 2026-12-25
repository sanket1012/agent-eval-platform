<script setup lang="ts">
import { BUILTIN_TOOLS, emptyResponse, emptyTool, type BuiltinForm, type ToolForm } from '../toolForm';

defineProps<{ hideTitle?: boolean }>();
const tools = defineModel<ToolForm[]>('tools', { required: true });
const builtin = defineModel<BuiltinForm>('builtin', { required: true });

const addTool = () => tools.value.push(emptyTool());
const toggleBuiltin = (n: string) => {
  const s = builtin.value.some;
  builtin.value.some = s.includes(n) ? s.filter((x) => x !== n) : [...s, n];
};
</script>

<template>
  <div class="mock-editor">
    <h3 v-if="!hideTitle">Mock Tools <span class="hint">(optional)</span></h3>
    <p class="lead">Tools the agent can call during this task. Both harnesses offer them with the same schema. A call gets the first response whose <span class="mono">when</span> matches its arguments; a response without <span class="mono">when</span> is the fallback. The responses stay hidden from the agent until it calls the tool.</p>

    <div v-for="(t, i) in tools" :key="i" class="tool-box">
      <div class="row" style="margin-bottom: 8px">
        <b>Tool {{ i + 1 }}</b><span class="spacer" />
        <button class="btn" @click="tools.splice(i, 1)">Remove tool</button>
      </div>
      <div class="grid2">
        <label class="field"><span>Name</span><input v-model="t.name" type="text" class="mono" placeholder="lookup_order" /></label>
        <label class="field"><span>Description (what the model reads)</span><input v-model="t.description" type="text" placeholder="Look up an order by id." /></label>
      </div>
      <label class="field"><span>Input parameters, as JSON Schema (empty = no arguments)</span>
        <textarea v-model="t.parameters" class="mono" rows="6" spellcheck="false" /></label>
      <div class="resp-head"><b>Responses</b><span class="hint">first match wins</span></div>
      <div v-for="(r, j) in t.responses" :key="j" class="resp">
        <label class="field"><span>When arguments equal (JSON, empty = always)</span><input v-model="r.when" type="text" class="mono" placeholder='{"order_id": "A-100"}' /></label>
        <label class="field"><span>Then</span><select v-model="r.kind"><option value="returns">return</option><option value="error">fail with error</option></select></label>
        <label class="field grow"><span>{{ r.kind === 'error' ? 'Error message' : 'Return value (JSON)' }}</span><input v-model="r.value" type="text" :class="{ mono: r.kind === 'returns' }" /></label>
        <button class="btn" title="Remove this response" :disabled="t.responses.length < 2" @click="t.responses.splice(j, 1)">×</button>
        <details class="field" style="flex-basis: 100%" :open="!!(r.if_state || r.effects)"><summary class="hint">State (optional, for stateful tools)</summary>
          <label class="field"><span>Only when the state matches (JSON list)</span><input v-model="r.if_state" type="text" class="mono" placeholder='[{"path": "orders.{order_id}.status", "equals": "confirmed"}]' /></label>
          <label class="field"><span>Then change the state (JSON list, applied only to a successful response)</span><input v-model="r.effects" type="text" class="mono" placeholder='[{"set": "orders.{order_id}.status", "to": "cancelled"}]' /></label>
        </details>
      </div>
      <button class="btn" @click="t.responses.push(emptyResponse())">Add response</button>
    </div>
    <button class="btn" @click="addTool">{{ tools.length ? 'Add another tool' : 'Add a mock tool' }}</button>

    <h3 style="margin-top: 18px">Built-in Tools</h3>
    <p class="lead">For a controlled experiment you can take away the agent's own tools (shell, files, patch…) so only the mock tools are left.</p>
    <div class="row">
      <label><input v-model="builtin.mode" type="radio" value="keep" /> Keep all</label>
      <label><input v-model="builtin.mode" type="radio" value="all" /> Disable all</label>
      <label><input v-model="builtin.mode" type="radio" value="some" /> Disable selected</label>
    </div>
    <div v-if="builtin.mode === 'some'" class="row" style="margin-top: 8px">
      <label v-for="n in BUILTIN_TOOLS" :key="n" class="chip"><input type="checkbox" :checked="builtin.some.includes(n)" @change="toggleBuiltin(n)" /> {{ n }}</label>
    </div>
  </div>
</template>

<style scoped>
.mock-editor { margin: 4px 0 4px; }
.tool-box { border: 1px solid var(--line, #e4e7ec); border-radius: 8px; padding: 12px 16px 8px; margin-bottom: 12px; background: var(--gray50, #f9fafb); }
.grid2 { display: grid; grid-template-columns: 1fr 2fr; gap: 12px; }
.resp-head { display: flex; gap: 8px; align-items: baseline; margin: 4px 0 6px; }
.resp { display: flex; gap: 8px; align-items: flex-end; margin-bottom: 4px; }
.resp .field { margin-bottom: 8px; } .resp .grow { flex: 1; }
.resp .btn { margin-bottom: 8px; }
</style>
