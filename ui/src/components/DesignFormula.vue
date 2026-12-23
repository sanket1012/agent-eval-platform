<script setup lang="ts">
/** The shape of an experiment as arithmetic: configs × tasks × trials each = total trials. */
defineProps<{ configs: number; tasks: number; trials: number; compact?: boolean }>();
</script>

<template>
  <div class="formula" :class="{ compact }">
    <div class="term"><b>{{ configs || '–' }}</b><span>configs</span></div><i>×</i>
    <div class="term"><b>{{ tasks || '–' }}</b><span>tasks</span></div><i>×</i>
    <div class="term"><b>{{ trials || '–' }}</b><span>trials each</span></div><i>=</i>
    <div class="term total"><b>{{ configs && tasks && trials ? configs * tasks * trials : '–' }}</b><span>total trials</span></div>
  </div>
</template>
