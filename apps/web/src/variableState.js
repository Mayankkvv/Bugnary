// Labels can be shadowed. Keep each frame and source declaration distinct.
function identity(ref) {
  if (!Number.isInteger(ref?.frame) || !Number.isInteger(ref.declaration)) return null;
  return (ref.ownerFrame ?? ref.frame) + ':' + ref.declaration;
}

export function cellKey({ row, column, index }) {
  return row == null ? index : '[' + row + '][' + column + ']';
}

export function variableState(events, index) {
  const variables = new Map();
  let incomplete = false;
  for (let i = 0; i <= index; i++) {
    const e = events[i];
    if (e.type === 'scope_exit') {
      variables.delete(identity(e));
      continue;
    }
    if (e.type === 'frame_exit') {
      for (const [key, variable] of variables) {
        if (variable.frame === e.frame) variables.delete(key);
      }
      continue;
    }
    if (e.type === 'sort') {
      const variable = variables.get(identity(e));
      if (!variable || !Array.isArray(e.value) || variable.size !== e.value.length) {
        incomplete = true;
        continue;
      }
      variable.lastSort = e.step;
      e.value.forEach((value, cell) => {
        variable.values.set(cell, value);
        variable.lastWrites.set(cell, e.step);
        if (i === index) {
          variable.reads.add(cell);
          variable.writes.add(cell);
        }
      });
      if (i === index) variable.sort = e;
      continue;
    }
    if (e.type !== 'write' && e.type !== 'declare') continue;
    const key = identity(e);
    if (!key) {
      incomplete = true;
      continue;
    }
    // A loop may execute the same declaration again, with a different size.
    if (e.type === 'declare' || e.size != null || !variables.has(key)) {
      if ((e.index != null && e.size == null) ||
          ((e.row != null || e.rows != null) && (e.rows == null || e.columns == null))) {
        incomplete = true;
        continue;
      }
      variables.set(key, {
        key, frame: e.ownerFrame ?? e.frame, name: e.target.split('[')[0],
        line: e.kind === 'string' ? variables.get(key)?.line ?? e.line : e.line, size: e.size, kind: e.kind,
        rows: e.rows, columns: e.columns,
        values: new Map(), lastWrites: new Map(), reads: new Set(), writes: new Set(),
      });
    }
    const variable = variables.get(key);
    if (e.newSize != null) {
      // Resize the existing object, including writes made through an alias.
      variable.size = e.newSize;
      if (i === index) variable.sizeWritten = true;
      if (e.operation === 'append') continue;
      if (e.operation === 'pop_back') {
        variable.values.delete(e.newSize);
        variable.lastWrites.delete(e.newSize);
        continue;
      }
    }
    if (e.type === 'write') {
      if (e.kind === 'char' && e.index == null) variable.kind = 'char';
      const cell = cellKey(e);
      variable.values.set(cell, e.value);
      variable.lastWrites.set(cell, e.step);
      if (i === index) variable.writes.add(cell);
    }
  }

  const current = events[index];
  for (const read of current.reads ?? []) {
    const source = identity(read) ? read : events[read.fromStep - 1];
    const variable = variables.get(identity(source));
    if (variable && read.ref?.endsWith('.size()')) variable.sizeRead = true;
    else variable?.reads.add(cellKey(source));
  }
  if (current.type === 'read' || (current.type === 'warning' && current.value === 'uninitialized_read')) {
    const variable = variables.get(identity(current));
    if (variable && current.target?.endsWith('.size()')) variable.sizeRead = true;
    else variable?.reads.add(cellKey(current));
  }
  // Keep tables visible above the scalar loop counters and input arrays.
  const ordered = [...variables.values()].sort((a, b) => Number(b.rows != null) - Number(a.rows != null));
  return { variables: ordered, incomplete };
}
