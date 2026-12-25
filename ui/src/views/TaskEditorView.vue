<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import FilesEditor from '../components/FilesEditor.vue';
import GraderEditor from '../components/GraderEditor.vue';
import MockToolsEditor from '../components/MockToolsEditor.vue';
import PageHeader from '../components/PageHeader.vue';
import { emptyGrader, emptyTask, specToYaml, taskFromSpec, taskToSpec, type TaskForm } from '../taskForm';

/** Add or edit a task: the form on the left, the YAML it produces on the right. The YAML shown is exactly what gets saved. */
const props = defineProps<{ id?: string }>();
const router = useRouter();
const editing = computed(() => !!props.id);
const form = ref<TaskForm>(emptyTask());
const loading = ref(false);
const loadErr = ref('');
const saveErr = ref('');
const saveOk = ref('');
const busy = ref(false);
const copied = ref(false);

onMounted(async () => {
  if (!props.id) return;
  loading.value = true;
  try { form.value = taskFromSpec((await api.task(props.id)).spec as Record<string, any>); } catch (e) { loadErr.value = (e as Error).message; } finally { loading.value = false; }
});

const built = computed(() => taskToSpec(form.value));
const yaml = computed(() => specToYaml(built.value.spec));
const ready = computed(() => !built.value.errors.length);

async function save() {
  saveErr.value = ''; saveOk.value = '';
  busy.value = true;
  try {
    const r = await api.addTask(yaml.value);
    if (r.new || r.reverted) { router.push({ path: '/tasks', query: { q: r.id } }); return; }
    saveOk.value = `"${r.id}" already exists with identical content; nothing changed.`;
  } catch (e) { saveErr.value = (e as Error).message; } finally { busy.value = false; }
}
async function copy() { await navigator.clipboard.writeText(yaml.value); copied.value = true; setTimeout(() => (copied.value = false), 1500); }
const addPhase = () => form.value.phases.push('');
</script>

