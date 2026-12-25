import type { CauseKey } from './types';

/** One light colour per failure cause, shared by the Diagnosis tab and the Home sample so a cause looks the same everywhere. */
export const CAUSE_COLOR: Record<CauseKey, string> = {
  limit: '#fedf89',            // amber
  missing_feature: '#b2ddff',  // blue
  feature_misused: '#fecdca',  // red
  feature_unused: '#fcceee',   // pink
  judge_unmet: '#d9d6fe',      // violet
  wrong_code: '#c7d7fe',       // indigo
  wrong_output: '#d0d5dd',     // grey
};
