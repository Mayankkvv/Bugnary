import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { io } from 'socket.io-client';
import App from './App.jsx';

vi.mock('socket.io-client', () => ({ io: vi.fn() }));
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const reply = (value, status = 200) => fetch.mockResolvedValueOnce(Response.json(value, { status }));
const queued = { id: 'stress', status: 'queued' };
const original = { size: 6, seed: 1, input: '7\n', solutionOutput: '50\n', bruteOutput: '49\n' };
const smallestFound = { size: 1, seed: 3, input: '4\n', solutionOutput: '<img src=x>', bruteOutput: '16\n' };
const mismatch = { status: 'mismatch', original, smallestFound };

beforeEach(() => {
  sessionStorage.setItem('bugnary.token', 'test');
  io.mockReturnValue(Object.assign(new EventEmitter(), { connect: vi.fn(), disconnect: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn());
  render(<App />);
  click('Stress Test');
  click('Load example');
});
afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('polls a queued run until completion and qualifies a negative result', async () => {
  vi.useFakeTimers();
  reply(queued);
  let resolve;
  fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await act(async () => click('Run stress test'));
  expect(screen.getByRole('status').textContent).toContain('Queued');
  expect(fetch.mock.calls[1][0]).toBe('/api/stress-tests/stress');
  await act(async () => resolve(Response.json({ status: 'running' })));
  expect(screen.getByRole('status').textContent).toContain('Running');
  expect(screen.getByRole('button', { name: 'Run stress test' }).disabled).toBe(true);
  reply({ status: 'no_mismatch', message: 'No mismatch found in 20 tested seeds.' });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole('status').textContent).toMatch(/No mismatch found.*Other inputs may still fail/);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test.each([['solution', 'Solution'], ['generator', 'Generator'], ['brute', 'Brute force']])(
  'identifies a failed %s and retains the form', async (program, label) => {
    reply(queued);
    reply({ status: 'error', program, message: '<b>Compilation failed</b>' });
    click('Run stress test');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(label + ' failed');
    expect(alert.textContent).toContain('<b>Compilation failed</b>');
    expect(alert.querySelector('b')).toBeNull();
    expect(screen.getByLabelText(label).value).toContain('int main');
  });

test('creation and worker failures allow resubmission without losing the source', async () => {
  reply({ error: 'Try later' }, 429);
  click('Run stress test');
  await screen.findByText('Try later');
  reply(queued);
  reply({ status: 'failed', message: 'Worker stopped' });
  click('Run stress test');
  await screen.findByText('Worker stopped');
  expect(screen.getByLabelText('Generator').value).toContain('seed');
});

test('a failed status request can resume the same job and show an unchanged case', async () => {
  reply(queued);
  reply({ error: 'Disconnected' }, 503);
  click('Run stress test');
  await screen.findByText(/Status unavailable/);
  reply({ ...mismatch, smallestFound: original, message: 'No smaller case found. Kept the original.' });
  click('Check status');
  await screen.findByText(/No smaller case found/);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/stress-tests', '/api/stress-tests/stress', '/api/stress-tests/stress',
  ]);
  expect(screen.getAllByText('Size 6 · Seed 1')).toHaveLength(2);
});

test('debug uses the saved solution and smallest case, retaining results through session errors', async () => {
  reply(queued);
  reply(mismatch);
  click('Run stress test');
  await screen.findByText('Mismatch');
  const submitted = JSON.parse(fetch.mock.calls[0][1].body);
  expect(submitted.size).toBe(6);
  for (const [key, label] of Object.entries({ code: 'Solution', brute: 'Brute force', generator: 'Generator' })) {
    expect(submitted[key]).toBe(screen.getByLabelText(label).value);
  }
  const small = screen.getByRole('region', { name: 'Smallest found' });
  expect(within(small).getByText('<img src=x>')).toBeTruthy();
  expect(small.querySelector('img')).toBeNull();
  fireEvent.change(screen.getByLabelText('Solution'), { target: { value: 'new draft' } });
  reply({ error: 'Session unavailable' }, 503);
  click('Debug this input');
  await screen.findByText('Session unavailable');
  reply({ id: 'one', status: 'queued' });
  reply({ status: 'unsupported', error: 'unsupported: pointer at line 3' });
  click('Debug this input');
  await screen.findByText('Unsupported code');
  expect(fetch.mock.calls[3][0]).toBe('/api/sessions');
  expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({
    code: submitted.code, input: '4\n', expected: '16\n', site: 'web', language: 'C++17',
  });
  click('Back to stress test');
  expect(screen.getByRole('alert').textContent).toContain('unsupported: pointer at line 3');
  expect(screen.getByLabelText('Solution').value).toBe('new draft');
  expect(screen.getByText('Mismatch')).toBeTruthy();
});
