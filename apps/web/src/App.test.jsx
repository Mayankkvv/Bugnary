import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { io } from 'socket.io-client';
import App from './App.jsx';
import { useLayoutEffect, useState } from 'react';
import Timeline from './components/Timeline.jsx';

vi.mock('socket.io-client', () => ({ io: vi.fn() }));
let socket;
const key = 'bugnary.token';
const response = (data, status = 200) => Response.json(data, { status });
const reply = (data, status) => fetch.mockResolvedValueOnce(response(data, status));
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const emit = (status, error, sessionId = 'one') => {
  act(() => { socket.emit('session:status', { sessionId, status, error }); });
};

beforeEach(() => {
  sessionStorage.setItem(key, 'test');
  socket = Object.assign(new EventEmitter(), { connect: vi.fn(), disconnect: vi.fn() });
  io.mockReturnValue(socket);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test.each(['login', 'register'])('%s authenticates the socket and logout clears the tab', async route => {
  sessionStorage.clear();
  render(<App />);
  if (route === 'register') {
    click('Create account');
    fill('Name', 'Tester');
    fill('Invitation code', 'test-only');
  }
  fill('Email address', 'tester@example.org');
  fill('Password', 'sample-password');
  reply({ token: 'test' });
  click(route === 'login' ? 'Log in' : 'Create account');
  await screen.findByText('New submission');
  expect(fetch.mock.calls[0][0]).toBe('/api/auth/' + route);
  expect(JSON.parse(fetch.mock.calls[0][1].body).inviteCode).toBe(route === 'register' ? 'test-only' : undefined);
  expect(sessionStorage.getItem(key)).toBe('test');
  expect(io).toHaveBeenCalledWith(expect.objectContaining({ auth: { token: 'test' } }));
  click('Log out');
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(socket.disconnect).toHaveBeenCalled();
  expect(screen.getByText('Welcome back')).toBeTruthy();
});

test('invalid login remains on the form and displays the API error', async () => {
  sessionStorage.clear();
  render(<App />);
  fill('Email address', 'tester@example.org');
  fill('Password', 'incorrect');
  reply({ error: 'Invalid email or password' }, 401);
  click('Log in');
  expect((await screen.findByRole('alert')).textContent).toContain('Invalid email');
  expect(io).not.toHaveBeenCalled();
});

const code = 'int main() {\n// <img src=x>\n}';
async function submit() {
  render(<App />);
  fill('Source code', code);
  fill('Input', '1');
  fill(/Expected output/, '2');
  click('Run code');
  await screen.findByText('Queued…');
  // The queued render can precede the effect that subscribes to live status.
  await waitFor(() => expect(socket.listenerCount('session:status')).toBe(1));
}
function queued() {
  reply({ id: 'one', status: 'queued' }, 201);
  reply({ status: 'queued' });
}

test('submits fields, filters events, reconciles on reconnect and counts all chunks as text', async () => {
  queued();
  await submit();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    site: 'web', language: 'C++17', input: '1', expected: '2', code,
  });
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test');
  emit('compiling');
  expect(screen.getByText('Compiling…')).toBeTruthy();
  emit('failed', 'wrong job', 'two');
  expect(screen.queryByRole('alert')).toBeNull();
  emit('running');
  expect(screen.getByText('Running…')).toBeTruthy();
  act(() => { socket.emit('disconnect'); });
  reply({ status: 'done' });
  reply({ index: 0, events: Array.from({ length: 250 }, (_, i) => ({ step: i + 1, line: 1, type: 'write' })) });
  reply({ index: 1, events: [{ step: 251, line: 2, type: 'branch', value: false }] });
  reply({}, 404);
  act(() => { socket.emit('connect'); });
  await screen.findByText('251 events');
  expect(fetch.mock.calls.slice(2).map(call => call[0])).toEqual([
    '/api/sessions/one', ...[0, 1, 2].map(i => '/api/sessions/one/trace?chunk=' + i),
  ]);
  expect(screen.getByText('3')).toBeTruthy();
  expect(screen.getByText('// <img src=x>')).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  fill('Trace event', '250');
  click('Next');
  expect(screen.getByText('251')).toBeTruthy();
  expect(screen.getByText('false')).toBeTruthy();
  click('Edit submission');
  expect(screen.getByLabelText('Source code').value).toBe(code);
  fill('Source code', 'changed draft');
  click('Back to trace');
  expect(currentLine()).toBe('// <img src=x>');
  expect(screen.getByRole('slider').value).toBe('251');
  click('Edit submission');
  expect(screen.getByLabelText('Source code').value).toBe('changed draft');
});

