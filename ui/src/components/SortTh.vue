<script setup lang="ts">
import type { SortState } from '../sort';
defineProps<{ s: SortState; k: string }>();
</script>

<template>
  <th class="sortable" tabindex="0" :aria-sort="s.key.value === k ? (s.dir.value === 'asc' ? 'ascending' : 'descending') : 'none'" @click="s.toggle(k)" @keydown.enter.prevent="s.toggle(k)" @keydown.space.prevent="s.toggle(k)">
    <slot /><span class="arrow" aria-hidden="true">{{ s.key.value === k ? (s.dir.value === 'asc' ? '▲' : '▼') : '↕' }}</span>
  </th>
</template>
