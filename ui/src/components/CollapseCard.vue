<script setup lang="ts">
/** A card whose body can be folded away. The header always shows the title, a required marker and a one-line summary. */
const open = defineModel<boolean>('open', { default: true });
defineProps<{ title: string; required?: boolean; optional?: boolean; summary?: string }>();
</script>

<template>
  <section class="card cc" :class="{ closed: !open }">
    <header class="cc-head" role="button" tabindex="0" :aria-expanded="open" @click="open = !open" @keydown.enter.prevent="open = !open" @keydown.space.prevent="open = !open">
      <span class="chev" aria-hidden="true" />
      <h2>{{ title }} <b v-if="required" class="req" title="Required">*</b><span v-if="optional" class="hint">(optional)</span></h2>
      <span v-if="!open && summary" class="sum">{{ summary }}</span>
      <span class="spacer" />
      <span v-if="$slots.actions" class="acts" @click.stop><slot name="actions" /></span>
    </header>
    <div v-show="open" class="cc-body"><slot /></div>
  </section>
</template>

<style scoped>
.cc { padding: 0; }
.cc-head { display: flex; align-items: center; gap: 10px; padding: 16px 24px; cursor: pointer; user-select: none; }
.cc-head:focus-visible { outline: 2px solid var(--primary-line); outline-offset: -2px; border-radius: var(--radius-lg); }
.cc-head h2 { margin: 0; flex: none; white-space: nowrap; }
.cc-body { padding: 0 24px 20px; }
.chev { width: 7px; height: 7px; border-right: 2px solid var(--ink3); border-bottom: 2px solid var(--ink3); transform: rotate(45deg); margin: -3px 4px 0 2px; transition: transform .15s; flex: none; }
.closed .chev { transform: rotate(-45deg); margin-top: 0; }
.sum { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.spacer { flex: 1 0 0; min-width: 0; }
.req { color: var(--bad); }
.acts { display: flex; gap: 8px; flex: none; white-space: nowrap; }
</style>
