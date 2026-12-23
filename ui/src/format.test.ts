import { describe, expect, it } from 'vitest';
import { ciText, parseToolResult, pct, pp, secs, truncate, usd } from './format';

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
