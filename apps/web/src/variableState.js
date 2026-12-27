// Labels can be shadowed. Keep each frame and source declaration distinct.
function identity(ref) {
  if (!Number.isInteger(ref?.frame) || !Number.isInteger(ref.declaration)) return null;
  return ref.frame + ':' + ref.declaration;
}

export function variableState(events, index) {
  const variables = new Map();
  let incomplete = false;
  for (let i = 0; i <= index; i++) {
    const e = events[i];
    if (e.type !== 'write' && e.type !== 'declare') continue;
    const key = identity(e);
    if (!key) {
      incomplete = true;
      continue;
    }
    // A loop may execute the same declaration again, with a different size.
    if (e.type === 'declare' || e.size != null || !variables.has(key)) {
      if (e.index != null && e.size == null) {
        incomplete = true;
        continue;
      }
      variables.set(key, {
        key, name: e.target.split('[')[0], line: e.line, size: e.size, kind: e.kind,
        values: new Map(), lastWrites: new Map(), reads: new Set(), writes: new Set(),
      });
    }
    const variable = variables.get(key);
    if (e.type === 'write') {
      variable.values.set(e.index, e.value);
      variable.lastWrites.set(e.index, e.step);
      if (i === index) variable.writes.add(e.index);
    }
  }

  const current = events[index];
  for (const read of current.reads ?? []) {
    const source = identity(read) ? read : events[read.fromStep - 1];
    variables.get(identity(source))?.reads.add(source.index);
  }
  if (current.type === 'read' || (current.type === 'warning' && current.value === 'uninitialized_read')) {
    variables.get(identity(current))?.reads.add(current.index);
  }
  return { variables: [...variables.values()], incomplete };
}
