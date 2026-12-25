// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const state = reactive({ rows: [] as unknown[], loaded: true, error: '', updated: null });
vi.mock('../live', () => ({ useExperiments: () => ({ state }) }));
vi.mock('../api', () => ({ api: { tasks: async () => [], configs: async () => [] } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }), RouterLink: { props: ['to'], template: '<a><slot /></a>' } }));
import HomeView from './HomeView.vue';

const open = (w: ReturnType<typeof mount>) => w.findAll('.levels .linkbtn');

describe('Home: evaluation levels open fixed samples, not experiments', () => {
  it('every level has an Example button that opens a popup with its sample, and Esc / × / backdrop close it', async () => {
    const w = mount(HomeView, { attachTo: document.body });
    await flushPromises();
    expect(open(w)).toHaveLength(6);
    const expected: [string, string][] = [['Task outcome', 'Per task'], ['Trajectory', 'step by step'], ['Component', 'Why the failures happened'],
      ['Efficiency', 'Cost per trial'], ['Reliability', 'always passes'], ['The evaluator', 'Cohen']];
    for (const [i, [title, text]] of expected.entries()) {
      expect(w.find('[role=dialog]').exists()).toBe(false);
      await open(w)[i].trigger('click');
      const d = w.find('[role=dialog]');
      expect(d.text()).toContain(title);
      expect(d.text()).toContain(text);
      await w.find('.x').trigger('click');
    }
    await open(w)[0].trigger('click');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(w.find('[role=dialog]').exists()).toBe(false);
    await open(w)[0].trigger('click');
    await w.find('.backdrop').trigger('mousedown');
    expect(w.find('[role=dialog]').exists()).toBe(false);
    w.unmount();
  });
  it('samples say they are examples; the judge popup says it is a real result with the frozen numbers', async () => {
    const w = mount(HomeView, { attachTo: document.body });
    await flushPromises();
    await open(w)[0].trigger('click');
    expect(w.find('[role=dialog]').text()).toContain('Example numbers, not from a real experiment');
    await w.find('.x').trigger('click');
    await open(w)[5].trigger('click');
    const t = w.find('[role=dialog]').text();
    expect(t).toContain('real result');
    expect(t).toContain('94%');          // 44 of 47 cases agree
    expect(t).toContain('0.87');
    expect(t).toContain('92% / 96%');    // pass class precision 23/25, recall 23/24
    w.unmount();
  });
  it('does not link to any experiment', async () => {
    const w = mount(HomeView);
    await flushPromises();
    expect(w.html()).not.toContain('/experiments/');
  });
});
