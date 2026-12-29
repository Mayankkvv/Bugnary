import { z } from 'zod';
import { CODE_BYTES, limited } from './session.js';

const program = limited(CODE_BYTES).refine(text => text.trim().length > 0 && !text.includes('\0'));

export const stressTestSchema = z.strictObject({
  code: program,
  brute: program,
  generator: program,
  size: z.number().int().min(1).max(100000),
});

export const STRESS_STATES = ['queued', 'running', 'mismatch', 'no_mismatch', 'error', 'failed'];
