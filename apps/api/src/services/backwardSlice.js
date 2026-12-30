const defaults = { maxDepth: 64, maxSize: 256 };

export function sliceLimits(env) {
  const maxDepth = Number(env.SLICE_MAX_DEPTH ?? defaults.maxDepth);
  const maxSize = Number(env.SLICE_MAX_SIZE ?? defaults.maxSize);
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0 ||
      !Number.isSafeInteger(maxSize) || maxSize < 1) {
    throw new Error('Invalid slice limits');
  }
  return { maxDepth, maxSize };
}

// Search breadth first so a shared ancestor is expanded at its shortest depth.
// Edges point forward from the cause to the step that consumed it.
export async function backwardSlice(getEvent, step, {
  maxDepth = defaults.maxDepth, maxSize = defaults.maxSize, index,
} = {}) {
  const root = await getEvent(step);
  const cell = (event, i) => event?.type === 'sort' && Number.isInteger(i) &&
    i >= 0 && Array.isArray(event.value) && i < event.value.length;
  if (!cell(root, index) && (root?.type !== 'write' || index !== undefined)) return null;
  const found = new Map([[step, root]]);
  const queue = [];
  const sorts = new Map();
  // Different cells share a step. Expand each requested value once, even
  // through consecutive sorts of a vector containing thousands of ties.
  function enqueue(event, depth, position) {
    if (event.type !== 'sort') return queue.push({ event, depth });
    if (!sorts.has(event.step)) {
      const origins = new Map();
      event.oldValues?.forEach((value, i) => {
        if (!origins.has(value)) origins.set(value, []);
        origins.get(value).push(i);
      });
      sorts.set(event.step, { origins, groups: new Map() });
    }
    const { origins, groups } = sorts.get(event.step);
    const value = event.value[position];
    if (!groups.has(value)) {
      const before = origins.get(value) ?? [];
      groups.set(value, { before, after: new Set() });
      queue.push({ event, depth, before });
    }
    groups.get(value).after.add(position);
  }
  enqueue(root, 0, index);
  const edges = [];
  const linked = new Set();
  const missing = [];
  let truncated = false;

  for (const { event, depth, before } of queue) {
    const to = event.step;
    const links = (event.reads ?? []).map(read => ({ from: read.fromStep, kind: 'data', position: read.index }));
    if (before) {
      if (!before.length) missing.push({ from: null, to, kind: 'data' });
      for (const i of before) links.push({ from: event.fromSteps?.[i], kind: 'data', position: i });
    }
    if (event.controlledBy != null) links.push({ from: event.controlledBy, kind: 'condition' });
    const seen = new Set();
    for (const { from, kind, position } of links) {
      const key = kind + ':' + from + ':' + position;
      if (seen.has(key)) continue;
      seen.add(key);
      const edge = { from: from ?? null, to, kind };
      if (!Number.isSafeInteger(from) || from < 1 || from >= to) {
        missing.push(edge);
        continue;
      }
      if (!found.has(from) && (depth >= maxDepth || found.size >= maxSize)) {
        truncated = true;
        continue;
      }
      const source = found.get(from) ?? await getEvent(from);
      const valid = kind === 'data'
        ? cell(source, position) || source?.type === 'write' || source?.type === 'return' || source?.type === 'choice' ||
          (source?.type === 'declare' && ['vector', 'string'].includes(source.kind))
        : source?.type === 'branch';
      if (!valid) {
        missing.push(edge);
        continue;
      }
      if (!found.has(from) || source.type === 'sort') {
        if (depth >= maxDepth) truncated = true;
        else enqueue(source, depth + 1, position);
      }
      found.set(from, source);
      const pair = from + ':' + to;
      if (!linked.has(pair)) edges.push(edge);
      linked.add(pair);
    }
  }
  const result = { steps: [...found.keys()].sort((a, b) => a - b), edges, missing, truncated };
  if (sorts.size) result.sorts = Object.fromEntries([...sorts].map(([n, { groups }]) =>
    [n, [...groups.values()].map(({ before, after }) => ({ before, after: [...after] }))]));
  return result;
}
