<script setup lang="ts">
import { computed } from 'vue';
import { hypothesisParts } from '../format';

const props = defineProps<{ text: string | null | undefined }>();
const parts = computed(() => hypothesisParts(props.text));
</script>

<template>
  <div v-if="text" class="card">
    <h2>Hypotheses <span class="muted" style="font-weight: 400">(written before the results)</span></h2>
    <p v-if="parts.context" class="hint" style="margin: 0 0 8px">{{ parts.context }}</p>
    <div v-for="h in parts.items" :key="h.tag" class="hyp">
      <div><span class="chip t-on">{{ h.tag }}</span><div class="hint">{{ h.kind }}</div></div>
      <div>{{ h.text }}</div>
    </div>
  </div>
</template>
