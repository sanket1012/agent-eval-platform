<script setup lang="ts">
import { harnessName, modelParts, settingChips } from '../format';
import type { ConfigSpec } from '../types';
import DesignFormula from './DesignFormula.vue';

/** What is being compared, laid out as a table (one row per config) instead of a sentence. */
defineProps<{ configs: { label: string; spec: ConfigSpec }[]; nTasks: number; nTrials: number }>();
</script>

<template>
  <div class="card">
    <div class="row" style="justify-content: space-between; align-items: flex-start">
      <h2 style="margin: 0">Design</h2>
      <DesignFormula :configs="configs.length" :tasks="nTasks" :trials="nTrials" />
    </div>
    <p class="hint" style="margin: 6px 0 10px">Every task runs under every config, repeated for each trial. Rows differ in as few columns as possible, so a difference in results can be attributed to those columns.</p>
    <div style="overflow-x: auto">
      <table class="design">
        <thead><tr><th>Config</th><th>Harness</th><th>Model</th><th>Memory</th><th>Skills</th><th class="num">Temp.</th><th>Other</th></tr></thead>
        <tbody>
          <tr v-for="c in configs" :key="c.label">
            <td><b>{{ c.label }}</b></td>
            <td>{{ harnessName(c.spec.harness) }}</td>
            <td><span class="mono">{{ modelParts(c.spec.model).name }}</span><div v-if="modelParts(c.spec.model).provider" class="hint">{{ modelParts(c.spec.model).provider }}</div></td>
            <td><span class="chip" :class="`t-${settingChips(c.spec.settings).memory.tone}`">{{ settingChips(c.spec.settings).memory.text }}</span></td>
            <td><span class="chip" :class="`t-${settingChips(c.spec.settings).skills.tone}`">{{ settingChips(c.spec.settings).skills.text }}</span></td>
            <td class="num">{{ settingChips(c.spec.settings).temperature }}</td>
            <td><span v-for="o in settingChips(c.spec.settings).other" :key="o.key" class="chip">{{ o.text }}</span><span v-if="!settingChips(c.spec.settings).other.length" class="muted">–</span></td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
