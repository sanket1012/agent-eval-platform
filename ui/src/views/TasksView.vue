<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { api } from '../api';
import DeleteBar from '../components/DeleteBar.vue';
import Pager from '../components/Pager.vue';
import PageHeader from '../components/PageHeader.vue';
import SortTh from '../components/SortTh.vue';
import { useSort } from '../sort';
import { deleteSummary, useDeleteMode } from '../deleteMode';
import { dt, graderCounts } from '../format';
import { usePager } from '../pager';
import { useTaskFilter } from '../taskFilter';
import type { TaskDetail, TaskRow } from '../types';

const tasks = ref<TaskRow[]>([]);
const open = ref<string | null>(null);
const detail = ref<TaskDetail | null>(null);
const msg = ref('');
// /tasks?q=<id> opens the list filtered to one task (after saving)
const { search, category, grader, shown, cats, graderTypes, countAll } = useTaskFilter(tasks, String(useRoute().query.q ?? ''));

const load = async () => { tasks.value = await api.tasks(); };
onMounted(load);
const sort = useSort(() => shown.value, {
  id: (t) => t.id, category: (t) => t.category, graders: (t) => t.graders.length, description: (t) => t.description, created: (t) => t.created_at,
});
const pager = usePager(sort.sorted);

async function toggle(id: string) {
  if (open.value === id) { open.value = null; return; }
  open.value = id; detail.value = null; detail.value = await api.task(id);
}
async function sync() {
  const r = await api.syncTasks();
  msg.value = `${r.synced.filter((s) => s.new).length} new or changed, ${r.synced.length} total` + (r.errors.length ? `, ${r.errors.length} invalid: ${r.errors.map((e) => e.file).join(', ')}` : '');
  await load();
}

// Delete: pick tasks, confirm, gone. A task an experiment ran cannot be picked (its results need it).
const del = useDeleteMode();
const delBusy = ref(false);
const delErr = ref('');
const pageKeys = computed(() => pager.slice.value.filter((t) => !t.used_by).map((t) => t.id));
async function confirmDelete() {
  delBusy.value = true; delErr.value = '';
  try {
    const r = await api.deleteTasks(del.picked.value);
    msg.value = deleteSummary('task', r);
    if (open.value && r.deleted.includes(open.value)) open.value = null;
    del.stop(); await load();
  } catch (e) { delErr.value = (e as Error).message; } finally { delBusy.value = false; }
}
const cols = computed(() => (del.selecting.value ? 6 : 5));

const builtinText = (v: TaskRow['disable_builtin_tools']) => (v === 'all' ? 'all built-in tools disabled' : Array.isArray(v) ? `disabled: ${v.join(', ')}` : '');
</script>

