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
  maxDepth = defaults.maxDepth, maxSize = defaults.maxSize,
} = {}) {
  const root = await getEvent(step);
  if (root?.type !== 'write') return null;
  const found = new Map([[step, root]]);
  const queue = [{ event: root, depth: 0 }];
  const edges = [];
  const missing = [];
  let truncated = false;

  for (const { event, depth } of queue) {
    const to = event.step;
    const links = (event.reads ?? []).map(read => ({ from: read.fromStep, kind: 'data' }));
    if (event.controlledBy != null) links.push({ from: event.controlledBy, kind: 'condition' });
    const seen = new Set();
    for (const { from, kind } of links) {
      const key = kind + ':' + from;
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
        ? source?.type === 'write' || source?.type === 'return' || source?.type === 'choice' ||
          (source?.type === 'declare' && ['vector', 'string'].includes(source.kind))
        : source?.type === 'branch';
      if (!valid) {
        missing.push(edge);
        continue;
      }
      if (!found.has(from)) {
        found.set(from, source);
        queue.push({ event: source, depth: depth + 1 });
      }
      edges.push(edge);
    }
  }
  return { steps: [...found.keys()].sort((a, b) => a - b), edges, missing, truncated };
}
