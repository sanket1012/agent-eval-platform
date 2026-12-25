<script setup lang="ts">
/** Parts of a whole as one bar (for example tasks that always / sometimes / never pass). Zero parts are left out; the number stays inside its segment. */
export interface Seg { value: number; tone: 'good' | 'warn' | 'bad'; label: string }
defineProps<{ segments: Seg[] }>();
</script>

<template>
  <span class="stack" role="img" :aria-label="segments.map((s) => `${s.value} ${s.label}`).join(', ')" :title="segments.map((s) => `${s.value} ${s.label}`).join(' · ')">
    <i v-for="s in segments.filter((x) => x.value > 0)" :key="s.label" :class="`seg-${s.tone}`" :style="{ flex: s.value }">{{ s.value }}</i>
  </span>
</template>

<style scoped>
.stack { display: flex; gap: 2px; height: 24px; min-width: 150px; border-radius: 4px; overflow: hidden; }
.stack i { display: grid; place-items: center; min-width: 22px; font-style: normal; font-size: 12px; font-weight: 600; }
.seg-good { background: var(--good-line, #abefc6); color: var(--good, #067647); }
.seg-warn { background: #fedf89; color: #93370d; }
.seg-bad { background: var(--bad-line, #fecdca); color: var(--bad, #b42318); }
</style>
