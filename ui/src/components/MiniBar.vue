<script setup lang="ts">
/** A number with a bar behind it, scaled to `max` (the largest value in the column) so rows can be compared at a glance. The number stays as text.
 *  `tone` colours the bar (green best, blue in between, red worst); the colour is only a cue, the numbers carry the meaning. */
const props = defineProps<{ value: number | null | undefined; max: number; tone?: 'good' | 'mid' | 'bad' }>();
const w = () => (props.value == null || !(props.max > 0) ? 0 : Math.min(100, Math.max(0, (props.value / props.max) * 100)));
</script>

<template>
  <span class="mini" :class="`tone-${tone ?? 'mid'}`"><i :style="{ width: w() + '%' }" /><span class="v"><slot /></span></span>
</template>

<style scoped>
.mini { position: relative; display: block; min-width: 96px; height: 24px; background: var(--gray50); border-radius: 4px; overflow: hidden; text-align: right; }
.mini i { position: absolute; inset: 0 auto 0 0; background: var(--primary-line); opacity: .75; }
.tone-good i { background: var(--good-line, #abefc6); opacity: 1; } .tone-bad i { background: var(--bad-line, #fecdca); opacity: 1; }
.v { position: relative; display: block; padding: 0 8px; line-height: 24px; font-variant-numeric: tabular-nums; }
</style>
