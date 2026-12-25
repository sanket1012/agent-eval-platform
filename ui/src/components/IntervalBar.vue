<script setup lang="ts">
/**
 * One estimate with its 95% interval, drawn inline (a table cell is enough room). The scale is symmetric, -domain..+domain,
 * and shared by all rows of a table so bars can be compared; the dashed line is "no change".
 * Colour follows the interval: green if it stays above 0, red if below, grey if it straddles 0. The numbers always stay in
 * text beside it: the bar is a picture of them, never their only form.
 */
import { computed } from 'vue';

const props = defineProps<{ est: number; lo: number; hi: number; domain: number; neutral?: boolean; flip?: boolean; label?: string }>();
const at = (v: number) => `${((Math.min(Math.max(v, -props.domain), props.domain) + props.domain) / (2 * props.domain)) * 100}%`;
const tone = computed(() => {   // `flip`: lower is better, so a rise is red and a fall is green
  if (props.neutral) return 'neu';
  const up = props.lo > 0, down = props.hi < 0;
  return !up && !down ? 'neu' : up !== !!props.flip ? 'pos' : 'neg';
});
const range = computed(() => ({ left: at(props.lo), width: `calc(${at(props.hi)} - ${at(props.lo)})` }));
</script>

<template>
  <span class="ib" :class="tone" role="img" :aria-label="label ?? `estimate ${est}, interval ${lo} to ${hi}`">
    <i class="zero" /><i class="rng" :style="range" /><b class="est" :style="{ left: at(est) }" />
  </span>
</template>

<style scoped>
.ib { --c: var(--ink3); position: relative; display: block; height: 16px; min-width: 120px; }
.ib::before { content: ''; position: absolute; left: 0; right: 0; top: 7px; height: 2px; background: var(--line); }
.pos { --c: var(--good-solid, #059669); } .neg { --c: var(--bad, #d92d20); }
.zero { position: absolute; left: 50%; top: 0; bottom: 0; border-left: 1px dashed var(--ink3); }
.rng { position: absolute; top: 5px; height: 6px; border-radius: 3px; background: var(--c); opacity: .3; min-width: 2px; }
.est { position: absolute; top: 3px; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: var(--c); border: 1.5px solid #fff; box-sizing: border-box; width: 11px; height: 11px; }
</style>
