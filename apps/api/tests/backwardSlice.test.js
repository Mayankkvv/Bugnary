import { expect, test, vi } from 'vitest';
import { backwardSlice, sliceLimits } from '../src/services/backwardSlice.js';

const event = (step, refs = [], controlledBy = null, type = 'write') => ({
  step, type, controlledBy, reads: refs.map(fromStep => ({ fromStep })),
});
const trace = [
  event(1), event(2), event(3, [1], null, 'branch'),
  event(4, [2], 3, 'branch'), event(5), event(6, [1, 1], 4), event(7, [6, 2], 4),
];
const get = n => trace[n - 1];

test('returns carry arguments and control across frame exits without becoming slice roots', async () => {
  const events = [
    event(1), event(2, [], null, 'call'), event(3, [1]), event(4, [3], null, 'branch'),
    event(5, [3], 4, 'return'), event(6, [], null, 'frame_exit'), event(7, [5]),
  ];
  const load = step => events[step - 1];
  expect(await backwardSlice(load, 7)).toMatchObject({ steps: [1, 3, 4, 5, 7], missing: [] });
  expect(await backwardSlice(load, 5)).toBeNull();
});

test('nested branch reads, duplicate reads and shared causes visit each step once', async () => {
  const load = vi.fn(get);
  const result = await backwardSlice(load, 7);
  expect(result.steps).toEqual([1, 2, 3, 4, 6, 7]);
  expect(load).toHaveBeenCalledTimes(6);
  expect(result.edges).toHaveLength(8);
  expect(result.edges).toContainEqual({ from: 1, to: 3, kind: 'data' });
  expect(result.edges).toContainEqual({ from: 3, to: 4, kind: 'condition' });
  expect(result.edges).toContainEqual({ from: 4, to: 7, kind: 'condition' });
  expect(result.missing).toEqual([]);
  expect(result.truncated).toBe(false);
});

test('depth counts links, size includes the root and an exact fit is complete', async () => {
  expect(await backwardSlice(get, 7, { maxDepth: 0 })).toMatchObject({ steps: [7], truncated: true });
  expect(await backwardSlice(get, 7, { maxDepth: 1 })).toMatchObject({ steps: [2, 4, 6, 7], truncated: true });
  expect(await backwardSlice(get, 7, { maxSize: 2 })).toMatchObject({ steps: [6, 7], truncated: true });
  expect((await backwardSlice(get, 7, { maxSize: 6, maxDepth: 2 })).truncated).toBe(false);
  expect((await backwardSlice(get, 1, { maxSize: 1 })).truncated).toBe(false);
});

test('limits use numeric server settings and reject unsafe values', () => {
  expect(sliceLimits({ SLICE_MAX_DEPTH: '0', SLICE_MAX_SIZE: '2' })).toEqual({ maxDepth: 0, maxSize: 2 });
  expect(() => sliceLimits({ SLICE_MAX_SIZE: '0' })).toThrow();
  expect(() => sliceLimits({ SLICE_MAX_DEPTH: '-1' })).toThrow();
});

test('a missing source, null write, invalid control and cycle are reported without inventing steps', async () => {
  const result = await backwardSlice(n => n === 9 ? event(9, [null, 8, 9, 1], 2) : get(n), 9);
  expect(result.steps).toEqual([1, 9]);
  expect(result.missing.map(edge => edge.from)).toEqual([null, 8, 9, 2]);
  expect(result.truncated).toBe(false);
  expect(await backwardSlice(get, 3)).toBeNull();
  expect(await backwardSlice(get, 100)).toBeNull();
});
