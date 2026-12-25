<script setup lang="ts">
/** One dot per trial: filled = passed, hollow = failed. Beyond `max` trials the dots would crowd the cell, so nothing is drawn (the count stays). */
const props = withDefaults(defineProps<{ passes: number; n: number; max?: number }>(), { max: 10 });
</script>

<template>
  <span v-if="n > 0 && n <= props.max" class="dots" role="img" :aria-label="`${passes} of ${n} trials passed`" :title="`${passes} of ${n} trials passed`">
    <i v-for="i in n" :key="i" :class="{ on: i <= passes }" />
  </span>
</template>

<style scoped>
.dots { display: inline-flex; gap: 3px; vertical-align: middle; }
.dots i { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid var(--placeholder); box-sizing: border-box; }
.dots i.on { background: var(--good-solid, #059669); border-color: var(--good-solid, #059669); }
</style>
