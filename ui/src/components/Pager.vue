<script setup lang="ts">
import { computed } from 'vue';

/** "1–20 of 435" with previous/next and a page-size choice. Renders nothing when everything fits on one page of the default size, unless `always` is set. */
const props = defineProps<{ total: number; page: number; size: number; always?: boolean }>();
const emit = defineEmits<{ (e: 'update:page', v: number): void; (e: 'update:size', v: number): void }>();
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.size)));
const from = computed(() => (props.total ? (props.page - 1) * props.size + 1 : 0));
const to = computed(() => Math.min(props.total, props.page * props.size));
</script>

<template>
  <div v-if="always || total > 20" class="pager">
    <span class="muted">{{ from }}–{{ to }} of {{ total }}</span>
    <span class="spacer" />
    <label class="inline-select">Rows per page
      <select :value="size" @change="emit('update:size', Number(($event.target as HTMLSelectElement).value))"><option>20</option><option>50</option><option>100</option></select></label>
    <button class="btn small" :disabled="page <= 1" @click="emit('update:page', page - 1)">Previous</button>
    <span class="muted">Page {{ page }} of {{ pages }}</span>
    <button class="btn small" :disabled="page >= pages" @click="emit('update:page', page + 1)">Next</button>
  </div>
</template>
