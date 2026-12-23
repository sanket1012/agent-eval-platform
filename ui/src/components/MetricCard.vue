<script setup lang="ts">
import Icon from './Icon.vue';

/** Compact clickable card used as a filter: icon, small label, count. The selected card gets a coloured border. */
defineProps<{ label: string; value: number | string; icon: string; tone: 'primary' | 'success' | 'warning' | 'error' | 'neutral'; selected?: boolean }>();
defineEmits<{ (e: 'select'): void }>();
</script>

<template>
  <button class="metric" :class="[tone, { selected }]" type="button" @click="$emit('select')">
    <span class="icon-box"><Icon :name="icon" /></span>
    <span><span class="overline">{{ label }}</span><span class="count">{{ value }}</span></span>
  </button>
</template>
