// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { deleteSummary, useDeleteMode } from '../deleteMode';
import DeleteBar from './DeleteBar.vue';

describe('delete mode state', () => {
  it('starts off, picks and unpicks, ticks a whole page, and resets on stop', () => {
    const d = useDeleteMode();
    expect(d.selecting.value).toBe(false);
    d.start();
    d.toggle('a'); d.toggle('b'); d.toggle('a');
    expect(d.picked.value).toEqual(['b']);
    d.pickMany(['b', 'c', 'd'], true);
    expect(d.picked.value).toEqual(['b', 'c', 'd']);           // no duplicates
    d.pickMany(['c', 'd'], false);
    expect(d.picked.value).toEqual(['b']);
    d.stop();
    expect(d.selecting.value).toBe(false);
    expect(d.picked.value).toEqual([]);
  });
  it('starting again clears an old selection', () => {
    const d = useDeleteMode(); d.start(); d.toggle('x'); d.start();
    expect(d.picked.value).toEqual([]);
  });
  it('summarises what happened, including what was kept', () => {
    expect(deleteSummary('task', { deleted: ['a'], in_use: [], not_found: [] })).toBe('Deleted 1 task.');
    expect(deleteSummary('config', { deleted: ['a', 'b'], in_use: ['c'], not_found: ['d'] })).toBe('Deleted 2 configs, kept 1 that an experiment used, 1 no longer existed.');
  });
});

describe('DeleteBar', () => {
  const mk = (labels: string[], extra = {}) => mount(DeleteBar, { props: { noun: 'task', labels, ...extra }, attachTo: document.body });
  it('cannot delete until something is picked; the dialog lists exactly what is picked and confirm emits', async () => {
    const w = mk([]);
    const del = () => w.findAll('button').find((b) => b.text().startsWith('Delete'))!;
    expect(del().attributes('disabled')).toBeDefined();
    await w.setProps({ labels: ['alpha', 'beta'] });
    expect(w.text()).toContain('2 selected');
    await del().trigger('click');
    const d = document.body.querySelector('[role=dialog]')!;
    expect(d.textContent).toContain('Delete 2 tasks?');
    expect([...d.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['alpha', 'beta']);
    expect(d.textContent).toContain('cannot be undone');
    [...d.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.dispatchEvent(new Event('click'));
    expect(w.emitted('confirm')).toHaveLength(1);
    w.unmount();
  });
  it('Cancel leaves select mode; "Keep" closes the dialog without deleting; an error shows in the dialog', async () => {
    const w = mk(['one'], { error: 'boom' });
    await w.findAll('button').find((b) => b.text() === 'Cancel')!.trigger('click');
    expect(w.emitted('cancel')).toHaveLength(1);
    await w.findAll('button').find((b) => b.text().startsWith('Delete'))!.trigger('click');
    expect(document.body.querySelector('[role=alert]')!.textContent).toBe('boom');
    expect(document.body.textContent).toContain('Delete 1 task?');
    [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Keep')!.dispatchEvent(new Event('click'));
    await w.vm.$nextTick();
    expect(document.body.querySelector('[role=dialog]')).toBeNull();
    expect(w.emitted('confirm')).toBeUndefined();
    w.unmount();
  });
});
