<script setup lang="ts">
import { RouterLink } from 'vue-router';
import Icon from './Icon.vue';

/** Large summary card: label, big value, subtitle, status colour on the top border, icon at the right. */
defineProps<{ label: string; value: string | number; sub?: string; tone?: 'success' | 'warning' | 'error' | 'primary'; icon?: string; to?: string }>();
</script>

<template>
  <component :is="to ? RouterLink : 'div'" :to="to" class="summary" :class="[tone ?? 'neutral', { link: !!to }]">
    <div>
      <div class="overline">{{ label }}</div>
      <div class="value">{{ value }}</div>
      <div v-if="sub" class="sub2">{{ sub }}</div>
    </div>
    <div v-if="icon" class="icon-box"><Icon :name="icon" /></div>
  </component>
</template>
