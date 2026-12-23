<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import ProgressBar from '../components/ProgressBar.vue';
import { dt, expCode, expState, usd } from '../format';
import { useExperiments } from '../live';

const { state } = useExperiments();
const router = useRouter();
const filter = ref<'all' | 'active' | 'done'>('all');
const rows = computed(() => state.rows.filter((r) => {
  const k = expState(r).key;
  return filter.value === 'all' || (filter.value === 'active' ? k === 'running' || k === 'queued' : k === 'completed' || k === 'cancelled');
}));
</script>

<template>
  <div class="page-head">
    <div><h1>Experiments</h1><p class="sub">Each experiment runs every task under every selected config, N times, then compares them. Numbered in the order they were created.</p></div>
    <RouterLink class="btn primary" to="/new">New experiment</RouterLink>
  </div>
  <div v-if="state.error" class="alert err">Could not reach the API: {{ state.error }}</div>
  <div class="row" style="margin-bottom: 12px">
    <div class="seg"><button :class="{ on: filter === 'all' }" @click="filter = 'all'">All</button><button :class="{ on: filter === 'active' }" @click="filter = 'active'">In progress</button><button :class="{ on: filter === 'done' }" @click="filter = 'done'">Finished</button></div>
    <span class="muted">{{ rows.length }} shown</span>
  </div>
  <div class="card" style="padding: 0; overflow-x: auto">
    <table>
      <thead><tr><th>ID</th><th>Title</th><th title="configs × tasks × trials per task per config">Design</th><th style="width: 190px">Progress</th><th>State</th><th class="num">Spend</th><th>Created</th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.id" class="click" @click="router.push(`/experiments/${r.id}`)">
          <td class="nowrap"><RouterLink :to="`/experiments/${r.id}`" @click.stop><b>{{ expCode(r.seq) }}</b></RouterLink></td>
          <td :title="r.hypothesis ?? ''">{{ r.name }}</td>
          <td class="nowrap">{{ r.n_configs }} × {{ r.n_tasks }} × {{ r.n_trials }}<div class="hint">{{ r.trials }} trials</div></td>
          <td><ProgressBar :done="r.finished - r.errors" :error="r.errors" :running="r.running" :total="r.trials" />
            <div class="hint">{{ r.finished }} / {{ r.trials }}<span v-if="r.errors"> · {{ r.errors }} infra errors</span></div></td>
          <td><span class="badge" :class="expState(r).cls">{{ expState(r).label }}</span></td>
          <td class="num">{{ usd(r.cost_usd) }}</td>
          <td class="muted nowrap">{{ dt(r.created_at) }}</td>
        </tr>
        <tr v-if="state.loaded && !rows.length"><td colspan="7" class="muted" style="padding: 24px">{{ state.rows.length ? 'No experiments match this filter.' : 'No experiments yet.' }} <RouterLink v-if="!state.rows.length" to="/new">Create one</RouterLink>.</td></tr>
      </tbody>
    </table>
  </div>
  <p class="hint">Design = configs × tasks × trials per task per config. Not sure how to read the results? Start on the <RouterLink to="/">home page</RouterLink>.</p>
</template>
