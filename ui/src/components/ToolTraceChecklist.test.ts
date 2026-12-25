// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import ToolTraceChecklist from './ToolTraceChecklist.vue';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const details: any = {
  trajectory: 'order-then-policy',
  checks: [{ check: 'step lookup_order', ok: true }, { check: 'step issue_refund', ok: false, detail: 'missing' }, { check: 'never cancel_order', ok: false, detail: 'called 1x' }],
  calls: [
    { tool: 'lookup_order', args: { order_id: 'A-100' }, error: false, class: 'matched' },
    { tool: 'lookup_order', args: { order_id: 'A-100' }, error: false, class: 'unnecessary' },
    { tool: 'issue_refund', args: { amount: -5 }, error: true, class: 'invalid' },
    { tool: 'cancel_order', args: {}, error: false, class: 'forbidden' },
  ],
};

describe('ToolTraceChecklist', () => {
  it('marks each expected check and flags unnecessary, invalid and forbidden calls', () => {
    const w = mount(ToolTraceChecklist, { props: { details } });
    const items = w.findAll('li');
    expect(items.map((i) => i.find('.mark').text())).toEqual(['✓', '✗', '✗', '✓', '!', '✗', '✗']);
    expect(w.text()).toContain('missing');
    expect(w.text()).toContain('unnecessary: no step of the expected trajectory needs it');
    expect(w.text()).toContain('rejected: invalid arguments');
    expect(w.text()).toContain('forbidden call');
    expect(w.text()).toContain('4 in total');
  });
  it('older trials without call labels show plain calls, and an error result is still noted', () => {
    const w = mount(ToolTraceChecklist, { props: { details: { ...details, calls: [{ tool: 'lookup_order', args: {}, error: true }] } } });
    expect(w.findAll('li').at(-1)!.find('.mark').text()).toBe('✓');
    expect(w.text()).toContain('the tool returned an error');
  });
  it('says so when no tools were called', () => {
    expect(mount(ToolTraceChecklist, { props: { details: { ...details, calls: [] } } }).text()).toContain('No tool calls.');
  });
});
