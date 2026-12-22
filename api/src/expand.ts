export interface TrialRow {
  taskHash: string;
  taskId: string;
  configHash: string;
  trialIndex: number;
}

/**
 * The full design matrix: every task under every config, N repeated trials each.
 * Trial order is index-major so a partially finished experiment has balanced coverage across configs and tasks
 * (stopping early never leaves one config with all its trials and another with none).
 */
export function expandTrials(
  tasks: { hash: string; id: string }[],
  configHashes: string[],
  nTrials: number,
): TrialRow[] {
  if (nTrials < 1) throw new Error('nTrials must be >= 1');
  if (!tasks.length || !configHashes.length) throw new Error('need at least one task and one config');
  const rows: TrialRow[] = [];
  for (let i = 0; i < nTrials; i++)
    for (const t of tasks)
      for (const c of configHashes) rows.push({ taskHash: t.hash, taskId: t.id, configHash: c, trialIndex: i });
  return rows;
}
