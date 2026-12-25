import type { Analysis, DeleteResult, Diagnosis, ConfigVersion, Estimate, ExperimentDetail, ExperimentRow, ModelEntry, TaskDetail, TaskRow, TaskYaml, TrialDetail, TrialRow } from './types';

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const BASE = '/api';

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(BASE + path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (!r.ok) {
    let msg = r.statusText;
    try { const b = await r.json(); msg = Array.isArray(b.message) ? b.message.join('; ') : (b.message ?? msg); } catch { /* not JSON */ }
    throw new ApiError(r.status, msg);
  }
  return r.json() as Promise<T>;
}
const post = <T>(path: string, body?: unknown) => req<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  experiments: () => req<ExperimentRow[]>('/experiments'),
  experiment: (id: string) => req<ExperimentDetail>(`/experiments/${id}`),
  analysis: (id: string, baseline?: string) => req<Analysis>(`/experiments/${id}/analysis${baseline ? `?baseline=${encodeURIComponent(baseline)}` : ''}`),
  trials: (id: string, q: { config?: string; task?: string; status?: string } = {}) => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
    return req<TrialRow[]>(`/experiments/${id}/trials${p ? `?${p}` : ''}`);
  },
  trial: (id: string) => req<TrialDetail>(`/trials/${id}`),
  cancel: (id: string) => post<{ cancelled_trials: number }>(`/experiments/${id}/cancel`),
  createExperiment: (b: unknown) => post<{ id: string; seq: number; trials: number; tasks: number; configs: number }>('/experiments', b),
  estimate: (b: unknown) => post<Estimate>('/experiments/estimate', b),
  configs: () => req<ConfigVersion[]>('/configs'),
  createConfig: (b: unknown) => post<{ hash: string; name: string; version: number; created: boolean }>('/configs', b),
  deleteConfigs: (hashes: string[]) => post<DeleteResult>('/configs/delete', { hashes }),
  deleteTasks: (ids: string[]) => post<DeleteResult>('/tasks/delete', { ids }),
  models: () => req<Record<string, ModelEntry>>('/models'),
  harnesses: () => req<string[]>('/harnesses'),
  tasks: () => req<TaskRow[]>('/tasks'),
  task: (id: string) => req<TaskDetail>(`/tasks/${id}`),
  addTask: (yaml: string, tools?: unknown[], disable_builtin_tools?: 'all' | string[] | null) => post<{ id: string; hash: string; new: boolean; reverted?: boolean }>('/tasks', { yaml, tools, disable_builtin_tools }),
  taskYaml: (id: string) => req<TaskYaml>(`/tasks/${id}/yaml`),
  diagnosis: (id: string) => req<Diagnosis>(`/experiments/${id}/diagnosis`),
  syncTasks: () => post<{ synced: { id: string; new: boolean }[]; errors: { file: string; error: string }[] }>('/tasks/sync'),
  exportUrl: (id: string, format: 'json' | 'csv') => `${BASE}/experiments/${id}/export?format=${format}`,
  analysisUrl: (id: string, baseline?: string) => `${BASE}/experiments/${id}/analysis${baseline ? `?baseline=${baseline}` : ''}`,
};
