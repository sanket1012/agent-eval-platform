<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import MetricCard from '../components/MetricCard.vue';
import PageHeader from '../components/PageHeader.vue';
import Pager from '../components/Pager.vue';
import { usePager } from '../pager';
import ProgressBar from '../components/ProgressBar.vue';
import { dt, expCode, expState, usd } from '../format';
import { useExperiments } from '../live';

const { state } = useExperiments();
const router = useRouter();
type F = 'all' | 'active' | 'completed' | 'cancelled';
const filter = ref<F>('all');
const kind = (r: (typeof state.rows)[number]): F => { const k = expState(r).key; return k === 'running' || k === 'queued' ? 'active' : k === 'completed' ? 'completed' : 'cancelled'; };
const n = (f: F) => state.rows.filter((r) => f === 'all' || kind(r) === f).length;
const rows = computed(() => state.rows.filter((r) => filter.value === 'all' || kind(r) === filter.value));
const pager = usePager(rows);
const LABEL: Record<F, string> = { all: 'All', active: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };
</script>

<template>
  <PageHeader title="Experiments" :caption="`${state.rows.length} total`"><RouterLink class="btn primary" to="/new">New experiment</RouterLink></PageHeader>
  <div class="page-content">
  <div v-if="state.error" class="alert err">Could not reach the API: {{ state.error }}</div>
  <div class="grid4" style="margin-bottom: 16px">
    <MetricCard label="All" :value="n('all')" icon="layers" tone="primary" :selected="filter === 'all'" @select="filter = 'all'" />
    <MetricCard label="In progress" :value="n('active')" icon="activity" tone="warning" :selected="filter === 'active'" @select="filter = 'active'" />
    <MetricCard label="Completed" :value="n('completed')" icon="check" tone="success" :selected="filter === 'completed'" @select="filter = 'completed'" />
    <MetricCard label="Cancelled" :value="n('cancelled')" icon="x" tone="neutral" :selected="filter === 'cancelled'" @select="filter = 'cancelled'" />
  </div>
  <div v-if="filter !== 'all'" class="row" style="margin-bottom: 16px"><span class="chip filter">Filtered: {{ LABEL[filter] }} ({{ rows.length }})<button aria-label="Clear filter" @click="filter = 'all'">×</button></span></div>
  <div class="card flush">
    <table>
      <thead><tr><th>ID</th><th>Title</th><th title="configs × tasks × trials per task per config">Design</th><th style="width: 190px">Progress</th><th>State</th><th class="num">Spend</th><th>Created</th></tr></thead>
      <tbody>
        <tr v-for="r in pager.slice.value" :key="r.id" class="click" @click="router.push(`/experiments/${r.id}`)">
          <td class="nowrap"><RouterLink :to="`/experiments/${r.id}`" @click.stop><b>{{ expCode(r.seq) }}</b></RouterLink></td>
          <td :title="r.hypothesis ?? ''">{{ r.name }}</td>
          <td class="nowrap">{{ r.n_configs }} × {{ r.n_tasks }} × {{ r.n_trials }}</td>
          <td><ProgressBar :done="r.finished - r.errors" :error="r.errors" :running="r.running" :total="r.trials" />
            <div v-if="expState(r).key !== 'completed' || r.errors" class="hint">{{ r.finished }} / {{ r.trials }}<span v-if="r.errors"> · {{ r.errors }} infra errors</span></div></td>
          <td><span class="badge" :class="expState(r).cls">{{ expState(r).label }}</span></td>
          <td class="num">{{ usd(r.cost_usd) }}</td>
          <td class="muted nowrap">{{ dt(r.created_at) }}</td>
        </tr>
        <tr v-if="state.loaded && !rows.length"><td colspan="7" class="muted" style="padding: 24px">{{ state.rows.length ? 'No experiments match this filter.' : 'No experiments yet.' }} <RouterLink v-if="!state.rows.length" to="/new">Create one</RouterLink>.</td></tr>
      </tbody>
    </table>
    <Pager v-model:page="pager.page.value" v-model:size="pager.size.value" :total="pager.total.value" />
  </div>
  </div>
</template>
