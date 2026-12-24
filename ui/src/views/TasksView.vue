<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import Pager from '../components/Pager.vue';
import MockToolsEditor from '../components/MockToolsEditor.vue';
import PageHeader from '../components/PageHeader.vue';
import { usePager } from '../pager';
import { builtinFromSpec, builtinToSpec, toolsFromSpec, toolsToSpec, type BuiltinForm, type ToolForm } from '../toolForm';
import type { TaskDetail, TaskRow } from '../types';

const tasks = ref<TaskRow[]>([]);
const open = ref<string | null>(null);
const detail = ref<TaskDetail | null>(null);
const msg = ref('');
const category = ref('');
const search = ref('');

const load = async () => { tasks.value = await api.tasks(); };
onMounted(load);
const shown = computed(() => {
  const q = search.value.trim().toLowerCase();
  return tasks.value.filter((t) => (!category.value || t.category === category.value) && (!q || t.id.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)));
});
const pager = usePager(shown);
const cats = computed(() => [...new Set(tasks.value.map((t) => t.category))].sort());
const graderMix = computed(() => { const m: Record<string, number> = {}; tasks.value.forEach((t) => new Set(t.graders).forEach((g) => (m[g] = (m[g] ?? 0) + 1))); return Object.entries(m).sort((a, b) => b[1] - a[1]); });

async function toggle(id: string) {
  if (open.value === id) { open.value = null; return; }
  open.value = id; detail.value = null; detail.value = await api.task(id);
}
async function sync() {
  const r = await api.syncTasks();
  msg.value = `${r.synced.filter((s) => s.new).length} new or changed, ${r.synced.length} total` + (r.errors.length ? `, ${r.errors.length} invalid: ${r.errors.map((e) => e.file).join(', ')}` : '');
  await load();
}

