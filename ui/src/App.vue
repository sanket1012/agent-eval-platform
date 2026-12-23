<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router';
</script>

<template>
  <nav class="nav">
    <div class="inner">
      <span class="brand">Agent Evals</span>
      <RouterLink to="/" exact-active-class="router-link-active">Experiments</RouterLink>
      <RouterLink to="/new">New experiment</RouterLink>
      <RouterLink to="/configs">Configs</RouterLink>
      <RouterLink to="/tasks">Tasks</RouterLink>
    </div>
  </nav>
  <main class="shell"><RouterView /></main>
</template>
