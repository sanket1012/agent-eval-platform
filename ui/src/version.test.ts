import { describe, expect, it } from 'vitest';
import { entryOf } from './version';

describe('entryOf', () => {
  it('finds the hashed entry script of a built page, and nothing in a dev page', () => {
    expect(entryOf('<script type="module" crossorigin src="/assets/index-DaZ5q-9x.js"></script>')).toBe('/assets/index-DaZ5q-9x.js');
    expect(entryOf('<script type="module" src="/src/main.ts"></script>')).toBeNull();
  });
  it('differs between two builds, which is how a stale tab is noticed', () => {
    expect(entryOf('src="/assets/index-AAAA.js"')).not.toBe(entryOf('src="/assets/index-BBBB.js"'));
  });
});
