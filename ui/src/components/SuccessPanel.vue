<script setup lang="ts">
/**
 * End-to-end success by config, with its 95% interval over tasks. The per-config rates, counts and retries are in the results table
 * above; this plot only adds the picture for the rate that counts an infrastructure failure as not successful.
 */
import { computed } from 'vue';
import ForestPlot from './ForestPlot.vue';
import type { Analysis } from '../types';

const props = defineProps<{ analysis: Analysis }>();
const system = computed(() => props.analysis.leaderboard.filter((l) => l.system_pass_rate).map((l) => ({ label: l.label, ...l.system_pass_rate!, note: `${l.success.n_finalized} finalized trials` })));
</script>

<template>
  <div v-if="system.length" class="card"><h2>End-to-end success by config, % <span class="muted" style="font-weight: 400">(95% interval over tasks)</span></h2>
    <ForestPlot :rows="system" :domain="[0, 1]" :format="(n: number) => (n * 100).toFixed(0)" :label-width="210" /></div>
</template>