<template>
  <PageHeader title="Tasks">
    <span v-if="msg" class="muted">{{ msg }}</span>
    <button class="btn" @click="sync">Sync from tasks/ folder</button>
    <button v-if="!del.selecting.value" class="btn danger" @click="del.start()">Delete</button>
    <RouterLink class="btn primary" to="/tasks/new">Add task</RouterLink>
  </PageHeader>
  <div class="page-content">
    <DeleteBar v-if="del.selecting.value" noun="task" :labels="del.picked.value" :busy="delBusy" :error="delErr" @cancel="del.stop()" @confirm="confirmDelete" />
    <div class="card row">
      <label class="inline-select">Search<input v-model="search" type="text" placeholder="task name or description" style="width: 260px" /></label>
      <label class="inline-select">Category<select v-model="category"><option value="">All ({{ countAll('category') }})</option><option v-for="[c, n] in cats" :key="c" :value="c">{{ c }} ({{ n }})</option></select></label>
      <label class="inline-select">Grader<select v-model="grader"><option value="">All ({{ countAll('grader') }})</option><option v-for="[g, n] in graderTypes" :key="g" :value="g">{{ g }} ({{ n }})</option></select></label>
    </div>
    <div class="card flush">
      <div class="task-scroll">
      <table>
        <thead><tr><th v-if="del.selecting.value" style="width: 44px"><input type="checkbox" aria-label="Select all on this page" :checked="pageKeys.length > 0 && pageKeys.every(del.has)" :disabled="!pageKeys.length" @change="del.pickMany(pageKeys, ($event.target as HTMLInputElement).checked)" /></th><SortTh :s="sort.state" k="id">Task</SortTh><SortTh :s="sort.state" k="category">Category</SortTh><SortTh :s="sort.state" k="graders" title="Number of graders">Graders</SortTh><SortTh :s="sort.state" k="description">Description</SortTh><SortTh :s="sort.state" k="created">Created</SortTh></tr></thead>
        <tbody>
          <template v-for="t in pager.slice.value" :key="t.id">
            <tr class="click" @click="toggle(t.id)">
              <td v-if="del.selecting.value" class="nowrap" @click.stop><input v-if="!t.used_by" type="checkbox" :checked="del.has(t.id)" :aria-label="`Select ${t.id}`" @change="del.toggle(t.id)" /><span v-else class="muted" :title="`Used by ${t.used_by} experiment${t.used_by === 1 ? '' : 's'}, so it cannot be deleted`">in use</span></td>
              <td class="nowrap"><b>{{ t.id }}</b><span v-if="t.n_phases" class="chip" style="margin-left: 6px">{{ t.n_phases }} phases</span>
                <span v-if="t.n_tools" class="chip b-good" style="margin-left: 6px" :title="`Mock tools: ${t.tool_names.join(', ')}. ${builtinText(t.disable_builtin_tools)}`">{{ t.n_tools }} mock {{ t.n_tools === 1 ? 'tool' : 'tools' }}</span></td><td class="nowrap">{{ t.category }}</td>
              <td><span v-for="[g, n] in graderCounts(t.graders)" :key="g" class="chip" :class="{ 'b-warn': g === 'llm_judge' }">{{ g }}<template v-if="n > 1"> × {{ n }}</template></span></td><td class="muted">{{ t.description }}</td><td class="nowrap muted">{{ dt(t.created_at) }}</td>
            </tr>
            <tr v-if="open === t.id"><td :colspan="cols" style="background: var(--gray50)">
              <div v-if="!detail" class="muted">Loading…</div>
              <div v-else>
                <h3>Prompt</h3><pre class="block light">{{ detail.spec.prompt ?? detail.spec.phases?.map((p, i) => `[phase ${i + 1}]\n${p}`).join('\n\n') }}</pre>
                <template v-if="detail.spec.tools?.length">
                  <h3 style="margin-top: 10px">Mock Tools <span class="hint">{{ builtinText(detail.spec.disable_builtin_tools ?? null) }}</span></h3>
                  <pre class="block light">{{ JSON.stringify(detail.spec.tools, null, 2) }}</pre>
                </template>
                <h3 style="margin-top: 10px">Graders <span class="hint">{{ detail.spec.graders.length }} in total</span></h3><pre class="block light">{{ JSON.stringify(detail.spec.graders, null, 2) }}</pre>
                <div class="row" style="margin-top: 8px"><RouterLink class="btn" :to="`/tasks/${t.id}/edit`" @click.stop>Edit task (saves a new version)</RouterLink></div>
                <div class="hint">Workspace files: {{ Object.keys(detail.spec.files).join(', ') || 'none' }} · limits: {{ JSON.stringify(detail.spec.limits) }}</div>
              </div>
            </td></tr>
          </template>
          <tr v-if="!shown.length"><td :colspan="cols" class="muted" style="padding: 20px">No tasks match.</td></tr>
        </tbody>
      </table>
      </div>
      <Pager v-model:page="pager.page.value" v-model:size="pager.size.value" :total="pager.total.value" />
    </div>
  </div>
</template>

<style scoped>
/* The table scrolls inside the card, so the search row above and the pager below stay on screen. */
.task-scroll { max-height: calc(100vh - 270px); min-height: 240px; overflow: auto; }
.task-scroll thead th { position: sticky; top: 0; z-index: 1; background: var(--panel, #fff); }
</style>
