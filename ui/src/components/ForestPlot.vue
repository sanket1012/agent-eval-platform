<script setup lang="ts">
/**
 * Interval plot: one row per item, a dot at the estimate and a whisker for the 95% interval.
 * With `zero` set, rows are coloured by whether the interval excludes 0 (green above, red below, grey if it straddles),
 * and a dashed line marks "no difference". Plain SVG: no chart library, so what is drawn is exactly what is computed.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

export interface ForestRow { label: string; est: number; lo: number; hi: number; note?: string }
const props = withDefaults(defineProps<{ rows: ForestRow[]; domain: [number, number]; zero?: boolean; format?: (n: number) => string; labelWidth?: number }>(), {
  zero: false, format: (n: number) => n.toFixed(2), labelWidth: 200,
});

// Drawn at true pixel size (1 unit = 1 CSS px) so the text is exactly as large as the text around it
// and never scales with the card width.
const box = ref<HTMLElement | null>(null);
const W = ref(960);
let ro: ResizeObserver | undefined;
onMounted(() => {
  const measure = () => { if (box.value && box.value.clientWidth > 0) W.value = Math.max(560, box.value.clientWidth); };
  measure();
  if (typeof ResizeObserver !== 'undefined' && box.value) { ro = new ResizeObserver(measure); ro.observe(box.value); }
});
onBeforeUnmount(() => ro?.disconnect());

const RIGHT = 170, ROW = 30, TOP = 6, AXIS = 24;
const x0 = computed(() => props.labelWidth);
const x1 = computed(() => W.value - RIGHT);
const height = computed(() => TOP + props.rows.length * ROW + AXIS);
const sx = (v: number) => x0.value + ((Math.min(Math.max(v, props.domain[0]), props.domain[1]) - props.domain[0]) / (props.domain[1] - props.domain[0])) * (x1.value - x0.value);
const ticks = computed(() => Array.from({ length: 5 }, (_, i) => props.domain[0] + ((props.domain[1] - props.domain[0]) * i) / 4));
const tone = (r: ForestRow) => (!props.zero ? 'neu' : r.lo > 0 ? 'pos' : r.hi < 0 ? 'neg' : 'neu');
const clip = (s: string, n = 30) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
</script>

<template>
  <div ref="box" class="forest-box"><svg class="forest" :viewBox="`0 0 ${W} ${height}`" :width="W" :height="height" role="img" :aria-label="rows.map((r) => `${r.label} ${format(r.est)} from ${format(r.lo)} to ${format(r.hi)}`).join('; ')">
    <g v-for="t in ticks" :key="t">
      <line class="grid" :x1="sx(t)" :x2="sx(t)" :y1="TOP" :y2="height - AXIS" />
      <text class="tick" :x="sx(t)" :y="height - 8" text-anchor="middle">{{ format(t) }}</text>
    </g>
    <line v-if="zero && domain[0] < 0 && domain[1] > 0" class="zero" :x1="sx(0)" :x2="sx(0)" :y1="TOP" :y2="height - AXIS" />
    <g v-for="(r, i) in rows" :key="r.label" :class="tone(r)">
      <title>{{ r.label }}: {{ format(r.est) }} (95% CI {{ format(r.lo) }} to {{ format(r.hi) }}){{ r.note ? ' - ' + r.note : '' }}</title>
      <text :x="x0 - 10" :y="TOP + i * ROW + ROW / 2 + 4" text-anchor="end">{{ clip(r.label, Math.floor(labelWidth / 6.6)) }}</text>
      <line :x1="sx(r.lo)" :x2="sx(r.hi)" :y1="TOP + i * ROW + ROW / 2" :y2="TOP + i * ROW + ROW / 2" stroke-width="2.5" />
      <line :x1="sx(r.lo)" :x2="sx(r.lo)" :y1="TOP + i * ROW + ROW / 2 - 5" :y2="TOP + i * ROW + ROW / 2 + 5" stroke-width="2" />
      <line :x1="sx(r.hi)" :x2="sx(r.hi)" :y1="TOP + i * ROW + ROW / 2 - 5" :y2="TOP + i * ROW + ROW / 2 + 5" stroke-width="2" />
      <circle :cx="sx(r.est)" :cy="TOP + i * ROW + ROW / 2" r="5" stroke="#fff" stroke-width="1.5" />
      <text :x="x1 + 12" :y="TOP + i * ROW + ROW / 2 + 4" style="fill: var(--ink); stroke: none">{{ format(r.est) }} <tspan class="tick" style="fill: var(--muted)">[{{ format(r.lo) }}, {{ format(r.hi) }}]</tspan></text>
    </g>
  </svg></div>
</template>
