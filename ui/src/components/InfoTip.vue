<script setup lang="ts">
import { ref } from 'vue';

/** A small (i) next to a title. The explanation shows on hover or keyboard focus instead of taking up a line on the page.
 *  The popover is position: fixed so a scrolling table card cannot clip it. */
const open = ref(false);
const pos = ref({ top: 0, left: 0 });
const WIDTH = 340;
function show(e: Event) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  pos.value = { top: r.bottom + 6, left: Math.max(8, Math.min(r.left - 8, window.innerWidth - WIDTH - 12)) };
  open.value = true;
}
</script>

<template>
  <span class="info" tabindex="0" role="note" @mouseenter="show" @focus="show" @mouseleave="open = false" @blur="open = false">
    <span class="dot" aria-hidden="true">i</span>
    <span v-if="open" class="tip" role="tooltip" :style="{ top: pos.top + 'px', left: pos.left + 'px', width: WIDTH + 'px' }"><slot /></span>
  </span>
</template>

<style scoped>
.info { display: inline-flex; vertical-align: middle; margin-left: 6px; cursor: help; outline: none; }
.dot { width: 16px; height: 16px; border-radius: 50%; border: 1px solid var(--line-input); color: var(--ink3); font: 600 11px/14px Inter, sans-serif; text-align: center; font-style: normal; text-transform: none; letter-spacing: 0; }
.info:hover .dot, .info:focus-visible .dot { background: var(--primary-bg); color: var(--primary); border-color: var(--primary-line); }
.tip { position: fixed; z-index: 100; background: #101828; color: #f2f4f7; padding: 8px 12px; border-radius: 8px; font: 400 12px/1.5 Inter, sans-serif; text-transform: none; letter-spacing: 0; box-shadow: 0 8px 20px rgba(16, 24, 40, .25); white-space: normal; text-align: left; }
</style>
