import { describe, expect, it } from 'vitest';
import { builtinFromSpec, builtinToSpec, emptyTool, toolsFromSpec, toolsToSpec } from './toolForm';

const spec = [{
  name: 'lookup_order', description: 'Look up an order.',
  parameters: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] },
  responses: [{ when: { order_id: 'A-100' }, returns: { status: 'delivered' } }, { error: 'order not found' }],
}];

describe('tool form', () => {
  it('round-trips a spec through the form without changing it', () => {
    const r = toolsToSpec(toolsFromSpec(spec));
    expect(r.errors).toEqual([]);
    expect(r.tools).toEqual(spec);
  });
  it('treats empty parameters as "no arguments" and an empty when as the fallback', () => {
    const r = toolsToSpec([{ name: 'ping', description: 'Ping.', parameters: '', responses: [{ when: '', kind: 'returns', value: '"pong"' }] }]);
    expect(r.errors).toEqual([]);
    expect(r.tools[0]).toEqual({ name: 'ping', description: 'Ping.', responses: [{ returns: 'pong' }] });
  });
  it('reports readable problems', () => {
    const f = (o: object) => toolsToSpec([{ ...emptyTool(), name: 'a_tool', description: 'd', ...o }]).errors.join(' | ');
    expect(f({ name: '' })).toMatch(/name must start with a letter/);
    expect(f({ name: 'terminal' })).toMatch(/built-in/);
    expect(f({ description: ' ' })).toMatch(/description/);
    expect(f({ parameters: '{oops' })).toMatch(/parameters is not valid JSON/);
    expect(f({ responses: [] })).toMatch(/at least one response/);
    expect(f({ responses: [{ when: '[1]', kind: 'returns', value: '1' }] })).toMatch(/"when" must be a JSON object/);
    expect(f({ responses: [{ when: '', kind: 'returns', value: 'not json' }] })).toMatch(/return value is not valid JSON/);
    expect(f({ responses: [{ when: '', kind: 'error', value: '' }] })).toMatch(/error message/);
  });
  it('catches duplicate names across tools', () => {
    const t = { ...emptyTool(), name: 'x', description: 'd' };
    expect(toolsToSpec([t, t]).errors.join()).toMatch(/used twice/);
  });
  it('a new tool from the starter is valid once named and described', () => {
    expect(toolsToSpec([{ ...emptyTool(), name: 'search_docs', description: 'Search the docs.' }]).errors).toEqual([]);
  });
  it('maps built-in tool choices both ways', () => {
    expect(builtinToSpec(builtinFromSpec('all'))).toBe('all');
    expect(builtinToSpec(builtinFromSpec(['terminal']))).toEqual(['terminal']);
    expect(builtinToSpec(builtinFromSpec(undefined))).toBeNull();
    expect(builtinToSpec({ mode: 'some', some: [] })).toBeNull();
  });
});
