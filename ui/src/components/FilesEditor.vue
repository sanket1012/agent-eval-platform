<script setup lang="ts">
import type { FileRow } from '../taskForm';

/** A list of files: a name and its content per row. Used for the task's workspace files and for hidden pytest files. */
const rows = defineModel<FileRow[]>({ required: true });
defineProps<{ addLabel?: string; namePlaceholder?: string }>();
</script>

<template>
  <div>
    <div v-for="(r, i) in rows" :key="i" class="file-row">
      <div class="row name-row">
        <input v-model="r.path" type="text" class="mono" :placeholder="namePlaceholder ?? 'notes.txt'" />
        <button class="btn small" title="Remove this file" @click="rows.splice(i, 1)">Remove</button>
      </div>
      <textarea v-model="r.content" class="mono" rows="4" spellcheck="false" placeholder="File content" />
    </div>
    <button class="btn small" @click="rows.push({ path: '', content: '' })">{{ addLabel ?? 'Add a file' }}</button>
  </div>
</template>

<style scoped>
.file-row { margin-bottom: 10px; }
.name-row { display: flex; flex-wrap: nowrap; gap: 8px; margin-bottom: 6px; }
.name-row input { flex: 1; min-width: 0; }
</style>
