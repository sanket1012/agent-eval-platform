import type { CI, Verdict } from './types';

export const pct = (x: number | null | undefined, d = 1): string => (x == null || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);
/** Difference of two proportions, in percentage points, always signed. */
export const pp = (x: number | null | undefined, d = 1): string => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)} pp`);
export const signed = (x: number | null | undefined, d = 2): string => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`);

export function usd(x: number | null | undefined): string {
  if (x == null || !Number.isFinite(x)) return '–';
  const a = Math.abs(x);
  if (a === 0 || a < 0.00005) return a === 0 ? '$0' : '$0.0000';
  if (a < 0.01) return `${x < 0 ? '−' : ''}$${a.toFixed(4)}`;
  return `${x < 0 ? '−' : ''}$${a.toFixed(a < 1 ? 3 : 2)}`;
}
export function secs(x: number | null | undefined): string {
  if (x == null || !Number.isFinite(x)) return '–';
  if (x < 90) return `${x.toFixed(x < 10 ? 1 : 0)}s`;
  return `${(x / 60).toFixed(1)}m`;
}
export function compact(x: number | null | undefined): string {
  if (x == null || !Number.isFinite(x)) return '–';
  const a = Math.abs(x);
  return a >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : x.toFixed(0);
}
export const ciText = (c: CI | null | undefined, f: (n: number) => string = pct): string => (c ? `${f(c.est)}  [${f(c.lo)}, ${f(c.hi)}]` : '–');
export const shortHash = (h: string): string => h.slice(0, 7);
export const dt = (s: string | null | undefined): string => (s ? new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–');

export const VERDICTS: Record<Verdict, { label: string; icon: string; cls: string; blurb: string }> = {
  better: { label: 'Better', icon: '▲', cls: 'v-better', blurb: 'The interval excludes 0 and the paired test rejects at 5%.' },
  worse: { label: 'Worse', icon: '▼', cls: 'v-worse', blurb: 'The interval excludes 0 and the paired test rejects at 5%.' },
  borderline: { label: 'Borderline', icon: '◐', cls: 'v-border', blurb: 'The interval and the paired test disagree. Treat as unproven.' },
  within_noise: { label: 'Within noise', icon: '≈', cls: 'v-noise', blurb: 'No difference we can distinguish from run-to-run and task-sampling noise.' },
};

/** Tool results arrive as JSON strings like {"output": "...", "exit_code": 0}. Pull out what a human wants to read. */
export function parseToolResult(raw: string | undefined): { text: string; exitCode: number | null; error: string | null } {
  if (raw == null) return { text: '', exitCode: null, error: null };
  try {
    const d = JSON.parse(raw);
    if (d && typeof d === 'object' && !Array.isArray(d)) {
      const exitCode = typeof d.exit_code === 'number' ? d.exit_code : null;
      const error = typeof d.error === 'string' ? d.error : null;
      if (typeof d.output === 'string') return { text: d.output, exitCode, error };
      if (typeof d.content === 'string') return { text: d.content, exitCode, error };
      return { text: JSON.stringify(d, null, 2), exitCode, error };
    }
  } catch { /* plain text */ }
  return { text: raw, exitCode: null, error: null };
}

export function truncate(s: string, n: number): { text: string; cut: number } {
  return s.length > n ? { text: s.slice(0, n), cut: s.length - n } : { text: s, cut: 0 };
}
