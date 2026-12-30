import { z } from 'zod';

export const SESSION_SITES = ['web', 'leetcode', 'codeforces'];
export const SESSION_STATES = [
  'queued', 'compiling', 'running', 'done', 'compile_error',
  'runtime_error', 'timeout', 'unsupported', 'failed',
];
export const CODE_BYTES = 64 * 1024;
export const IO_BYTES = 256 * 1024;

const encoder = new TextEncoder();
export const limited = bytes => z.string().refine(
  value => encoder.encode(value).length <= bytes,
  { message: 'Field exceeds byte limit', params: { tooLarge: true } },
);

export const createSessionSchema = z.strictObject({
  site: z.enum(SESSION_SITES),
  problemId: z.string().trim().min(1).max(200).optional(),
  language: z.literal('C++17').default('C++17'),
  code: limited(CODE_BYTES).refine(value => value.trim().length > 0),
  input: limited(IO_BYTES),
  expected: limited(IO_BYTES).optional(),
});

export const sessionIdSchema = z.string().regex(/^[a-f\d]{24}$/i);
export const sliceQuerySchema = z.strictObject({
  index: z.string().regex(/^(0|[1-9]\d{0,4})$/).transform(Number).pipe(z.number().max(19999)).optional(),
  step: z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).pipe(z.number().max(20000)),
});
export const traceQuerySchema = z.strictObject({
  chunk: z.string().regex(/^(0|[1-9]\d{0,8})$/).default('0').transform(Number),
});
export const SESSION_QUEUE = 'bugnary-sessions';
export const LOCAL_REDIS_URL = 'redis://127.0.0.1:16379';
export const CHUNK_SIZE = 250;
export const MAX_ERROR_LENGTH = 500;
export const statusChannel = queue => queue + ':status';
export const sessionStatusSchema = z.strictObject({
  sessionId: sessionIdSchema,
  status: z.enum(SESSION_STATES),
  error: z.string().max(MAX_ERROR_LENGTH).nullable(),
});
