<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ done: number; error?: number; running?: number; total: number }>();
const w = (n: number) => (props.total ? `${(100 * n) / props.total}%` : '0%');
const title = computed(() => `${props.done} done, ${props.error ?? 0} infra errors, ${props.running ?? 0} in progress, of ${props.total}`);
</script>

<template>
  <div class="bar" :title="title">
    <i class="done" :style="{ width: w(done) }" /><i class="err" :style="{ width: w(error ?? 0) }" /><i class="run" :style="{ width: w(running ?? 0) }" />
  </div>
</template>