<template>
  <PageHeader :title="editing ? `Edit task “${id}”` : 'Add a task'" :caption="editing ? 'Saving changes creates a new version; past experiments keep the version they ran.' : 'Fill in the form; the YAML on the right is what gets saved.'" back="/tasks">
    <button class="btn" @click="router.push('/tasks')">Cancel</button>
    <button class="btn primary" :disabled="busy || !ready" :title="ready ? '' : 'Fill in the required fields first'" @click="save">{{ busy ? 'Saving…' : editing ? 'Save new version' : 'Add task' }}</button>
  </PageHeader>
  <div class="page-content">
    <div v-if="loadErr" class="alert err">{{ loadErr }}</div>
    <div v-else-if="loading" class="muted">Loading…</div>
    <div v-else class="split">
      <div class="left">
        <div class="card">
          <h2>Basics</h2>
          <div class="grid2">
            <label class="field"><span>Task id <b class="req" title="Required">*</b></span><input v-model="form.id" type="text" class="mono" placeholder="fix-off-by-one" :disabled="editing" />
              <div class="hint">{{ editing ? 'The id stays the same; a change makes a new version.' : 'Letters, digits, . _ -  Unique name of the task.' }}</div></label>
            <label class="field"><span>Category</span><input v-model="form.category" type="text" placeholder="code" /><div class="hint">Used for grouping and filtering. Default: general.</div></label>
          </div>
          <label class="field"><span>Description</span><input v-model="form.description" type="text" placeholder="One line on what this task tests." /></label>
          <div class="grid2">
            <label class="field"><span>Difficulty</span><select v-model="form.difficulty"><option value="">not set</option><option>easy</option><option>medium</option><option>hard</option></select></label>
            <label class="field"><span>Tags</span><input v-model="form.tags" type="text" placeholder="judge, python" /><div class="hint">Comma separated.</div></label>
          </div>
        </div>

        <div class="card">
          <div class="row" style="margin-bottom: 10px"><h2 style="margin: 0">Prompt <b class="req" title="Required">*</b></h2><span class="spacer" />
            <div class="seg"><button :class="{ on: form.promptMode === 'prompt' }" @click="form.promptMode = 'prompt'">One prompt</button><button :class="{ on: form.promptMode === 'phases' }" @click="form.promptMode = 'phases'">Phases</button></div></div>
          <template v-if="form.promptMode === 'prompt'">
            <p class="lead">What the agent is asked to do. Give exactly one of prompt or phases.</p>
            <textarea v-model="form.prompt" rows="6" spellcheck="false" placeholder='Write a file answer.txt that contains the number 42. Reply "done" when finished.' />
          </template>
          <template v-else>
            <p class="lead">Messages sent one after another in the same session, for example to test memory across turns.</p>
            <div v-for="(_, i) in form.phases" :key="i" class="field">
              <div class="row" style="margin-bottom: 6px"><b>Phase {{ i + 1 }}</b><span class="spacer" /><button class="btn small" :disabled="form.phases.length < 2" @click="form.phases.splice(i, 1)">Remove</button></div>
              <textarea v-model="form.phases[i]" rows="4" spellcheck="false" />
            </div>
            <button class="btn small" @click="addPhase">Add a phase</button>
          </template>
        </div>

        <div class="card">
          <h2>Workspace files <span class="hint">(optional)</span></h2>
          <p class="lead">Files placed in the agent's working folder before it starts, such as the code to fix or a document to summarise.</p>
          <FilesEditor v-model="form.files" />
        </div>

        <div class="card">
          <h2>Graders <b class="req" title="Required">*</b></h2>
          <p class="lead">How a trial is scored. Several graders can be combined; the task passes when every grader marked required passes.</p>
          <GraderEditor v-for="(g, i) in form.graders" :key="i" :g="g" :n="i + 1" :can-remove="form.graders.length > 1" @remove="form.graders.splice(i, 1)" />
          <button class="btn" @click="form.graders.push(emptyGrader())">Add a grader</button>
        </div>

        <div class="card">
          <h2>Limits <span class="hint">(optional)</span></h2>
          <div class="grid2">
            <label class="field"><span>Max steps</span><input v-model="form.maxSteps" type="text" inputmode="numeric" placeholder="8" /><div class="hint">Model calls before the run is stopped and scored as a failure.</div></label>
            <label class="field"><span>Timeout (seconds)</span><input v-model="form.timeoutS" type="text" inputmode="numeric" placeholder="120" /><div class="hint">Wall-clock limit for one trial.</div></label>
          </div>
        </div>

        <div class="card"><MockToolsEditor v-model:tools="form.tools" v-model:builtin="form.builtin" /></div>
      </div>

      <aside class="right">
        <div class="card yaml">
          <div class="row" style="margin-bottom: 8px"><h2 style="margin: 0">YAML</h2><span class="hint">live preview of what will be saved</span><span class="spacer" />
            <button class="btn small" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button></div>
          <pre class="block yaml-pre">{{ yaml }}</pre>
          <div v-if="built.errors.length" class="alert warn todo"><b>Still needed</b>
            <ul><li v-for="e in built.errors" :key="e">{{ e }}</li></ul></div>
          <div v-else class="alert info todo">All required fields are filled in.</div>
          <div v-if="saveErr" class="alert err" style="white-space: pre-line">{{ saveErr }}</div>
          <div v-if="saveOk" class="alert info">{{ saveOk }}</div>
          <p class="hint" style="margin: 0">Saved to the database. To keep it in git too, put the same YAML in <span class="mono">tasks/</span>.</p>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.split { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 16px; align-items: start; }
.right { position: sticky; top: 92px; }
.yaml { margin-bottom: 0; max-height: calc(100vh - 112px); display: flex; flex-direction: column; }
.yaml-pre { white-space: pre; word-break: normal; flex: 1; min-height: 160px; max-height: none; margin-bottom: 12px; overflow: auto; }
.todo { margin: 0 0 12px; max-height: 190px; overflow: auto; }
.todo ul { margin: 6px 0 0; padding-left: 18px; }
.req { color: var(--bad); }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.left .card h2 { margin-bottom: 12px; }
@media (max-width: 1100px) { .split { grid-template-columns: 1fr; } .right { position: static; } .yaml { max-height: none; } }
</style>
