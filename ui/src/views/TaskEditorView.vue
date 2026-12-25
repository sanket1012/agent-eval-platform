<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { load } from 'js-yaml';
import { useRouter } from 'vue-router';
import { api } from '../api';
import CollapseCard from '../components/CollapseCard.vue';
import FilesEditor from '../components/FilesEditor.vue';
import GraderEditor from '../components/GraderEditor.vue';
import MockToolsEditor from '../components/MockToolsEditor.vue';
import PageHeader from '../components/PageHeader.vue';
import { emptyGrader, emptyTask, graderFromSpec, gradersFromPaste, specToYaml, taskFromSpec, taskToSpec, type TaskForm } from '../taskForm';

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

// The YAML text is editable. Form edits rewrite it; edits to it (when valid) rewrite the form. `fromYaml` stops the
// second direction from echoing back and replacing the text while it is being typed.
const yaml = ref('');
const yamlMode = ref<'preview' | 'edit'>('preview');
const yamlErr = ref('');
let fromYaml = false;
watch(built, (b) => { if (!fromYaml) { yaml.value = specToYaml(b.spec); yamlErr.value = ''; } }, { immediate: true });
/**
 * Pasting a complete task (id, a prompt or phases, and graders) replaces the whole YAML. Browsers insert pasted text at the cursor,
 * and the box starts with a template, so a plain paste produced duplicate keys, an error, and a form that stayed on the empty
 * default (one grader). A fragment (a single grader, a snippet) is not touched: it is inserted where the cursor is.
 */
function onPaste(e: ClipboardEvent) {
  const text = e.clipboardData?.getData('text') ?? '';
  let doc: unknown;
  try { doc = load(text); } catch { return; }
  const d = doc as Record<string, unknown> | null;
  if (d && typeof d === 'object' && !Array.isArray(d) && 'id' in d && 'graders' in d && ('prompt' in d || 'phases' in d)) { e.preventDefault(); onYaml(text); return; }
  // A bare list of graders pasted into the YAML box: add them all to the form (the YAML pane follows the form).
  const specs = gradersFromPaste(text);
  if (specs) { e.preventDefault(); addGraders(specs); }
}
/**
 * Pasting a list of graders into any box of the Graders section adds every one of them as its own grader card. An untouched
 * empty card (the starting one, or one just added with "Add a grader") is replaced rather than left behind.
 */
