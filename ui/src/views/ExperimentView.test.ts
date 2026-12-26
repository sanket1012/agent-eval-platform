// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

const api = vi.hoisted(() => ({
  experiment: vi.fn(), analysis: vi.fn(), trials: vi.fn(), diagnosis: vi.fn(), tasks: vi.fn(),
  analysisUrl: vi.fn(() => '#'), exportUrl: vi.fn(() => '#'), cancel: vi.fn(),
}));
vi.mock('../api', () => ({ api }));
import ExperimentView from './ExperimentView.vue';

const exp = { id: 'e1', seq: 15, name: 'X', created_at: '2026-12-25T10:00:00Z', cancelled: false, n_trials: 1, progress: [{ status: 'done', n: 2 }], configs: [], tasks: [] };
beforeEach(() => {
  vi.clearAllMocks();
  api.experiment.mockResolvedValue(exp); api.trials.mockResolvedValue([]); api.tasks.mockResolvedValue([]);
  api.analysis.mockResolvedValue({ leaderboard: [], comparisons: [], baseline: null });
  api.diagnosis.mockResolvedValue({ rows: [], summary: [] });
});

describe('Experiment page: links that point at the same page', () => {
  it('a link to ?tab=trials&task=X switches the tab and filters the trials, without a reload', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/experiments/:id', name: 'experiment', component: ExperimentView, props: true }, { path: '/:p(.*)', component: { template: '<i/>' } }] });
    await router.push('/experiments/e1?tab=compare');
    await router.isReady();
    const w = mount(ExperimentView, { props: { id: 'e1' }, global: { plugins: [router] } });
    await flushPromises();
    // what the Per-Task Results link does: same route, new query
    await router.push({ name: 'experiment', params: { id: 'e1' }, query: { tab: 'trials', task: 'customer-preference-recall' } });
    await flushPromises();
    expect(api.trials).toHaveBeenCalledWith('e1', expect.objectContaining({ task: 'customer-preference-recall' }));
    expect(router.currentRoute.value.query.tab).toBe('trials');
    w.unmount();
  });
});
