import { describe, expect, it } from 'vitest';
import { ciText, etaMinutes, expCode, expState, hypothesisParts, modelParts, parseToolResult, pct, pp, secs, settingChips, truncate, usd } from './format';

describe('format', () => {
  it('formats proportions and signed differences', () => {
    expect(pct(0.724)).toBe('72.4%');
    expect(pct(null)).toBe('–');
    expect(pp(0.241)).toBe('+24.1 pp');
    expect(pp(-0.0379)).toBe('−3.8 pp');
    expect(pp(0)).toBe('+0.0 pp');
  });
  it('formats money so tiny per-trial costs stay readable', () => {
    expect(usd(0.0013)).toBe('$0.0013');
    expect(usd(0.5)).toBe('$0.500');
    expect(usd(12.345)).toBe('$12.35');
    expect(usd(0)).toBe('$0');
  });
  it('formats durations', () => {
    expect(secs(4.26)).toBe('4.3s');
    expect(secs(41.2)).toBe('41s');
    expect(secs(150)).toBe('2.5m');
  });
  it('renders an interval', () => {
    expect(ciText({ est: 0.5, lo: 0.25, hi: 0.75 })).toBe('50.0%  [25.0%, 75.0%]');
  });
  it('extracts readable output from tool-result JSON, with and without exit codes', () => {
    expect(parseToolResult('{"output":"hi\\n","exit_code":0}')).toEqual({ text: 'hi\n', exitCode: 0, error: null });
    expect(parseToolResult('{"output":"boom","exit_code":2}').exitCode).toBe(2);
    expect(parseToolResult('{"error":"no such file"}').error).toBe('no such file');
    expect(parseToolResult('plain text')).toEqual({ text: 'plain text', exitCode: null, error: null });
    expect(parseToolResult('{"success":true,"x":1}').text).toContain('"success": true');
  });
  it('truncates and reports how much was cut', () => {
    expect(truncate('abcdef', 4)).toEqual({ text: 'abcd', cut: 2 });
    expect(truncate('abc', 4)).toEqual({ text: 'abc', cut: 0 });
  });
});

describe('naming and structure', () => {
  it('numbers experiments with a zero-padded serial', () => {
    expect(expCode(4)).toBe('EXP-004');
    expect(expCode(120)).toBe('EXP-120');
    expect(expCode(null)).toBe('');
  });
  it('splits a model id into provider and name', () => {
    expect(modelParts('anthropic/claude-haiku-5.5')).toEqual({ provider: 'anthropic', name: 'claude-haiku-5.5' });
    expect(modelParts('local-model')).toEqual({ provider: '', name: 'local-model' });
  });
  it('always shows memory and skills as On/Off, and lists the rest', () => {
    const c = settingChips({ memory: true, skills: ['a', 'b'], temperature: 0, max_steps: 30 });
    expect(c.memory.text).toBe('On'); expect(c.skills.text).toBe('On (2)'); expect(c.temperature).toBe('0');
    expect(c.other.map((o) => o.text)).toEqual(['max_steps=30']);
    const off = settingChips({});
    expect(off.memory.tone).toBe('off'); expect(off.skills.text).toBe('Off'); expect(off.temperature).toBe('–');
  });
  it('splits a stored hypothesis into labelled parts without altering the text', () => {
    const p = hypothesisParts('Context here. H1 (primary): memory helps. H2 (secondary): Hermes equals minimal.');
    expect(p.context).toBe('Context here.');
    expect(p.items.map((i) => [i.tag, i.kind])).toEqual([['H1', 'primary'], ['H2', 'secondary']]);
    expect(p.items[0].text).toBe('memory helps.');
    expect(hypothesisParts('just a sentence')).toEqual({ context: 'just a sentence', items: [] });
    expect(hypothesisParts(null).items).toEqual([]);
  });
});

describe('experiment state', () => {
  const base = { cancelled: false, trials: 100, finished: 0, running: 0 };
  it('distinguishes queued, running, completed and cancelled', () => {
    expect(expState({ ...base }).key).toBe('queued');
    expect(expState({ ...base, running: 2, finished: 10 }).key).toBe('running');
    expect(expState({ ...base, finished: 100 }).key).toBe('completed');
    expect(expState({ ...base, cancelled: true, finished: 40 }).key).toBe('cancelled');
  });
  it('only estimates time left once there is enough data', () => {
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    expect(etaMinutes({ created_at: '2026-01-01T00:00:00Z', trials: 100, finished: 3 }, t0 + 60000)).toBeNull();
    expect(etaMinutes({ created_at: '2026-01-01T00:00:00Z', trials: 100, finished: 50 }, t0 + 10 * 60000)).toBeCloseTo(10, 5);
    expect(etaMinutes({ created_at: '2026-01-01T00:00:00Z', trials: 100, finished: 100 }, t0)).toBeNull();
  });
});

import { graderCounts } from './format';
describe('graderCounts', () => {
  it('keeps repeated graders visible instead of collapsing them into one', () => {
    expect(graderCounts(['json_equals', 'json_equals', 'file_exists'])).toEqual([['json_equals', 2], ['file_exists', 1]]);
    expect(graderCounts([])).toEqual([]);
  });
});
