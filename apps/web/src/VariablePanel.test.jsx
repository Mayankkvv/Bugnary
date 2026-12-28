import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Timeline from './components/Timeline.jsx';
import VariablePanel from './components/VariablePanel.jsx';

afterEach(cleanup);

function Viewer({ events, inspect }) {
  const [index, select] = useState(0);
  return <>
    <VariablePanel events={events} index={index} inspect={inspect} />
    <Timeline events={events} index={index} select={select} />
  </>;
}

const x = { frame: 1, declaration: 1, line: 2, target: 'x', type: 'write' };
const a = { frame: 1, declaration: 2, line: 3, target: 'a', type: 'declare', kind: 'array', size: 3 };
const panel = () => within(screen.getByRole('region', { name: 'Variables' }));
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const cell = label => panel().getByLabelText(label).querySelector('.cell-value');
const scalar = () => panel().getByText('x').parentElement.querySelector('.cell-value');

test('string bytes, whitespace and punctuation remain visible text and clickable on rewind', () => {
  const inspect = vi.fn();
  const chars = [' ', '\n', '\t', '\0', '<', '&', '\\', '"'];
  const events = [{ ...a, kind: 'string', step: 1, size: chars.length },
    ...chars.map((value, index) => ({ ...x, declaration: 2, kind: 'char', target: 'a[' + index + ']',
      index, value, step: index + 2 }))];
  render(<Viewer events={events} inspect={inspect} />);
  click('Last');
  expect(chars.map((_, i) => cell('a[' + i + ']').firstChild.textContent))
    .toEqual(['␠', '\\n', '\\t', '\\0', '<', '&', '\\\\', '\\"']);
  fireEvent.click(cell('a[1]'));
  expect(inspect).toHaveBeenLastCalledWith({ target: 'a[1]', step: 3 });
  click('Back');
  expect(cell('a[7]').textContent).toBe('?');
});

const matrix = { ...a, size: undefined, rows: 2, columns: 3, step: 1 };
const write = { type: 'write', frame: 1, declaration: 2, row: 1, column: 2, target: 'a[1][2]', line: 4 };

test('vector pop and re-push restore the right size, value and write when rewinding', () => {
  const inspect = vi.fn();
  const push = { frame: 2, ownerFrame: 1, declaration: 2, type: 'write', line: 8,
    operation: 'push_back', newSize: 1, target: 'a[0]', index: 0 };
  render(<Viewer inspect={inspect} events={[
    { ...a, kind: 'vector', size: 0, step: 1 },
    { ...push, step: 2, value: 4 },
    { frame: 2, ownerFrame: 1, declaration: 2, type: 'write', line: 9,
      operation: 'pop_back', newSize: 0, target: 'a.size()', step: 3, value: 0 },
    { ...push, step: 4, value: 9 },
  ]} />);
  expect(panel().getByText('Empty')).toBeTruthy();
  click('Last');
  fireEvent.click(cell('a[0]'));
  expect(inspect).toHaveBeenLastCalledWith({ target: 'a[0]', step: 4 });
  click('Back');
  expect(panel().getByText('vector [0]')).toBeTruthy();
  expect(panel().queryByLabelText('a[0]')).toBeNull();
  click('Back');
  expect(cell('a[0]').firstChild.textContent).toBe('4');
  fireEvent.click(cell('a[0]'));
  expect(inspect).toHaveBeenLastCalledWith({ target: 'a[0]', step: 2 });
  click('Next');
  expect(panel().getByText('Empty')).toBeTruthy();
});

test.each(['vector', 'array'])('%s cells replay values, access and slice roots in both directions', kind => {
  const inspect = vi.fn();
  render(<Viewer inspect={inspect} events={[
    { ...matrix, kind },
    { ...write, step: 2, value: 0 },
    { ...write, step: 3, row: 0, target: 'a[0][2]', value: 4, reads: [{ fromStep: 2 }] },
    { ...write, step: 4, value: 4, reads: [{ ...write, fromStep: 2 }, { ...write, row: 0, fromStep: 3 }] },
    { ...matrix, step: 5, kind, columns: 1 },
  ]} />);
  const target = 'a[1][2]';
  const select = value => click('Explain ' + target + ' at line 3, value ' + value);
  expect(panel().getAllByRole('rowheader').map(el => el.textContent)).toEqual(['0', '1']);
  expect(panel().getAllByRole('columnheader').slice(1).map(el => el.textContent)).toEqual(['0', '1', '2']);
  select('?');
  expect(inspect).toHaveBeenLastCalledWith({ target, step: undefined });
  click('Next');
  click('Next');
  expect(panel().getByTitle('Read').firstChild.textContent).toBe('0');
  expect(panel().getByTitle('Written').firstChild.textContent).toBe('4');
  click('Next');
  expect(panel().getByTitle('Read and written')).toBeTruthy();
  select(4);
  expect(inspect).toHaveBeenLastCalledWith({ target, step: 4 });
  click('Next');
  expect(panel().getAllByText('?')).toHaveLength(2);
  click('Back');
  click('Back');
  select(0);
  expect(inspect).toHaveBeenLastCalledWith({ target, step: 2 });
  click('First');
  expect(panel().getAllByText('?')).toHaveLength(6);
});

