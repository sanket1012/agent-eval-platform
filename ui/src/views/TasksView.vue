<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import type { TaskDetail, TaskRow } from '../types';

const tasks = ref<TaskRow[]>([]);
const open = ref<string | null>(null);
const detail = ref<TaskDetail | null>(null);
const msg = ref('');
const filter = ref('');

const load = async () => { tasks.value = await api.tasks(); };
onMounted(load);
const shown = computed(() => tasks.value.filter((t) => !filter.value || t.category === filter.value));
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
</script>

<template>
  <div class="page-head">
    <div><h1>Tasks</h1><p class="sub">{{ tasks.length }} tasks. Each is an immutable, content-hashed version; hidden tests and reference solutions are never shown to agents.</p></div>
    <div class="row"><span v-if="msg" class="muted">{{ msg }}</span><button class="btn" @click="sync">Sync from tasks/ folder</button></div>
  </div>
  <div class="card row">
    <span class="muted">Grader mix:</span><span v-for="[g, n] in graderMix" :key="g" class="chip">{{ g }} × {{ n }}</span>
    <span class="spacer" /><select v-model="filter" style="width: 180px"><option value="">All categories</option><option v-for="c in cats" :key="c">{{ c }}</option></select>
  </div>
  <div class="card" style="padding: 0">
    <table>
      <thead><tr><th>Task</th><th>Category</th><th>Graders</th><th>Description</th></tr></thead>
      <tbody>
        <template v-for="t in shown" :key="t.id">
          <tr class="click" @click="toggle(t.id)">
            <td><b>{{ t.id }}</b><span v-if="t.n_phases" class="chip" style="margin-left: 6px">{{ t.n_phases }} phases</span></td><td>{{ t.category }}</td>
            <td><span v-for="g in [...new Set(t.graders)]" :key="g" class="chip" :class="{ 'b-warn': g === 'llm_judge' }">{{ g }}</span></td><td class="muted">{{ t.description }}</td>
          </tr>
          <tr v-if="open === t.id"><td colspan="4" style="background: #fafbfd">
            <div v-if="!detail" class="muted">Loading…</div>
            <div v-else>
              <h3>Prompt</h3><pre class="block light">{{ detail.spec.prompt ?? detail.spec.phases?.map((p, i) => `[phase ${i + 1}]\n${p}`).join('\n\n') }}</pre>
              <h3 style="margin-top: 10px">Graders</h3><pre class="block light">{{ JSON.stringify(detail.spec.graders, null, 2) }}</pre>
              <div class="hint">Workspace files: {{ Object.keys(detail.spec.files).join(', ') || 'none' }} · limits: {{ JSON.stringify(detail.spec.limits) }}</div>
            </div>
          </td></tr>
        </template>
      </tbody>
    </table>
  </div>
</template>