// ---- add a task ----
const TEMPLATE = `id: my-task
category: code
description: One line on what this task tests.
prompt: |
  Write a file answer.txt that contains the number 42. Reply "done" when finished.
graders:
  - {type: file_contains, path: answer.txt, regex: '\\b42\\b'}
limits: {max_steps: 8, timeout_s: 120}
`;
const adding = ref(false);
const editing = ref<string | null>(null);        // task id being edited (saves a new version), null = adding a new task
const yaml = ref(TEMPLATE);
const toolForms = ref<ToolForm[]>([]);
const builtin = ref<BuiltinForm>({ mode: 'keep', some: [] });
const addErr = ref('');
const addOk = ref('');
const busy = ref(false);
function startAdd() {
  if (adding.value && !editing.value) { adding.value = false; return; }
  editing.value = null; yaml.value = TEMPLATE; toolForms.value = []; builtin.value = { mode: 'keep', some: [] };
  addErr.value = ''; addOk.value = ''; adding.value = true;
}
async function startEdit(id: string) {
  const r = await api.taskYaml(id);
  editing.value = id; yaml.value = r.yaml; toolForms.value = toolsFromSpec(r.tools); builtin.value = builtinFromSpec(r.disable_builtin_tools);
  addErr.value = ''; addOk.value = ''; adding.value = true;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
async function add() {
  addErr.value = ''; addOk.value = '';
  const { tools, errors } = toolsToSpec(toolForms.value);
  if (errors.length) { addErr.value = errors.join('\n'); return; }
  busy.value = true;
  try {
    const r = await api.addTask(yaml.value, tools, builtinToSpec(builtin.value));
    addOk.value = r.new ? `Saved "${r.id}" as a new version.` : r.reverted ? `"${r.id}" is identical to an earlier version, which is now the current one.` : `"${r.id}" already exists with identical content; nothing changed.`;
    await load();
    if (r.new || r.reverted) { adding.value = false; editing.value = null; search.value = r.id; open.value = null; }
  } catch (e) { addErr.value = (e as Error).message; } finally { busy.value = false; }
}
const builtinText = (v: TaskRow['disable_builtin_tools']) => (v === 'all' ? 'all built-in tools disabled' : Array.isArray(v) ? `disabled: ${v.join(', ')}` : '');
</script>

<template>
  <PageHeader title="Tasks" :caption="`${tasks.length} tasks`">
    <span v-if="msg" class="muted">{{ msg }}</span>
    <button class="btn" @click="sync">Sync from tasks/ folder</button>
    <button class="btn primary" @click="startAdd">{{ adding && !editing ? 'Close' : 'Add task' }}</button>
  </PageHeader>
  <div class="page-content">
    <div v-if="adding" class="card">
      <h2>{{ editing ? `Edit task "${editing}"` : 'Add a task' }}</h2>
      <p class="lead">Task YAML. Same id with changed content becomes a new version; old experiments keep the version they ran. The task is stored in the database; to keep it in git too, save the same YAML in <span class="mono">tasks/</span>.</p>
      <label class="field"><span>Task YAML</span><textarea v-model="yaml" class="mono" rows="14" spellcheck="false" style="min-height: 260px" /></label>
      <MockToolsEditor v-model:tools="toolForms" v-model:builtin="builtin" />
      <div v-if="addErr" class="alert err" style="white-space: pre-line">{{ addErr }}</div><div v-if="addOk" class="alert info">{{ addOk }}</div>
      <div class="row"><button class="btn primary" :disabled="busy || !yaml.trim()" @click="add">{{ busy ? 'Saving…' : editing ? 'Save new version' : 'Add task' }}</button>
        <button v-if="editing" class="btn" @click="adding = false; editing = null">Cancel</button>
        <span class="hint">Required: id, graders, and one of prompt or phases. Grader types (including tool_trace for mock tools) are listed in the README.</span></div>
    </div>

    <div class="card row">
      <label class="inline-select">Search<input v-model="search" type="text" placeholder="task name or description" style="width: 260px" /></label>
      <label class="inline-select">Category<select v-model="category"><option value="">All</option><option v-for="c in cats" :key="c">{{ c }}</option></select></label>
      <span class="spacer" /><span class="muted">{{ shown.length }} shown</span>
      <div class="row" style="width: 100%"><span class="muted">Graders:</span><span v-for="[g, n] in graderMix" :key="g" class="chip">{{ g }} × {{ n }}</span></div>
    </div>
    <div class="card flush">
      <table>
        <thead><tr><th>Task</th><th>Category</th><th>Graders</th><th>Description</th></tr></thead>
        <tbody>
          <template v-for="t in pager.slice.value" :key="t.id">
            <tr class="click" @click="toggle(t.id)">
              <td class="nowrap"><b>{{ t.id }}</b><span v-if="t.n_phases" class="chip" style="margin-left: 6px">{{ t.n_phases }} phases</span>
                <span v-if="t.n_tools" class="chip b-good" style="margin-left: 6px" :title="`Mock tools: ${t.tool_names.join(', ')}. ${builtinText(t.disable_builtin_tools)}`">{{ t.n_tools }} mock {{ t.n_tools === 1 ? 'tool' : 'tools' }}</span></td><td class="nowrap">{{ t.category }}</td>
              <td><span v-for="g in [...new Set(t.graders)]" :key="g" class="chip" :class="{ 'b-warn': g === 'llm_judge' }">{{ g }}</span></td><td class="muted">{{ t.description }}</td>
            </tr>
            <tr v-if="open === t.id"><td colspan="4" style="background: var(--gray50)">
              <div v-if="!detail" class="muted">Loading…</div>
              <div v-else>
                <h3>Prompt</h3><pre class="block light">{{ detail.spec.prompt ?? detail.spec.phases?.map((p, i) => `[phase ${i + 1}]\n${p}`).join('\n\n') }}</pre>
                <template v-if="detail.spec.tools?.length">
                  <h3 style="margin-top: 10px">Mock tools <span class="hint">{{ builtinText(detail.spec.disable_builtin_tools ?? null) }}</span></h3>
                  <pre class="block light">{{ JSON.stringify(detail.spec.tools, null, 2) }}</pre>
                </template>
                <h3 style="margin-top: 10px">Graders</h3><pre class="block light">{{ JSON.stringify(detail.spec.graders, null, 2) }}</pre>
                <div class="row" style="margin-top: 8px"><button class="btn" @click.stop="startEdit(t.id)">Edit task (saves a new version)</button></div>
                <div class="hint">Workspace files: {{ Object.keys(detail.spec.files).join(', ') || 'none' }} · limits: {{ JSON.stringify(detail.spec.limits) }}</div>
              </div>
            </td></tr>
          </template>
          <tr v-if="!shown.length"><td colspan="4" class="muted" style="padding: 20px">No tasks match.</td></tr>
        </tbody>
      </table>
      <Pager v-model:page="pager.page.value" v-model:size="pager.size.value" :total="pager.total.value" />
    </div>
  </div>
</template>
