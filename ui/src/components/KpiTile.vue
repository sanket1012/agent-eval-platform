<script setup lang="ts">
import { RouterLink } from 'vue-router';
defineProps<{ label: string; value: string | number; sub?: string; tone?: 'good' | 'warn' | 'bad'; to?: string }>();
</script>

<template>
  <component :is="to ? RouterLink : 'div'" :to="to" class="tile" :class="[tone, { link: !!to }]">
    <small>{{ label }}</small>
    <div class="kpi">{{ value }}</div>
    <div v-if="sub" class="hint">{{ sub }}</div>
  </component>
</template>
