import { describe, expect, it } from 'vitest';
import { NA, ratioText, rateText, TOOL_METRIC_INFO, TOOL_METRIC_KEYS } from './toolUse';

describe('tool metric formatting', () => {
  it('shows N/A for a metric that does not apply and for one with nothing to divide by', () => {
    expect(ratioText(null)).toBe(NA);
    expect(ratioText(undefined)).toBe(NA);
    expect(ratioText({ num: 0, den: 0 })).toBe(NA);
    expect(rateText(null)).toBe(NA);
  });
  it('shows a real zero as 0%, not N/A', () => {
    expect(ratioText({ num: 0, den: 3 })).toBe('0%');
    expect(rateText(0)).toBe('0%');
    expect(ratioText({ num: 2, den: 3 })).toBe('67%');
  });
  it('describes every metric with a denominator', () => {
    for (const k of TOOL_METRIC_KEYS) expect(TOOL_METRIC_INFO[k].denominator.length).toBeGreaterThan(3);
  });
});
