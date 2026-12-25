// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const row = (seq: number, has_tools: boolean) => ({ id: `id-${seq}`, seq, name: 'e', hypothesis: null, n_trials: 3, cancelled: false, created_at: '2026-12-24T10:00:00Z',
  trials: 6, finished: 6, errors: 0, running: 0, pending: 0, n_tasks: 2, n_configs: 2, cost_usd: 0, has_tools });
const state = reactive({ rows: [row(8, false), row(7, true), row(6, true)], loaded: true, error: '', updated: null });
vi.mock('../live', () => ({ useExperiments: () => ({ state }) }));
vi.mock('../api', () => ({ api: { tasks: async () => [], configs: async () => [] } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }), RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' } }));
import HomeView from './HomeView.vue';

describe('Home: evaluation levels', () => {
  it('links each level to the matching tab of the newest finished experiment; tool use goes to the newest one with mock tools', async () => {
    const w = mount(HomeView);
    await flushPromises();
    const targets = w.findAll('a[data-to]').map((a) => JSON.parse(a.attributes('data-to')!));
    const has = (path: string, tab: string) => targets.some((t) => t.path === path && t.query?.tab === tab);
    expect(has('/experiments/id-8', 'compare')).toBe(true);
    expect(has('/experiments/id-8', 'diagnosis')).toBe(true);
    expect(has('/experiments/id-8', 'cost')).toBe(true);
    expect(has('/experiments/id-8', 'results')).toBe(true);
    expect(has('/experiments/id-7', 'tools')).toBe(true);          // EXP-007 is the newest with mock tools
    expect(has('/experiments/id-8', 'tools')).toBe(false);
    for (const level of ['Task outcome', 'Trajectory', 'Component', 'Efficiency', 'Reliability', 'The evaluator']) expect(w.text()).toContain(level);
  });
  it('falls back to the experiments list when nothing has finished', async () => {
    state.rows = [];
    const w = mount(HomeView);
    await flushPromises();
    expect(w.findAll('a[data-to]').some((a) => JSON.parse(a.attributes('data-to')!).path === '/experiments/id-8')).toBe(false);
  });
});