test('large matrices mount a bounded window and empty matrices have no cells', () => {
  render(<Viewer events={[{ ...matrix, rows: 1000, columns: 1000 }, { ...matrix, rows: 0, step: 2 }]} />);
  expect(panel().getAllByRole('cell').length).toBeLessThan(150);
  click('Next');
  expect(panel().getByText('Empty')).toBeTruthy();
  expect(panel().queryByRole('cell')).toBeNull();
});
const values = () => panel().getAllByText('x').map(node =>
  node.parentElement.querySelector('.cell-value').firstChild.textContent);

test('scope and frame exits remove only expired variables and rewind restores them', () => {
  render(<Viewer events={[
    { ...x, step: 1, value: 1 },
    { ...x, step: 2, frame: 2, value: 2 },
    { ...x, step: 3, frame: 2, declaration: 3, value: 3 },
    { ...x, step: 4, frame: 2, declaration: 3, type: 'scope_exit' },
    { step: 5, frame: 2, type: 'frame_exit' },
  ]} />);
  click('Last');
  expect(values()).toEqual(['1']);
  click('Back');
  expect(values()).toEqual(['1', '2']);
  click('Back');
  expect(values()).toEqual(['1', '2', '3']);
  click('Next');
  expect(values()).toEqual(['1', '2']);
});

test('shadowed names and separate frames retain independent values in both directions', () => {
  render(<Viewer events={[
    { ...x, step: 1, value: 4 },
    { ...x, declaration: 3, line: 5, step: 2, value: 8 },
    { ...x, frame: 2, step: 3, value: 23 },
    { ...x, step: 4, value: 5, reads: [{ frame: 1, declaration: 1 }] },
  ]} />);
  expect(values()).toEqual(['4']);
  click('Last');
  expect(values()).toEqual(['5', '8', '23']);
  expect(panel().getByTitle('Read and written').firstChild.textContent).toBe('5');
  click('Back');
  expect(values()).toEqual(['4', '8', '23']);
  click('Back');
  expect(values()).toEqual(['4', '8']);
  click('First');
  expect(values()).toEqual(['4']);
});

test('unknown declarations, actual zero and array updates replay without leaking future writes', () => {
  const item = { frame: 1, declaration: 2, index: 1, target: 'a[1]', line: 5 };
  render(<Viewer events={[
    { ...x, step: 1, type: 'declare', value: null },
    { ...a, step: 2, value: null },
    { ...x, step: 3, value: 0 },
    { ...item, step: 4, type: 'write', value: 7, reads: [{ frame: 1, declaration: 1 }] },
    { ...item, step: 5, type: 'read', value: 7 },
    { ...item, step: 6, type: 'write', value: 9, reads: [{ ref: 'a[1]', fromStep: 4 }] },
  ]} />);
  expect(scalar().textContent).toBe('?');
  click('Next');
  expect(cell('a[1]').textContent).toBe('?');
  click('Next');
  expect(scalar().firstChild.textContent).toBe('0');
  click('Next');
  expect(scalar().title).toBe('Read');
  expect(cell('a[1]').title).toBe('Written');
  expect(cell('a[0]').textContent).toBe('?');
  click('Last');
  expect(cell('a[1]').firstChild.textContent).toBe('9');
  expect(cell('a[1]').title).toBe('Read and written');
  click('Back');
  expect(cell('a[1]').firstChild.textContent).toBe('7');
  expect(cell('a[1]').title).toBe('Read');
  click('Back');
  click('Back');
  expect(cell('a[1]').textContent).toBe('?');
});

test('vector sizes reset on repeated declarations and truncation limits the displayed state', () => {
  const v = { ...a, kind: 'vector', type: 'write', target: 'v[0]', index: 0 };
  render(<Viewer events={[
    { ...v, step: 1, value: 2 },
    { ...v, step: 2, size: undefined, target: 'v[1]', index: 1, value: 0 },
    { ...v, step: 3, size: 2, value: 8 },
    { ...a, step: 4, target: 'v', kind: 'vector', size: 0, truncated: true },
  ]} />);
  expect(screen.getByText(/only up to the last recorded event/)).toBeTruthy();
  expect(cell('v[1]').textContent).toBe('?');
  click('Next');
  expect(cell('v[1]').firstChild.textContent).toBe('0');
  click('Next');
  expect(cell('v[1]').textContent).toBe('?');
  expect(panel().queryByLabelText('v[2]')).toBeNull();
  click('Last');
  expect(panel().getByText('Empty')).toBeTruthy();
});

test('large arrays open at the accessed index and never fill missing values with zero', () => {
  render(<Viewer events={[
    { ...a, size: 100000, step: 1 },
    { frame: 1, declaration: 2, step: 2, line: 4, type: 'warning', index: 99999,
      target: 'a[99999]', value: 'uninitialized_read' },
  ]} />);
  expect(panel().getAllByText('?')).toHaveLength(12);
  click('Next');
  expect(cell('a[99999]').title).toBe('Read');
  expect(cell('a[99999]').firstChild.textContent).toBe('?');
  click('Previous indices of a');
  expect(cell('a[99995]').textContent).toBe('?');
  click('Read [99999]');
  expect(cell('a[99999]').title).toBe('Read');
});

test('legacy writes without identity are never merged by display name', () => {
  render(<Viewer events={[{ ...x, step: 1, declaration: undefined, value: 5 }]} />);
  expect(panel().getByText(/declaration details are missing/)).toBeTruthy();
  expect(panel().queryByText('x')).toBeNull();
});
