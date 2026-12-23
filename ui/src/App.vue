<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router';
import { useExperiments } from './live';

const { inProgress } = useExperiments();
</script>

<template>
  <nav class="nav">
    <div class="inner">
      <RouterLink to="/" class="brand" active-class="" exact-active-class="">Agent Evals</RouterLink>
      <RouterLink to="/" exact-active-class="router-link-active">Home</RouterLink>
      <RouterLink to="/dashboard">Dashboard<span v-if="inProgress.length" class="pulse" :title="`${inProgress.length} experiment(s) in progress`" /></RouterLink>
      <RouterLink to="/experiments">Experiments</RouterLink>
      <RouterLink to="/new">New experiment</RouterLink>
      <RouterLink to="/configs">Configs</RouterLink>
      <RouterLink to="/tasks">Tasks</RouterLink>
    </div>
  </nav>
  <main class="shell"><RouterView /></main>
</template>
