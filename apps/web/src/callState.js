import { displayValue } from './displayValue.js';

// The runtime allows 64 nested calls. Reserve space for the entire active
// chain first, then fill the remaining slots with the earliest calls.
export const nodeLimit = 120;

export function callState(events, index) {
  const main = { frame: 1, name: 'main', args: [], params: [], line: events[0]?.line,
    start: 0, step: events[0]?.step, children: [] };
  const active = new Map([[1, main]]);
  const first = [];
  let count = 0;
  for (let i = 0; i <= index && i < events.length; i++) {
    const event = events[i];
    if (event.type === 'call') {
      const parent = active.get(event.parentFrame) ?? main;
      parent.line = event.line;
      const node = {
        frame: event.frame, name: event.target, parent: parent.frame,
        args: event.args, params: event.args?.map(arg => ({ ...arg })),
        line: event.line, start: i, step: event.step, children: [],
      };
      active.set(event.frame, node);
      if (first.length < nodeLimit) first.push(node);
      count++;
      continue;
    }
    const node = active.get(event.frame);
    if (!node) continue;
    if (event.type === 'frame_exit') {
      active.delete(event.frame);
      continue;
    }
    node.line = event.line;
    if (event.type === 'return') node.result = event.value == null ? null : displayValue(event.value, event.kind);
    if (event.type === 'write' && event.ownerFrame == null && event.declaration != null) {
      const param = node.params?.find(arg => arg.declaration === event.declaration);
      if (param && param.kind !== 'string') param.value = event.value;
    }
  }

  const stack = [...active.values()].reverse();
  const current = stack[0].frame;
  const visible = new Map(active);
  for (const node of first) {
    if (visible.size >= nodeLimit) break;
    visible.set(node.frame, node);
  }
  for (const node of [...visible.values()].sort((a, b) => a.start - b.start)) {
    if (node !== main) visible.get(node.parent).children.push(node);
    node.active = active.has(node.frame);
    node.unfinished = node !== main && node.result === undefined &&
      (!node.active || index === events.length - 1);
  }
  return { main, stack, count, current, hidden: count + 1 - visible.size };
}

export function signature(node, live = false) {
  const args = live ? node.params : node.args;
  const values = args?.map(arg => (live ? arg.name + ' = ' : '') + displayValue(arg.value, arg.kind));
  return node.name + '(' + (values?.join(', ') ?? '?') + ')';
}
