import { z } from 'zod';
import { sessionIdSchema } from './session.js';

export const MISTAKE_CATEGORIES = [
  'off_by_one', 'overflow', 'out_of_bounds', 'uninitialised', 'wrong_transition',
  'wrong_base_case', 'missed_edge_case', 'state_not_reset', 'too_slow', 'other',
];

export const mistakeSchema = z.strictObject({
  sessionId: sessionIdSchema,
  category: z.enum(MISTAKE_CATEGORIES),
});
