<script setup lang="ts">
import { ref } from 'vue';
import Modal from './Modal.vue';

/** The bar shown while picking what to delete, and the confirmation dialog that lists exactly what will go. */
defineProps<{ noun: string; labels: string[]; busy?: boolean; error?: string }>();
const emit = defineEmits<{ cancel: []; confirm: [] }>();
const confirming = ref(false);
</script>

<template>
  <div class="card row delbar">
    <b>Select what to delete</b>
    <span class="muted">{{ labels.length }} selected</span>
    <span class="spacer" />
    <button class="btn" @click="emit('cancel')">Cancel</button>
    <button class="btn danger" :disabled="!labels.length" @click="confirming = true">Delete{{ labels.length ? ` ${labels.length}` : '' }}…</button>
  </div>
  <Modal v-if="confirming" :title="`Delete ${labels.length} ${noun}${labels.length === 1 ? '' : 's'}?`" @close="confirming = false">
    <ul class="dellist"><li v-for="l in labels" :key="l" class="mono">{{ l }}</li></ul>
    <p class="hint">This cannot be undone.</p>
    <p v-if="error" class="bad" role="alert">{{ error }}</p>
    <div class="row">
      <span class="spacer" />
      <button class="btn" @click="confirming = false">Keep</button>
      <button class="btn danger" :disabled="busy" @click="emit('confirm')">{{ busy ? 'Deleting…' : 'Delete' }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.delbar { border-color: var(--bad-line); background: var(--bad-bg); }
.dellist { margin: 0 0 8px; padding: 0 0 0 18px; max-height: 260px; overflow: auto; }
</style>
