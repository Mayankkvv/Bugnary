import { z } from 'zod';
import { handleSchema } from './codeforces.js';

const credentials = {
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(8).max(72).refine(
    value => new TextEncoder().encode(value).length <= 72,
    'Password exceeds 72 UTF-8 bytes',
  ),
};

export const loginSchema = z.strictObject(credentials);
export const registerSchema = z.strictObject({
  ...credentials,
  inviteCode: z.string().max(256).optional(),
  name: z.string().trim().min(1).max(100),
  codeforcesHandle: handleSchema.optional(),
});
