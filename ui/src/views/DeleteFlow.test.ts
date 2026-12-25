// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const task = (id: string, used_by: number) => ({ id, hash: id, category: 'demo', description: id, difficulty: null, tags: [], graders: ['exact_match'], n_phases: 0, created_at: '2026-12-25T10:00:00Z', n_tools: 0, tool_names: [], disable_builtin_tools: null, used_by });
const cfg = (name: string, version: number, used_by: number) => ({ hash: `${name}-${version}`, name, version, created_at: '2026-12-25T10:00:00Z', used_by, spec: { name, harness: 'hermes', model: 'anthropic/claude-haiku-5.5', settings: { memory: false, skills: false, temperature: 0 }, version } });
const api = vi.hoisted(() => ({
  tasks: vi.fn(), configs: vi.fn(), models: vi.fn(async () => ({ 'anthropic/claude-haiku-5.5': { provider: 'openrouter' } })), harnesses: vi.fn(async () => ['hermes']),
  deleteTasks: vi.fn(), deleteConfigs: vi.fn(), syncTasks: vi.fn(),
}));
vi.mock('../api', () => ({ api }));
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }), RouterLink: { props: ['to'], template: '<a><slot /></a>' } }));
import ConfigsView from './ConfigsView.vue';
import TasksView from './TasksView.vue';

const btn = (w: { findAll: (s: string) => any[] }, text: string) => w.findAll('button').find((b) => b.text() === text || b.text().startsWith(text));
beforeEach(() => { vi.clearAllMocks(); });

describe('Tasks: Delete -> select -> confirm', () => {
  it('only unused tasks can be picked, the dialog names them, and confirming deletes exactly those', async () => {
    api.tasks.mockResolvedValue([task('free-a', 0), task('free-b', 0), task('ran-before', 2)]);
    api.deleteTasks.mockResolvedValue({ deleted: ['free-a'], in_use: [], not_found: [] });
    const w = mount(TasksView, { attachTo: document.body });
    await flushPromises();
    expect(w.findAll('input[type=checkbox]')).toHaveLength(0);          // nothing selectable until Delete is clicked
    await btn(w, 'Delete')!.trigger('click');
    expect(w.text()).toContain('Select what to delete');
    const boxes = w.findAll('tbody input[type=checkbox]');
    expect(boxes).toHaveLength(2);                                       // the task an experiment ran has no checkbox
    expect(w.text()).toContain('in use');
    await boxes[0].setValue(true);
    expect(w.text()).toContain('1 selected');
    await btn(w, 'Delete 1')!.trigger('click');
    expect(document.body.querySelector('[role=dialog]')!.textContent).toContain('free-a');
    [...document.body.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Delete')!.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(api.deleteTasks).toHaveBeenCalledWith(['free-a']);
    expect(w.text()).toContain('Deleted 1 task.');
    expect(w.text()).not.toContain('Select what to delete');           // back to normal after deleting
    w.unmount();
  });
  it('the header checkbox ticks every deletable task on the page, and Cancel leaves nothing selected', async () => {
    api.tasks.mockResolvedValue([task('free-a', 0), task('free-b', 0), task('ran-before', 2)]);
    const w = mount(TasksView, { attachTo: document.body });
    await flushPromises();
    await btn(w, 'Delete')!.trigger('click');
    await w.find('thead input[type=checkbox]').setValue(true);
    expect(w.text()).toContain('2 selected');
    await btn(w, 'Cancel')!.trigger('click');
    expect(w.findAll('input[type=checkbox]')).toHaveLength(0);
    expect(api.deleteTasks).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('Configs: Delete -> select -> confirm', () => {
  it('lists versions by name, refuses used ones, and deletes the picked version', async () => {
    api.configs.mockResolvedValue([cfg('demo', 2, 0), cfg('demo', 1, 3)]);
    api.deleteConfigs.mockResolvedValue({ deleted: ['demo-2'], in_use: [], not_found: [] });
    const w = mount(ConfigsView, { attachTo: document.body });
    await flushPromises();
    await btn(w, 'Delete')!.trigger('click');
    const boxes = w.findAll('tbody input[type=checkbox]');
    expect(boxes).toHaveLength(1);                                       // v1 was used by experiments
    await boxes[0].setValue(true);
    await btn(w, 'Delete 1')!.trigger('click');
    expect(document.body.querySelector('[role=dialog]')!.textContent).toContain('demo v2');
    [...document.body.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Delete')!.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(api.deleteConfigs).toHaveBeenCalledWith(['demo-2']);
    expect(w.text()).toContain('Deleted 1 config version.');
    w.unmount();
  });
  it('a failed delete keeps the dialog open and shows why', async () => {
    api.configs.mockResolvedValue([cfg('demo', 1, 0)]);
    api.deleteConfigs.mockRejectedValue(new Error('just used by an experiment'));
    const w = mount(ConfigsView, { attachTo: document.body });
    await flushPromises();
    await btn(w, 'Delete')!.trigger('click');
    await w.find('tbody input[type=checkbox]').setValue(true);
    await btn(w, 'Delete 1')!.trigger('click');
    [...document.body.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Delete')!.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(document.body.querySelector('[role=alert]')!.textContent).toContain('just used by an experiment');
    w.unmount();
  });
});
