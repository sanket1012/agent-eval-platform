import type { CI, ExperimentRow, Verdict } from './types';

export const pct = (x: number | null | undefined, d = 1): string => (x == null || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);
/** A proportion as a bare number (the unit goes in the column header), and a signed difference in points without the unit. */
export const pctv = (x: number | null | undefined, d = 1): string => (x == null || !Number.isFinite(x) ? '–' : (x * 100).toFixed(d));
export const ppv = (x: number | null | undefined, d = 1): string => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}`);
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

// ---- naming and structure -------------------------------------------------------------------------------------------
/** Experiments are referred to by a serial number: EXP-004. The UUID stays the real key. */
export const expCode = (seq: number | null | undefined): string => (seq == null ? '' : `EXP-${String(seq).padStart(3, '0')}`);

const HARNESS_NAMES: Record<string, string> = { minimal: 'Minimal loop', 'openai-agents': 'OpenAI Agents SDK' };
export const harnessName = (h: string): string => HARNESS_NAMES[h] ?? h.charAt(0).toUpperCase() + h.slice(1);
/** "anthropic/claude-haiku-5.5" -> { provider: "anthropic", name: "claude-haiku-5.5" } */
export function modelParts(id: string): { provider: string; name: string } {
  const i = id.indexOf('/');
  return i < 0 ? { provider: '', name: id } : { provider: id.slice(0, i), name: id.slice(i + 1) };
}

export interface SettingChip { key: string; text: string; tone: 'on' | 'off' | 'plain' }
/** Memory and skills are the settings people care about, so they always show, as On/Off. Everything else is listed as key=value. */
export function settingChips(settings: Record<string, unknown> | undefined): { memory: SettingChip; skills: SettingChip; temperature: string; other: SettingChip[] } {
  const s = settings ?? {};
  const flag = (key: string): SettingChip => {
    const v = s[key];
    const on = Array.isArray(v) ? v.length > 0 : !!v;
    return { key, text: on ? (Array.isArray(v) ? `On (${v.length})` : 'On') : 'Off', tone: on ? 'on' : 'off' };
  };
  const rest = Object.entries(s).filter(([k]) => !['memory', 'skills', 'temperature'].includes(k));
  return {
    memory: flag('memory'), skills: flag('skills'),
    temperature: s.temperature == null ? '–' : String(s.temperature),
    other: rest.map(([k, v]) => ({ key: k, text: `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`, tone: 'plain' as const })),
  };
}

/** Pre-registered hypotheses are stored as one text block ("H1 (primary): ... H2 (secondary): ..."). Split it for display; never edit it. */
export function hypothesisParts(text: string | null | undefined): { context: string; items: { tag: string; kind: string; text: string }[] } {
  const t = (text ?? '').trim();
  if (!t) return { context: '', items: [] };
  const chunks = t.split(/(?=\bH\d\s*\()/);
  const items: { tag: string; kind: string; text: string }[] = [];
  let context = '';
  for (const c of chunks) {
    const m = c.match(/^(H\d)\s*\(([^)]*)\)\s*:?\s*([\s\S]*)$/);
    if (m) items.push({ tag: m[1], kind: m[2], text: m[3].trim() });
    else context += (context ? ' ' : '') + c.trim();
  }
  return items.length ? { context, items } : { context: t, items: [] };
}

export type ExpStateKey = 'running' | 'queued' | 'completed' | 'cancelled';
/** One definition of "what state is this experiment in" shared by the list, home and dashboard. */
export function expState(r: Pick<ExperimentRow, 'cancelled' | 'trials' | 'finished' | 'running'>): { key: ExpStateKey; label: string; cls: string } {
  if (r.cancelled) return { key: 'cancelled', label: 'Cancelled', cls: 'b-neutral' };
  if (r.finished >= r.trials) return { key: 'completed', label: 'Completed', cls: 'b-good' };
  if (r.running > 0) return { key: 'running', label: 'Running', cls: 'b-warn' };
  return { key: 'queued', label: 'Queued', cls: 'b-info' };
}
/** Rough time left, from how fast this experiment has been finishing trials. Null until there is enough data to say. */
export function etaMinutes(r: Pick<ExperimentRow, 'created_at' | 'trials' | 'finished'>, now = Date.now()): number | null {
  if (r.finished < 8 || r.finished >= r.trials) return null;
  const elapsedMin = (now - new Date(r.created_at).getTime()) / 60000;
  return (elapsedMin / r.finished) * (r.trials - r.finished);
}

/** Grader types with how many of each a task has, in first-seen order: two json_equals graders show as "json_equals × 2", not as one. */
export function graderCounts(types: string[]): [string, number][] {
  const m = new Map<string, number>();
  for (const t of types) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m];
}
