// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import IntervalBar from './IntervalBar.vue';
import TrialDots from './TrialDots.vue';

describe('IntervalBar', () => {
  const style = (w: ReturnType<typeof mount>, sel: string) => (w.find(sel).element as HTMLElement).style;
  it('colours by what the interval does to 0, and places the dot on a symmetric scale', () => {
    expect(mount(IntervalBar, { props: { est: 0.27, lo: 0.1, hi: 0.44, domain: 0.5 } }).classes()).toContain('pos');
    expect(mount(IntervalBar, { props: { est: -0.3, lo: -0.4, hi: -0.1, domain: 0.5 } }).classes()).toContain('neg');
    expect(mount(IntervalBar, { props: { est: 0, lo: -0.1, hi: 0.1, domain: 0.5 } }).classes()).toContain('neu');
    expect(mount(IntervalBar, { props: { est: 0.27, lo: 0.1, hi: 0.44, domain: 0.5, neutral: true } }).classes()).toContain('neu');
    const w = mount(IntervalBar, { props: { est: 0, lo: -0.25, hi: 0.25, domain: 0.5 } });
    expect(style(w, '.est').left).toBe('50%');                       // zero sits in the middle
    expect(style(w, '.rng').left).toBe('25%');
  });
  it('clamps values beyond the scale to the edge', () => {
    const w = mount(IntervalBar, { props: { est: 2, lo: 1, hi: 3, domain: 0.5 } });
    expect(style(w, '.est').left).toBe('100%');
  });
});

describe('TrialDots', () => {
  it('draws one dot per trial, filled for passes', () => {
    const w = mount(TrialDots, { props: { passes: 3, n: 5 } });
    expect(w.findAll('i')).toHaveLength(5);
    expect(w.findAll('i.on')).toHaveLength(3);
    expect(w.attributes('aria-label')).toBe('3 of 5 trials passed');
  });
  it('draws nothing past the cap or for zero trials', () => {
    expect(mount(TrialDots, { props: { passes: 3, n: 20 } }).findAll('i')).toHaveLength(0);
    expect(mount(TrialDots, { props: { passes: 0, n: 0 } }).findAll('i')).toHaveLength(0);
  });
});
