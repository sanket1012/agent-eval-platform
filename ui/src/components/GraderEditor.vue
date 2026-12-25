<script setup lang="ts">
import { CUSTOM, DIMENSION_LABELS, GRADER_DEFS, JUDGE_DIMENSIONS, changeGraderType, graderDef, makeSource, newCriterion, sourceKind, sourcePath, type Criterion, type FileRow, type GraderForm } from '../taskForm';
import FilesEditor from './FilesEditor.vue';

const props = defineProps<{ g: GraderForm; n: number; canRemove: boolean }>();
defineEmits<{ remove: [] }>();
const def = () => graderDef(props.g.type);
const crit = (k: string) => props.g.values[k] as Criterion[];
const files = (k: string) => props.g.values[k] as FileRow[];
</script>

<template>
  <div class="grader-box">
    <div class="row" style="margin-bottom: 10px">
      <b>Grader {{ n }}</b>
      <select :value="g.type" style="width: 190px" @change="changeGraderType(g, ($event.target as HTMLSelectElement).value)">
        <option v-for="d in GRADER_DEFS" :key="d.type" :value="d.type">{{ d.label }}</option>
        <option :value="CUSTOM">other (custom type)</option>
      </select>
      <span class="hint grow">{{ def()?.blurb ?? 'A grader type added to the worker.' }}</span>
      <button class="btn small" :disabled="!canRemove" title="A task needs at least one grader" @click="$emit('remove')">Remove</button>
    </div>
    <label v-if="g.type === CUSTOM" class="field"><span>Type name <b class="req">*</b></span><input v-model="g.customType" type="text" class="mono" placeholder="my_grader" /></label>

    <template v-for="f in def()?.fields ?? []" :key="f.key">
      <label v-if="f.kind === 'bool'" class="check"><input v-model="g.values[f.key]" type="checkbox" /> {{ f.label }}</label>
      <div v-else class="field">
        <span class="lbl">{{ f.label }} <b v-if="f.required" class="req" title="Required">*</b><i v-if="f.hint" class="hint"> · {{ f.hint }}</i></span>
        <template v-if="f.kind === 'criteria'">
          <div v-for="(c, i) in crit(f.key)" :key="i" class="crit">
            <div class="row">
              <input v-model="c.id" type="text" class="mono" placeholder="id (optional)" style="width: 140px" aria-label="Criterion id" />
              <select v-model="c.dimension" style="width: 170px" aria-label="Dimension" :title="'Dimension: what this criterion measures'">
                <option v-for="d in JUDGE_DIMENSIONS" :key="d" :value="d">{{ DIMENSION_LABELS[d] }}</option>
              </select>
              <label class="check inline" title="If a required criterion is not met the grader fails, whatever the score"><input v-model="c.required" type="checkbox" /> required</label>
              <span class="grow" />
              <button class="btn small" :disabled="crit(f.key).length < 2" @click="crit(f.key).splice(i, 1)">×</button>
            </div>
            <input v-model="c.text" type="text" class="full" placeholder="e.g. Correctly identifies the payable amount" aria-label="Criterion text" />
          </div>
          <button class="btn small" @click="crit(f.key).push(newCriterion())">Add criterion</button>
        </template>
        <div v-else-if="f.kind === 'source'" class="row">
          <select :value="sourceKind(g.values[f.key] as string)" style="width: 230px" @change="g.values[f.key] = makeSource(($event.target as HTMLSelectElement).value, sourcePath(g.values[f.key] as string))">
            <option value="final_response">The agent's final reply</option>
            <option value="file">A file in the workspace</option>
          </select>
          <input v-if="sourceKind(g.values[f.key] as string) === 'file'" :value="sourcePath(g.values[f.key] as string)" type="text" class="mono grow" placeholder="reply.md"
            @input="g.values[f.key] = makeSource('file', ($event.target as HTMLInputElement).value)" />
        </div>
        <FilesEditor v-else-if="f.kind === 'files'" :model-value="files(f.key)" add-label="Add a test file" name-placeholder="test_solution.py" />
        <select v-else-if="f.kind === 'select'" v-model="g.values[f.key] as string"><option v-for="o in f.options" :key="o">{{ o }}</option></select>
        <textarea v-else-if="f.kind === 'textarea' || f.kind === 'json' || f.kind === 'list'" v-model="g.values[f.key] as string" :class="{ mono: f.kind === 'json' }" rows="3" spellcheck="false" :placeholder="f.placeholder" />
        <input v-else-if="f.kind === 'number'" v-model="g.values[f.key] as string" type="text" inputmode="decimal" :placeholder="f.placeholder" style="max-width: 160px" />
        <input v-else v-model="g.values[f.key] as string" type="text" :class="{ mono: f.key === 'path' || f.key === 'regex' }" :placeholder="f.placeholder" />
      </div>
    </template>

    <label v-if="g.type === CUSTOM || g.extra" class="field"><span class="lbl">{{ g.type === CUSTOM ? 'Settings (JSON object)' : 'Other settings in this grader (JSON, kept as they are)' }}</span>
      <textarea v-model="g.extra" class="mono" rows="3" spellcheck="false" placeholder='{"key": "value"}' /></label>

    <div class="row score">
      <span class="hint">Scoring</span>
      <label class="check"><input v-model="g.required" type="checkbox" /> must pass for the task to pass</label>
      <label class="check">weight <input v-model="g.weight" type="text" inputmode="decimal" placeholder="1" style="width: 70px" /></label>
    </div>
  </div>
</template>

<style scoped>
.grader-box { border: 1px solid var(--line, #eaecf0); border-radius: 8px; padding: 14px 16px 10px; margin-bottom: 12px; background: var(--gray50, #f9fafb); }
.lbl { display: block; font-size: 12px; font-weight: 500; color: var(--ink2); margin-bottom: 6px; }
.lbl .hint { font-weight: 400; font-style: normal; }
.field { margin-bottom: 14px; }
.check { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; }
.check input[type=checkbox] { width: auto; }
.crit { margin-bottom: 10px; padding: 8px 10px; border: 1px solid var(--line, #eaecf0); border-radius: 6px; background: #fff; } .crit .row { margin-bottom: 6px; } .crit .full { width: 100%; } .check.inline { margin: 0; white-space: nowrap; }
.grow { flex: 1; }
.score { border-top: 1px dashed var(--line, #eaecf0); padding-top: 10px; margin-top: 4px; }
.score .check { margin: 0; }
.req { color: var(--bad, #d92d20); }
</style>
