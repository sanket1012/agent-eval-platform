import { z } from 'zod';

export const GraderSchema = z.object({ type: z.string() }).passthrough();

export const TaskSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i),
  category: z.string().default('general'),
  description: z.string().default(''),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  prompt: z.string().optional(),
  phases: z.array(z.string()).optional(),
  files: z.record(z.string()).default({}),
  graders: z.array(GraderSchema).min(1),
  limits: z.object({ max_steps: z.number().int().positive().optional(), timeout_s: z.number().int().positive().optional() }).default({}),
  tags: z.array(z.string()).default([]),
}).refine((t) => !!t.prompt !== !!t.phases?.length, { message: 'give exactly one of prompt or phases' });

export const ConfigSchema = z.object({
  name: z.string().min(1),
  harness: z.string().min(1),
  model: z.string().min(1),
  settings: z.record(z.unknown()).default({}),
});

export const ExperimentSchema = z.object({
  name: z.string().min(1),
  hypothesis: z.string().optional(),
  n_trials: z.number().int().min(1).max(100),
  configs: z.array(z.string()).min(1),           // config hashes
  tasks: z.union([z.literal('all'), z.array(z.string()).min(1)]).default('all'),
  max_attempts: z.number().int().min(1).max(10).default(3),
});
