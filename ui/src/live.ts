import { computed, onBeforeUnmount, onMounted, reactive } from 'vue';
import { api } from './api';
import { expState } from './format';
import type { ExperimentRow } from './types';

/**
 * One shared poll of the experiment list. The nav dot, home page, dashboard and experiment list all read from it, so the
 * UI makes one request every 4 s however many of them are on screen (the page is polled, not pushed: simplest thing that works).
 */
const state = reactive({ rows: [] as ExperimentRow[], loaded: false, error: '', updated: null as Date | null });
let timer: ReturnType<typeof setInterval> | undefined;
let users = 0;

async function load() {
  try { state.rows = await api.experiments(); state.error = ''; state.updated = new Date(); }
  catch (e) { state.error = (e as Error).message; }
  finally { state.loaded = true; }
}

export function useExperiments() {
  onMounted(() => { if (users++ === 0) { load(); timer = setInterval(load, 4000); } });
  onBeforeUnmount(() => { if (--users === 0 && timer) { clearInterval(timer); timer = undefined; } });
  const by = (k: string) => computed(() => state.rows.filter((r) => expState(r).key === k));
  return {
    state, reload: load,
    inProgress: computed(() => state.rows.filter((r) => ['running', 'queued'].includes(expState(r).key))),
    completed: by('completed'), cancelled: by('cancelled'),
    totals: computed(() => state.rows.reduce((a, r) => ({
      trials: a.trials + r.trials, finished: a.finished + r.finished, errors: a.errors + r.errors, running: a.running + r.running,
      pending: a.pending + r.pending, cost: a.cost + (r.cost_usd ?? 0),
    }), { trials: 0, finished: 0, errors: 0, running: 0, pending: 0, cost: 0 })),
  };
}
