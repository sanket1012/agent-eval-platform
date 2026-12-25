// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }), RouterLink: { template: '<a><slot /></a>' } }));
vi.mock('../api', () => ({ api: { addTask: vi.fn(), task: vi.fn() } }));
import TaskEditorView from './TaskEditorView.vue';

const YAML = `id: from-yaml
category: demo
prompt: |
  Say hi.
graders:
  - type: exact_match
    expected: hi
`;

describe('task editor: form and YAML stay in step', () => {
  it('typing valid YAML fills the form; editing the form rewrites the YAML; bad YAML keeps the form', async () => {
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.findAll('.seg button').find((b) => b.text() === 'Edit YAML')!.trigger('click');
    const area = w.find('textarea.yaml-edit');
    await area.setValue(YAML);
    await nextTick();
    expect((w.find('input[placeholder="fix-off-by-one"]').element as HTMLInputElement).value).toBe('from-yaml');
    expect((area.element as HTMLTextAreaElement).value).toBe(YAML);             // not rewritten while typing

    await area.setValue('id: [unclosed');
    expect(w.text()).toContain('Not valid YAML');
    expect((w.find('input[placeholder="fix-off-by-one"]').element as HTMLInputElement).value).toBe('from-yaml');   // form keeps the last valid version
    expect(w.find('button.primary').attributes('disabled')).toBeDefined();

    await area.setValue(YAML);
    expect(w.text()).not.toContain('Not valid YAML');
    expect(w.find('button.primary').attributes('disabled')).toBeUndefined();

    await w.find('input[placeholder="fix-off-by-one"]').setValue('renamed');
    expect((area.element as HTMLTextAreaElement).value).toContain('id: renamed');
  });

  it('sections fold away, keep a summary in the header, and keep their content', async () => {
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.find('input[placeholder="fix-off-by-one"]').setValue('folded');
    const head = w.findAll('.cc-head')[0];
    const body = w.findAll('.cc-body')[0];
    expect(body.attributes('style') ?? '').not.toContain('display: none');
    await head.trigger('click');
    expect(body.attributes('style')).toContain('display: none');
    expect(head.text()).toContain('folded');                         // summary stays visible
    await w.findAll('button').find((b) => b.text() === 'Collapse all')!.trigger('click');
    expect(w.findAll('.cc-body').every((b) => (b.attributes('style') ?? '').includes('display: none'))).toBe(true);
    await w.findAll('button').find((b) => b.text() === 'Expand all')!.trigger('click');
    expect((w.find('input[placeholder="fix-off-by-one"]').element as HTMLInputElement).value).toBe('folded');
  });

  it('pasting several graders (including a YAML alias) keeps every one, in the form and in the YAML', async () => {
    const MULTI = `id: multi-g
prompt: Write result.json.
graders:
- type: json_equals
  path: result.json
  expected:
    lines: &id001
    - material: PET
- type: json_equals
  path: result.json
  subset: true
  expected:
    lines: *id001
- type: file_exists
  path: result.json
`;
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.findAll('.seg button').find((b) => b.text() === 'Edit YAML')!.trigger('click');
    await w.find('textarea.yaml-edit').setValue(MULTI);
    await nextTick();
    expect(w.text()).toContain('Grader 3');                                          // one editor card per grader, none merged or dropped
    expect(w.text()).not.toContain('Grader 4');
    await w.find('input[placeholder="fix-off-by-one"]').setValue('multi-g2');       // a form edit rewrites the YAML from the form
    expect(((w.find('textarea.yaml-edit').element as HTMLTextAreaElement).value.match(/- type:/g) ?? []).length).toBe(3);
  });

  it('pasting a whole task over the starting template replaces it (no duplicate keys, every grader kept); a fragment is inserted as usual', async () => {
    const FULL = `id: pasted-task
category: demo
prompt: |-
  Write result.json.
graders:
- type: json_equals
  path: result.json
  expected:
    lines: &a
    - x: 1
- type: json_equals
  path: result.json
  subset: true
  expected:
    lines: *a
- type: file_exists
  path: result.json
`;
    const paste = (el: Element, text: string) => { const ev = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } }); el.dispatchEvent(ev); return ev; };
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.findAll('.seg button').find((b) => b.text() === 'Edit YAML')!.trigger('click');
    const area = w.find('textarea.yaml-edit');
    const ev = paste(area.element, FULL);
    await nextTick(); await nextTick();
    expect(ev.defaultPrevented).toBe(true);
    expect((area.element as HTMLTextAreaElement).value).toBe(FULL);
    expect(w.text()).not.toContain('Not valid YAML');
    expect(w.text()).toContain('Grader 3');
    expect((w.find('input[placeholder="fix-off-by-one"]').element as HTMLInputElement).value).toBe('pasted-task');
    // plain words are left to the browser
    expect(paste(area.element, 'just some words').defaultPrevented).toBe(false);
  });
  it('a duplicate-key error says what happened and what to do', async () => {
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.findAll('.seg button').find((b) => b.text() === 'Edit YAML')!.trigger('click');
    await w.find('textarea.yaml-edit').setValue('id: a\nid: b\n');
    expect(w.text()).toContain('select all');
  });

  const FOUR = `- type: json_equals
  path: result.json
  expected:
    lines: &id001
    - material: PET
      quantity_kg: 1250
    reported_subtotal: 63300
  required: true
- type: json_equals
  path: result.json
  expected:
    lines: *id001
  required: false
  subset: true
- type: json_equals
  path: result.json
  expected:
    discount: 500
    tax: 11304
  required: false
  subset: true
- type: json_equals
  path: result.json
  expected:
    total: 74104
  required: false
  subset: true
`;
  const pasteInto = (el: Element, text: string) => { const ev = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } }); el.dispatchEvent(ev); return ev; };

  it('Add a grader, then paste a list of four graders into its box: all four are added, nothing is left blank, required/subset are kept', async () => {
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.find('input[placeholder="fix-off-by-one"]').setValue('four');
    await w.find('textarea[placeholder^="Write a file"]').setValue('Do it.');
    await w.findAll('button').find((b) => b.text() === 'Add a grader')!.trigger('click');
    expect(w.findAll('.grader-box')).toHaveLength(2);                          // the starting card and the one just added
    const ev = pasteInto(w.findAll('.grader-box')[1].find('input[type=text]').element, FOUR);
    await nextTick(); await nextTick();
    expect(ev.defaultPrevented).toBe(true);
    expect(w.findAll('.grader-box')).toHaveLength(4);                          // both empty cards were replaced, not kept
    expect(w.text()).toContain('Added 4 graders');
    await w.findAll('.seg button').find((b) => b.text() === 'Edit YAML')!.trigger('click');
    const yaml = (w.find('textarea.yaml-edit').element as HTMLTextAreaElement).value;
    expect((yaml.match(/- type: json_equals/g) ?? []).length).toBe(4);
    expect((yaml.match(/required: false/g) ?? []).length).toBe(3);
    expect((yaml.match(/subset: true/g) ?? []).length).toBe(3);
    expect(w.text()).not.toContain('Not valid YAML');
  });
  it('a list of graders pasted into the YAML box adds every grader to the form (blank cards are replaced)', async () => {
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    await w.findAll('button').find((b) => b.text() === 'Add a grader')!.trigger('click');
    await w.findAll('.seg button').find((b) => b.text() === 'Edit YAML')!.trigger('click');
    const area = w.find('textarea.yaml-edit');
    const ev = pasteInto(area.element, FOUR);
    await nextTick(); await nextTick();
    expect(ev.defaultPrevented).toBe(true);
    expect(w.findAll('.grader-box')).toHaveLength(4);
    expect(((area.element as HTMLTextAreaElement).value.match(/- type: json_equals/g) ?? []).length).toBe(4);
    expect(w.text()).not.toContain('Not valid YAML');
  });
  it('a card the user already filled in is kept; a pasted JSON value or plain text is not mistaken for graders', async () => {
    const w = mount(TaskEditorView, { global: { stubs: { MockToolsEditor: true } } });
    const box = () => w.findAll('.grader-box')[0].find('input[type=text]');
    await box().setValue('mine');                                               // touch the first card
    expect(pasteInto(box().element, '{"type": "x", "n": 1}').defaultPrevented).toBe(false);
    expect(pasteInto(box().element, 'just text').defaultPrevented).toBe(false);
    pasteInto(box().element, FOUR);
    await nextTick(); await nextTick();
    expect(w.findAll('.grader-box')).toHaveLength(5);                          // 1 edited + 4 pasted
  });
});
