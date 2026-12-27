import { z } from 'zod';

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
  name: z.string().trim().min(1).max(100),
  codeforcesHandle: z.string().trim().min(1).max(100).optional(),
});
