import { describe, expect, it } from 'vitest';
import { useSort } from './sort';

const rows = [{ n: 'b', v: 2 }, { n: 'a', v: 10 }, { n: 'c', v: null as number | null }, { n: 'd', v: 5 }];
const by = { n: (r: (typeof rows)[number]) => r.n, v: (r: (typeof rows)[number]) => r.v };
const names = (s: ReturnType<typeof useSort<(typeof rows)[number]>>) => s.sorted.value.map((r) => r.n).join('');

describe('useSort', () => {
  it('keeps the natural order until a header is clicked', () => {
    expect(names(useSort(() => rows, by))).toBe('bacd');
  });
  it('sorts text A-Z first, then reverses, then resets', () => {
    const s = useSort(() => rows, by);
    s.state.toggle('n'); expect(names(s)).toBe('abcd');
    s.state.toggle('n'); expect(names(s)).toBe('dcba');
    s.state.toggle('n'); expect(names(s)).toBe('bacd');
  });
  it('sorts numbers high to low first and always puts empty values last', () => {
    const s = useSort(() => rows, by);
    s.state.toggle('v'); expect(names(s)).toBe('adbc');
    s.state.toggle('v'); expect(names(s)).toBe('bdac');
  });
  it('supports columns generated from data', () => {
    const s = useSort(() => rows, (k) => (k === 'x' ? (r) => -r.n.charCodeAt(0) : undefined));
    s.state.toggle('x'); expect(names(s)).toBe('abcd');
  });
});
