<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '../api';
import { dt } from '../format';
import ProgressBar from '../components/ProgressBar.vue';
import type { ExperimentRow } from '../types';

const rows = ref<ExperimentRow[]>([]);
const error = ref('');
const loaded = ref(false);
const router = useRouter();
let timer: ReturnType<typeof setInterval>;

async function load() {
  try { rows.value = await api.experiments(); error.value = ''; } catch (e) { error.value = (e as Error).message; } finally { loaded.value = true; }
}
const state = (r: ExperimentRow) => (r.cancelled ? ['cancelled', 'b-neutral'] : r.finished >= r.trials ? ['finished', 'b-good'] : ['running', 'b-warn']);
onMounted(() => { load(); timer = setInterval(load, 4000); });   // live progress while trials run
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="page-head">
    <div><h1>Experiments</h1><p class="sub">Each experiment runs every task under every selected config, N times, then compares them.</p></div>
    <RouterLink class="btn primary" to="/new">New experiment</RouterLink>
  </div>
  <div v-if="error" class="alert err">Could not reach the API: {{ error }}</div>
  <div class="card" style="padding: 0">
    <table>
      <thead><tr><th>Name</th><th>Hypothesis</th><th class="num">N</th><th style="width: 190px">Progress</th><th>State</th><th>Created</th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.id" class="click" @click="router.push(`/experiments/${r.id}`)">
          <td><RouterLink :to="`/experiments/${r.id}`" @click.stop>{{ r.name }}</RouterLink></td>
          <td class="muted" style="max-width: 420px">{{ r.hypothesis ?? '' }}</td>
          <td class="num">{{ r.n_trials }}</td>
          <td><ProgressBar :done="r.finished - r.errors" :error="r.errors" :total="r.trials" />
            <div class="hint">{{ r.finished }} / {{ r.trials }} trials<span v-if="r.errors"> · {{ r.errors }} infra errors</span></div></td>
          <td><span class="badge" :class="state(r)[1]">{{ state(r)[0] }}</span></td>
          <td class="muted nowrap">{{ dt(r.created_at) }}</td>
        </tr>
        <tr v-if="loaded && !rows.length"><td colspan="6" class="muted" style="padding: 24px">No experiments yet. <RouterLink to="/new">Create one</RouterLink>.</td></tr>
      </tbody>
    </table>
  </div>
</template>