test('an older GET cannot undo a live update', async () => {
  reply({ id: 'one', status: 'queued' });
  const pending = Promise.withResolvers();
  fetch.mockReturnValueOnce(pending.promise);
  await submit();
  emit('running');
  await act(async () => pending.resolve(response({ status: 'queued' })));
  expect(screen.getByText('Running…')).toBeTruthy();
});

test('a protected 401 expires the stored login', async () => {
  render(<App />);
  fill('Source code', code);
  reply({}, 401);
  click('Run code');
  await screen.findByText('Welcome back');
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty('expected');
});

test('rejected socket credentials also end the session', () => {
  render(<App />);
  act(() => { socket.emit('connect_error', new Error('Unauthorized')); });
  expect(screen.getByText('Welcome back')).toBeTruthy();
  expect(sessionStorage.getItem(key)).toBeNull();
});

test.each([
  ['compile_error', 'Compilation error'], ['runtime_error', 'Runtime error'],
  ['timeout', 'Time limit exceeded'], ['unsupported', 'Unsupported code'], ['failed', 'Submission failed'],
])('renders %s safely', async (status, title) => {
  queued();
  await submit();
  if (status === 'runtime_error') reply({}, 404);
  emit(status, '<img src=x>');
  if (status === 'runtime_error') await screen.findByText('0 events');
  expect(screen.getByRole('alert').textContent).toContain(title);
  expect(screen.getByText('<img src=x>')).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
});

test('trace failure can be retried without submitting again', async () => {
  queued();
  await submit();
  const pending = Promise.withResolvers();
  fetch.mockReturnValueOnce(pending.promise);
  emit('done');
  expect(screen.getByText('Loading trace…')).toBeTruthy();
  await act(async () => pending.resolve(response({}, 500)));
  await screen.findByRole('alert');
  reply({}, 404);
  click('Retry');
  await waitFor(() => expect(screen.getByText('0 events')).toBeTruthy());
  expect(screen.getByText('No trace events were recorded.')).toBeTruthy();
  expect(screen.queryByRole('slider')).toBeNull();
  expect(fetch.mock.calls.filter(([, opts]) => opts.method === 'POST')).toHaveLength(1);
});

const events = [
  { step: 1, type: 'write', line: 1, target: 'sum', value: 0 },
  { step: 2, type: 'branch', line: 2, target: 'i<n', value: false },
  { step: 3, type: 'write', line: 3, target: 'i', value: 5 },
];
const currentLine = () => document.querySelector('[aria-current="step"] code')?.textContent;
const detail = label => screen.getByText(label).nextElementSibling.textContent;
async function showTrace(data = events, status = 'done') {
  queued();
  await submit();
  reply({ index: 0, events: data });
  reply({}, 404);
  emit(status, status === 'runtime_error' ? 'out_of_bounds at line 2' : null);
  return screen.findByRole('slider');
}

test('expired trace data gives a clear reason to rerun', async () => {
  queued();
  await submit();
  reply({ error: 'Trace expired' }, 410);
  emit('done');
  await screen.findByText(/Trace expired. Run the code again/);
  expect(screen.queryByRole('slider')).toBeNull();
});

test('buttons and slider select event details, highlight and scroll the submitted line', async () => {
  const scroll = vi.fn();
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = scroll;
  try {
    const slider = await showTrace();
    expect(currentLine()).toBe('int main() {');
    expect(detail('Value')).toBe('0');
    expect(screen.getByRole('button', { name: 'Back' }).disabled).toBe(true);
    click('Next');
    expect(currentLine()).toBe('// <img src=x>');
    expect(scroll.mock.contexts.at(-1)).toBe(document.querySelector('[aria-current="step"]'));
    expect(['Step', 'Type', 'Line', 'Target', 'Value'].map(detail))
      .toEqual(['2', 'branch', '2', 'i<n', 'false']);
    click('Last');
    expect(slider.value).toBe('3');
    expect(screen.getByRole('button', { name: 'Next' }).disabled).toBe(true);
    click('Back');
    expect(slider.value).toBe('2');
    click('First');
    expect(slider.value).toBe('1');
    fill('Trace event', '3');
    expect(currentLine()).toBe('}');
  } finally {
    if (original) HTMLElement.prototype.scrollIntoView = original;
    else delete HTMLElement.prototype.scrollIntoView;
  }
});