const graderNote = ref('');
function onGraderPaste(e: ClipboardEvent) {
  const specs = gradersFromPaste(e.clipboardData?.getData('text') ?? '');
  if (!specs) return;
  e.preventDefault(); e.stopPropagation();
  addGraders(specs);
}
function addGraders(specs: Record<string, unknown>[]) {
  const blank = JSON.stringify(emptyGrader());
  form.value.graders = [...form.value.graders.filter((g) => JSON.stringify(g) !== blank), ...specs.map(graderFromSpec)];
  graderNote.value = `Added ${specs.length} grader${specs.length === 1 ? '' : 's'} from the pasted YAML.`;
}
async function onYaml(text: string) {
  yaml.value = text;
  let doc: unknown;
  try { doc = load(text); } catch (e) {
    const why = (e as Error).message.split('\n')[0];
    // Two copies of id / prompt / graders almost always means a whole task was pasted INTO the existing YAML instead of over it.
    yamlErr.value = `Not valid YAML: ${why}.` + (why.includes('duplicated mapping key') ? ' Looks like text was pasted into the existing YAML: click in the box, select all (Cmd/Ctrl+A) and paste again.' : '');
    return;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { yamlErr.value = 'The YAML must be a set of keys (id, prompt, graders, …).'; return; }
  try {
    fromYaml = true;
    form.value = taskFromSpec(doc as Record<string, any>);
    yamlErr.value = '';
  } catch { yamlErr.value = 'Some values have an unexpected shape; the form could not read them.'; }
  await nextTick();
  fromYaml = false;
}
const ready = computed(() => !yamlErr.value && !built.value.errors.length);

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
// Which sections are open. Everything starts open; the header keeps a one-line summary while a section is folded.
// Only the first section starts open; the others show a one-line summary until opened.
const open = ref({ basics: true, prompt: false, files: false, graders: false, limits: false, tools: false });
const setAll = (v: boolean) => { for (const k of Object.keys(open.value) as (keyof typeof open.value)[]) open.value[k] = v; };
const basicsSummary = computed(() => [form.value.id || 'no id yet', form.value.category, form.value.difficulty].filter(Boolean).join(' · '));
const promptSummary = computed(() => (form.value.promptMode === 'prompt' ? form.value.prompt : form.value.phases.filter((p) => p.trim()).length + ' phases').trim().replace(/\s+/g, ' ').slice(0, 90) || 'empty');
const filesSummary = computed(() => (form.value.files.length ? form.value.files.map((f) => f.path || 'unnamed').join(', ') : 'none'));
const gradersSummary = computed(() => form.value.graders.map((g) => g.type === 'other' ? g.customType || 'custom' : g.type).join(', '));
const limitsSummary = computed(() => [form.value.maxSteps && `${form.value.maxSteps} steps`, form.value.timeoutS && `${form.value.timeoutS} s`].filter(Boolean).join(' · ') || 'defaults');
const toolsSummary = computed(() => (form.value.tools.length ? form.value.tools.map((t) => t.name || 'unnamed').join(', ') : 'none'));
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
        <div class="row fold-bar"><span class="hint">Sections fold away to keep the form short.</span><span class="spacer" />
          <button class="btn small" @click="setAll(true)">Expand all</button><button class="btn small" @click="setAll(false)">Collapse all</button></div>

        <CollapseCard v-model:open="open.basics" title="Basics" required :summary="basicsSummary">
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
        </CollapseCard>

        <CollapseCard v-model:open="open.prompt" title="Prompt" required :summary="promptSummary">
          <template #actions>
            <div class="seg"><button :class="{ on: form.promptMode === 'prompt' }" @click="form.promptMode = 'prompt'">One prompt</button><button :class="{ on: form.promptMode === 'phases' }" @click="form.promptMode = 'phases'">Phases</button></div>
          </template>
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
        </CollapseCard>

        <CollapseCard v-model:open="open.files" title="Workspace files" optional :summary="filesSummary">
          <p class="lead">Files placed in the agent's working folder before it starts, such as the code to fix or a document to summarise.</p>
          <FilesEditor v-model="form.files" />
        </CollapseCard>

        <CollapseCard v-model:open="open.graders" title="Graders" required :summary="gradersSummary">
          <p class="lead">How a trial is scored. Several graders can be combined; the task passes when every grader marked required passes.</p>
          <div @paste.capture="onGraderPaste">
            <GraderEditor v-for="(g, i) in form.graders" :key="i" :g="g" :n="i + 1" :can-remove="form.graders.length > 1" @remove="form.graders.splice(i, 1)" />
          </div>
          <button class="btn" @click="graderNote = ''; form.graders.push(emptyGrader())">Add a grader</button>
          <span v-if="graderNote" class="hint" style="margin-left: 10px">{{ graderNote }}</span>
          <span v-else class="hint" style="margin-left: 10px">Paste a list of graders (YAML) into any box above to add them all.</span>
        </CollapseCard>

        <CollapseCard v-model:open="open.limits" title="Limits" optional :summary="limitsSummary">
          <div class="grid2">
            <label class="field"><span>Max steps</span><input v-model="form.maxSteps" type="text" inputmode="numeric" placeholder="8" /><div class="hint">Model calls before the run is stopped and scored as a failure.</div></label>
            <label class="field"><span>Timeout (seconds)</span><input v-model="form.timeoutS" type="text" inputmode="numeric" placeholder="120" /><div class="hint">Wall-clock limit for one trial.</div></label>
          </div>
        </CollapseCard>

        <CollapseCard v-model:open="open.tools" title="Mock tools" optional :summary="toolsSummary"><MockToolsEditor v-model:tools="form.tools" v-model:builtin="form.builtin" hide-title /></CollapseCard>
      </div>

      <aside class="right">
        <div class="card yaml">
          <div class="row" style="margin-bottom: 8px"><h2 style="margin: 0">YAML</h2><span class="hint">what will be saved</span><span class="spacer" />
            <div class="seg"><button :class="{ on: yamlMode === 'preview' }" @click="yamlMode = 'preview'">Preview</button><button :class="{ on: yamlMode === 'edit' }" @click="yamlMode = 'edit'">Edit YAML</button></div>
            <button class="btn small" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button></div>
          <textarea v-if="yamlMode === 'edit'" :value="yaml" class="mono yaml-edit" spellcheck="false" @paste="onPaste" @input="onYaml(($event.target as HTMLTextAreaElement).value)" />
          <pre v-else class="block yaml-pre">{{ yaml }}</pre>
          <div v-if="yamlErr" class="alert err todo">{{ yamlErr }} The form keeps the last valid version until this is fixed.</div>
          <div v-else-if="built.errors.length" class="alert warn todo"><b>Still needed</b>
            <ul><li v-for="e in built.errors" :key="e">{{ e }}</li></ul></div>
          <div v-else class="alert info todo">All required fields are filled in.</div>
          <div v-if="saveErr" class="alert err" style="white-space: pre-line">{{ saveErr }}</div>
          <div v-if="saveOk" class="alert info">{{ saveOk }}</div>
          <p class="hint" style="margin: 0">Edit the form or the YAML, they stay in step. Saved to the database. To keep it in git too, put the same YAML in <span class="mono">tasks/</span>.</p>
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
.yaml-edit { flex: 1; min-height: 360px; height: auto; margin-bottom: 12px; white-space: pre; overflow: auto; font-size: 12px; line-height: 1.5; }
.todo { flex: none; margin: 0 0 12px; max-height: 190px; overflow: auto; }
.todo ul { margin: 6px 0 0; padding-left: 18px; }
.req { color: var(--bad); }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.fold-bar { margin-bottom: 12px; }
.fold-bar .hint { margin: 0; }
@media (max-width: 1100px) { .split { grid-template-columns: 1fr; } .right { position: static; } .yaml { max-height: none; } }
</style>
