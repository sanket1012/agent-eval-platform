<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

/** A plain dialog: backdrop click, the X and Esc close it; focus moves into it and back to where it came from. */
defineProps<{ title: string; subtitle?: string; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const box = ref<HTMLElement | null>(null);
let from: Element | null = null;
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') emit('close'); };
onMounted(async () => { from = document.activeElement; document.addEventListener('keydown', onKey); await nextTick(); box.value?.focus(); });
onBeforeUnmount(() => { document.removeEventListener('keydown', onKey); (from as HTMLElement | null)?.focus?.(); });
</script>

<template>
  <div class="backdrop" @mousedown.self="emit('close')">
    <div ref="box" class="dialog" :class="{ wide }" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1">
      <header>
        <div><h2>{{ title }}</h2><p v-if="subtitle" class="hint">{{ subtitle }}</p></div>
        <button class="x" aria-label="Close" @click="emit('close')">×</button>
      </header>
      <div class="body"><slot /></div>
    </div>
  </div>
</template>

<style scoped>
.backdrop { position: fixed; inset: 0; z-index: 50; background: rgba(16, 24, 40, .45); display: flex; align-items: flex-start; justify-content: center; padding: 6vh 20px 20px; overflow: auto; }
.dialog { background: var(--panel); border-radius: var(--radius-lg); box-shadow: 0 20px 48px rgba(16, 24, 40, .25); width: 100%; max-width: 680px; outline: none; }
.dialog.wide { max-width: 820px; }
header { display: flex; justify-content: space-between; gap: 16px; padding: 18px 24px 12px; border-bottom: 1px solid var(--line); }
header h2 { margin: 0; font-size: 16px; } header .hint { margin: 2px 0 0; }
.x { border: 0; background: none; font-size: 24px; line-height: 1; color: var(--ink3); cursor: pointer; padding: 0 4px; height: 28px; }
.x:hover { color: var(--ink); }
.body { padding: 16px 24px 22px; }
</style>
