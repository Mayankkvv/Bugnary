import { z } from 'zod';

export const handleSchema = z.string().trim().regex(/^[A-Za-z0-9_.-]{1,100}$/);
export const saveHandleSchema = z.strictObject({ codeforcesHandle: handleSchema });

const contestId = z.int().positive().optional();
export const statusPage = z.array(z.object({
  id: z.int().positive(),
  creationTimeSeconds: z.int().nonnegative().max(8640000000000),
  verdict: z.string().min(1).optional(),
  problem: z.object({
    contestId,
    problemsetName: z.string().min(1).optional(),
    index: z.string().min(1),
    name: z.string().min(1),
    tags: z.array(z.string()),
    rating: z.int().optional(),
  }).refine(problem => problem.contestId != null || problem.problemsetName != null),
}));
