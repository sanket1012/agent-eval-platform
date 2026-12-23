<script setup lang="ts">
import { useRouter } from 'vue-router';
import Icon from './Icon.vue';

/** Flat, full-width page title bar: title, caption, optional back arrow, actions on the right (default slot). */
defineProps<{ title?: string; caption?: string; back?: string }>();
const router = useRouter();
</script>

<template>
  <header class="page-header">
    <div class="ph-left">
      <button v-if="back" class="ph-back" aria-label="Back" @click="router.push(back)"><Icon name="back" /></button>
      <div class="ph-text">
        <h1><slot name="title">{{ title }}</slot></h1>
        <p v-if="caption || $slots.caption" class="ph-caption"><slot name="caption">{{ caption }}</slot></p>
      </div>
    </div>
    <div class="ph-actions"><slot /></div>
  </header>
</template>
