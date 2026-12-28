import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { CallViews } from './Workspace.jsx';
import Timeline from './components/Timeline.jsx';
import { nodeLimit } from './callState.js';

afterEach(cleanup);

const event = (step, type, frame, extra) => ({ step, line: step + 1, type, frame, ...extra });
const call = (step, frame, parentFrame, n) => event(step, 'call', frame, {
  parentFrame, target: 'fib', args: [{ name: 'n', value: n, declaration: 7 }],
});
const stack = () => within(screen.getByRole('region', { name: 'Call stack' }));
const tree = () => within(screen.getByRole('region', { name: 'Recursion tree' }));
const current = view => view().getByRole('button', { current: 'step' });

test('wide integers stay exact in the stack, visible tree labels and timeline', () => {
  const value = '9007199254740993';
  const result = '-9223372036854775808';
  const events = [call(1, 2, 1, value), event(2, 'return', 2, { value: result })];
  render(<><CallViews events={events} index={1} select={vi.fn()} />
    <Timeline events={events} index={1} select={vi.fn()} /></>);
  expect(current(stack).textContent).toContain(value);
  expect(tree().getByText('fib(' + value + ')', { selector: 'text' })).toBeTruthy();
  expect(tree().getByText('Return ' + result, { selector: 'text' })).toBeTruthy();
  expect(screen.getByText(result, { selector: 'dd' })).toBeTruthy();
});

test('stack uses live parameter values, tree keeps original arguments and rewind removes later calls', () => {
  const events = [
    event(1, 'write', 1), call(2, 2, 1, 3),
    event(3, 'write', 2, { declaration: 7, value: 2 }),
    call(4, 3, 2, 1), event(5, 'return', 3, { value: 1 }), event(6, 'frame_exit', 3),
    call(7, 4, 2, 1), event(8, 'return', 4, { value: 0 }), event(9, 'frame_exit', 4),
  ];
  const select = vi.fn();
  const at = index => <CallViews events={events} index={index} select={select} />;
  const view = render(at(6));
  expect(stack().getAllByRole('button')).toHaveLength(3);
  expect(current(stack).textContent).toContain('fib(n = 1)');
  expect(current(tree).getAttribute('aria-label')).toContain('frame 4');
  const parent = stack().getByRole('button', { name: /fib\(n = 2\).*Line 8/ });
  fireEvent.click(parent);
  expect(select).toHaveBeenCalledWith(1);
  expect(tree().getByRole('button', { name: /fib\(3\)/ })).toBeTruthy();
  const sibling = tree().getByRole('button', { name: /frame 3, Return 1/ });
  fireEvent.keyDown(sibling, { key: 'Enter' });
  expect(select).toHaveBeenCalledWith(3);
  view.rerender(at(7));
  expect(current(tree).textContent).toContain('Return 0');
  view.rerender(at(5));
  expect(stack().getAllByRole('button')).toHaveLength(2);
  expect(tree().queryByRole('button', { name: /frame 4/ })).toBeNull();
  view.rerender(at(3));
  expect(current(tree).textContent).toContain('Current');
  expect(tree().queryByText('Return 1')).toBeNull();
  view.rerender(at(0));
  expect(screen.getByText('No calls yet at this step.')).toBeTruthy();
});

test('void returns, boolean and reference arguments retain their meaning', () => {
  const events = [
    event(1, 'call', 2, { target: 'edit', parentFrame: 1,
      args: [{ name: 'ok', value: false }, { name: 'a', value: '&data' }] }),
    event(2, 'return', 2, { value: null }), event(3, 'frame_exit', 2),
  ];
  const view = render(<CallViews events={events} index={1} />);
  expect(current(stack).textContent).toContain('edit(ok = false, a = &data)');
  expect(current(tree).textContent).toContain('Return void');
  view.rerender(<CallViews events={events} index={2} />);
  expect(stack().getAllByRole('button')).toHaveLength(1);
  expect(tree().getByText('Return void')).toBeTruthy();
  render(<Timeline events={events} index={1} select={vi.fn()} />);
  expect(screen.getByText('Value').nextElementSibling.textContent).toBe('void');
});

test.each(['warning', 'timeout'])('an open call at a %s stays unfinished', type => {
  const events = [call(1, 2, 1, 7), event(2, type, 2)];
  render(<CallViews events={events} index={1} />);
  expect(current(tree).textContent).toContain('Unfinished');
  expect(current(stack).textContent).toContain('Unfinished');
  expect(tree().queryByText(/Return/)).toBeNull();
});

test('calls beyond the limit keep their active path and rewinding clears truncation', () => {
  const events = [];
  for (let frame = 2; frame <= nodeLimit + 1; frame++) {
    events.push(call(events.length + 1, frame, 1, 0));
    events.push(event(events.length + 1, 'return', frame, { value: false }));
    events.push(event(events.length + 1, 'frame_exit', frame));
  }
  events.push(call(events.length + 1, 200, 1, 2), call(events.length + 2, 201, 200, 1));
  const view = render(<CallViews events={events} index={events.length - 1} />);
  expect(tree().getByText(/Tree truncated.*3 calls hidden/)).toBeTruthy();
  expect(tree().getAllByRole('button')).toHaveLength(nodeLimit);
  expect(current(tree).textContent).toContain('#201');
  expect(tree().getByText('#200')).toBeTruthy();
  view.rerender(<CallViews events={events} index={1} />);
  expect(tree().queryByText(/Tree truncated/)).toBeNull();
  expect(tree().getByText('Return false')).toBeTruthy();
});

test('no calls and legacy traces do not invent parameters', () => {
  const view = render(<CallViews events={[event(1, 'write', 1)]} index={0} />);
  expect(screen.getByText('No function calls recorded.')).toBeTruthy();
  view.rerender(<CallViews events={[event(1, 'call', 2, { target: 'old' })]} index={0} />);
  expect(current(tree).textContent).toContain('old(?)');
});
