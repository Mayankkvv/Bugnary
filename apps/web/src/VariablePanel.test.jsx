import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import Timeline from './components/Timeline.jsx';
import VariablePanel from './components/VariablePanel.jsx';

afterEach(cleanup);

function Viewer({ events }) {
  const [index, select] = useState(0);
  return <>
    <VariablePanel events={events} index={index} />
    <Timeline events={events} index={index} select={select} />
  </>;
}

const x = { frame: 1, declaration: 1, line: 2, target: 'x', type: 'write' };
const a = { frame: 1, declaration: 2, line: 3, target: 'a', type: 'declare', kind: 'array', size: 3 };
const panel = () => within(screen.getByRole('region', { name: 'Variables' }));
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const cell = label => panel().getByLabelText(label).querySelector('.cell-value');
const scalar = () => panel().getByText('x').parentElement.querySelector('.cell-value');
const values = () => panel().getAllByText('x').map(node =>
  node.parentElement.querySelector('.cell-value').firstChild.textContent);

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
