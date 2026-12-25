import { z } from 'zod';
import { gradersProblems } from './graderschema';
import { taskJudgeProblems } from './judgeschema';
import { taskToolProblems } from './toolschema';

export const GraderSchema = z.object({ type: z.string() }).passthrough();

/** One mock response: the first whose `when` arguments all match is returned; no `when` = the fallback. Exactly one of returns / error. */
export const MockResponseSchema = z.object({
  when: z.record(z.unknown()).optional(), returns: z.unknown().optional(), error: z.string().optional(),
  if_state: z.array(z.unknown()).optional(), effects: z.array(z.unknown()).optional(),     // stateful tools; their contents are checked in toolschema.ts
}).strict();
export const MockToolSchema = z.object({
  name: z.string(),
  description: z.string(),
  parameters: z.record(z.unknown()).optional(),      // JSON Schema (subset, see toolschema.ts); omitted = no arguments
  responses: z.array(MockResponseSchema).max(50),
}).strict();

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
  // Optional with NO default: a task that does not use them keeps exactly the same content hash as before they existed.
  tools: z.array(MockToolSchema).max(20).optional(),
  disable_builtin_tools: z.union([z.literal('all'), z.array(z.string())]).optional(),
  initial_state: z.record(z.unknown()).optional(),          // starting state of stateful mock tools
  // phases: 'separate' (default, omitted) = each phase is a new session, only memory carries over; 'shared' = the phases are ONE conversation.
  session: z.enum(['separate', 'shared']).optional(),
}).refine((t) => !!t.prompt !== !!t.phases?.length, { message: 'give exactly one of prompt or phases' })
  .superRefine((t, ctx) => { for (const message of taskToolProblems(t)) ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ['tools'] }); })
  .superRefine((t, ctx) => { for (const message of taskJudgeProblems(t)) ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ['graders'] }); })
  .superRefine((t, ctx) => { for (const message of gradersProblems(t.graders)) ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ['graders'] }); });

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