test('keyboard is ready at commit and preserves two key presses before rerender', () => {
  function Player() {
    const [index, select] = useState(0);
    useLayoutEffect(() => {
      for (let i = 0; i < 2; ++i)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    }, []);
    return <Timeline events={events} index={index} select={select} />;
  }
  render(<Player />);
  expect(screen.getByRole('slider').value).toBe('3');
});

test('keyboard navigation clamps at the ends and leaves typing alone', async () => {
  const slider = await showTrace();
  for (const [key, value] of [['ArrowLeft', '1'], ['ArrowRight', '2'], ['End', '3'],
    ['ArrowRight', '3'], ['ArrowLeft', '2'], ['Home', '1']]) {
    fireEvent.keyDown(window, { key });
    expect(slider.value).toBe(value);
  }
  for (const tag of ['input', 'textarea']) {
    const field = document.body.appendChild(document.createElement(tag));
    try {
      field.focus();
      expect(fireEvent.keyDown(field, { key: 'End' })).toBe(true);
      expect(slider.value).toBe('1');
    } finally {
      field.remove();
    }
  }
});

test('one recorded event remains visible with all navigation disabled', async () => {
  const slider = await showTrace([events[0]]);
  expect(slider.disabled).toBe(true);
  expect(currentLine()).toBe('int main() {');
  for (const name of ['First', 'Back', 'Next', 'Last'])
    expect(screen.getByRole('button', { name }).disabled).toBe(true);
});

test('truncation is visible from the first event and limits navigation to recorded events', async () => {
  const slider = await showTrace([events[0], { ...events[1], truncated: true }]);
  expect(screen.getByText(/Trace truncated/)).toBeTruthy();
  click('Last');
  expect(slider.max).toBe('2');
  expect(detail('Step')).toBe('2');
});

test('a runtime warning is navigable and rendered as text', async () => {
  await showTrace([events[0], { step: 2, type: 'warning', target: 'a[4]', line: 2,
    value: 'out_of_bounds' }], 'runtime_error');
  click('Last');
  expect(detail('Warning')).toBe('out_of_bounds');
  expect(detail('Target')).toBe('a[4]');
  expect(currentLine()).toBe('// <img src=x>');
});

test('a later chunk failure hides partial results and retry does not duplicate events', async () => {
  queued();
  await submit();
  reply({ index: 0, events: [events[0]] });
  reply({}, 503);
  emit('done');
  await screen.findByRole('alert');
  expect(screen.queryByRole('slider')).toBeNull();
  reply({ index: 0, events: [events[0]] });
  reply({ index: 1, events: events.slice(1) });
  reply({}, 404);
  click('Retry');
  expect((await screen.findByRole('slider')).max).toBe('3');
  click('Last');
  expect(detail('Step')).toBe('3');
});

test('clicking a scalar uses its last write and slice rows jump without changing the root', async () => {
  const sum = { frame: 1, type: 'write', target: 'sum', declaration: 1, line: 1 };
  const slider = await showTrace([
    { ...sum, step: 1, value: 0 },
    { ...sum, step: 2, declaration: 2, line: 2, value: 90 },
    { step: 3, type: 'branch', line: 2, target: 'sum < 2', value: true },
    { ...sum, step: 4, line: 3, value: 1 },
    { ...sum, step: 5, value: 2 },
  ]);
  fill('Trace event', '4');
  reply({ steps: [1, 3, 4], edges: [
    { from: 1, to: 3, kind: 'data' }, { from: 3, to: 4, kind: 'condition' },
  ], truncated: false, missing: [] });
  click(/Explain sum at line 1/);
  await screen.findByText('Selected write');
  expect(fetch.mock.calls.at(-1)[0]).toBe('/api/sessions/one/slice?step=4');
  expect(fetch.mock.calls.at(-1)[1].headers.Authorization).toBe('Bearer test');
  expect(screen.getByText(/data/).textContent).toContain('Step 3');
  expect(screen.getByText(/condition/).textContent).toContain('Step 4');
  click(/Step 3 Line 2/);
  expect(slider.value).toBe('3');
  expect(currentLine()).toBe('// <img src=x>');
  expect(screen.getByText(/at step 4/)).toBeTruthy();
  reply({ steps: [2], edges: [], truncated: false, missing: [] });
  click(/Explain sum at line 2/);
  await screen.findByText('Selected write');
  expect(fetch.mock.calls.at(-1)[0]).toBe('/api/sessions/one/slice?step=2');
});

