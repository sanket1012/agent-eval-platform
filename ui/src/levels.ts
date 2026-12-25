/** The evaluation levels shown on Home, and where each one lives in an experiment. */
export type LevelKey = 'outcome' | 'trajectory' | 'component' | 'efficiency' | 'reliability' | 'evaluator';

export interface LevelInfo { title: string; question: string; how: string; where: string; tone: '' | 'out' | 'traj' | 'comp'; measured?: boolean }

export const LEVELS: Record<LevelKey, LevelInfo> = {
  outcome: { title: 'Task outcome', question: 'Did it solve the task?', how: 'Checks and a judge grade each trial. Pass rate, paired change, interval, verdict.', where: 'Compare tab', tone: 'out' },
  trajectory: { title: 'Trajectory', question: 'Did it use its tools the right way?', how: 'Mock tools: right tool, right arguments, right order, no extra calls. Descriptive, no verdict.', where: 'Tool use tab', tone: 'traj' },
  component: { title: 'Component', question: 'Which part of the agent matters?', how: 'Switch one part (memory, skills, harness, model), keep the rest. Failure cause per task.', where: 'Compare and Diagnosis tabs', tone: 'comp' },
  efficiency: { title: 'Efficiency', question: 'At what cost?', how: 'Tokens, cost, time, steps. Never merged into the quality score.', where: 'Cost & speed tab', tone: '' },
  reliability: { title: 'Reliability', question: 'Is it stable?', how: 'N trials of every task. Noise, and tasks that always, sometimes or never pass.', where: 'Results tab', tone: '' },
  evaluator: { title: 'The evaluator', question: 'Can the grader be trusted?', how: 'Judge against labelled cases: agreement, κ, precision, recall.', where: 'README and judge_validation/', tone: '', measured: true },
};
export const LEVEL_ORDER: LevelKey[] = ['outcome', 'trajectory', 'component', 'efficiency', 'reliability', 'evaluator'];