test('a sort rewinds, selects a specific cell and explains moves and equal values', async () => {
  const item = { frame: 1, declaration: 1, line: 1, type: 'write' };
  await showTrace([
    { ...item, step: 1, value: 9, index: 0, target: 'v[0]', size: 3, kind: 'vector' },
    { ...item, step: 2, value: 2, index: 1, target: 'v[1]' },
    { ...item, step: 3, value: 9, index: 2, target: 'v[2]' },
    { ...item, step: 4, type: 'sort', direction: 'ascending', target: 'v', line: 2,
      oldValues: [9, 2, 9], value: [2, 9, 9], fromSteps: [1, 2, 3] },
  ]);
  click('Last');
  expect(detail('Value')).toContain('[9, 2, 9] → [2, 9, 9]');
  expect(screen.getByRole('button', { name: /Explain v\[0\].*value 2/ }).dataset.access).toBe('Read and written');
  click('Back');
  expect(screen.getByRole('button', { name: /Explain v\[0\].*value 9/ })).toBeTruthy();
  click('Next');
  reply({ steps: [2, 4], sorts: { 4: [{ before: [1], after: [0] }] }, edges: [], missing: [] });
  click(/Explain v\[0\]/);
  await screen.findByText(/Moved from v\[1\]/);
  expect(fetch.mock.calls.at(-1)[0]).toBe('/api/sessions/one/slice?step=4&index=0');
  reply({ steps: [1, 3, 4], sorts: { 4: [{ before: [0, 2], after: [1] }] }, edges: [], missing: [] });
  click(/Explain v\[1\]/);
  await screen.findByText(/Possible sources include v\[0\], v\[2\]/);
  expect(fetch.mock.calls.at(-1)[0]).toBe('/api/sessions/one/slice?step=4&index=1');
});

test('array selection respects the index, missing writes, partial slices and retries', async () => {
  const item = { frame: 1, declaration: 2, line: 1, type: 'write', target: 'a[0]', index: 0 };
  await showTrace([
    { ...item, step: 1, value: 2, kind: 'array', size: 2 },
    { ...item, step: 2, value: 3 },
    { ...item, step: 3, target: 'a[1]', index: 1, value: 7 },
  ]);
  const calls = fetch.mock.calls.length;
  click(/Explain a\[1\]/);
  expect(screen.getByText(/No write recorded/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(calls);
  click('Last');
  reply({}, 500);
  click(/Explain a\[0\]/);
  await screen.findByText(/Could not load dependencies/);
  reply({ steps: [2], edges: [], truncated: true, missing: [{ from: null, to: 2, kind: 'data' }] });
  click('Retry');
  await screen.findByText(/Slice truncated/);
  expect(screen.getByText(/Missing dependencies for step 2/)).toBeTruthy();
  expect(fetch.mock.calls.at(-1)[0]).toBe('/api/sessions/one/slice?step=2');
  click('Close dependencies');
  expect(screen.queryByRole('region', { name: 'Dependency slice' })).toBeNull();
});

test('session link handles owner lookup failure and retries without posting', async () => {
  const id = 'a'.repeat(24);
  history.replaceState(null, '', '/sessions/' + id);
  try {
    reply({ error: 'Session not found' }, 404);
    render(<App />);
    await screen.findByText('Session not found');
    expect(fetch.mock.calls[0][0]).toBe('/api/sessions/' + id + '/submission');
    reply({ id, site: 'leetcode', status: 'unsupported', code: 'class Solution {};', input: '7', error: 'No method' });
    reply({ status: 'unsupported', error: 'No method' });
    click('Retry');
    await screen.findByText('No method');
    click('Edit submission');
    expect(screen.getByLabelText('Source code').value).toBe('class Solution {};');
    expect(screen.getByLabelText('Input').value).toBe('7');
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  } finally { history.replaceState(null, '', '/'); }
});
