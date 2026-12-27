import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { io } from 'socket.io-client';
import App from './App.jsx';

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
  }
  fill('Email address', 'tester@example.org');
  fill('Password', 'sample-password');
  reply({ token: 'test' });
  click(route === 'login' ? 'Log in' : 'Create account');
  await screen.findByText('New submission');
  expect(fetch.mock.calls[0][0]).toBe('/api/auth/' + route);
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
  reply({ index: 0, events: Array(250).fill({}) });
  reply({ index: 1, events: [{}] });
  reply({}, 404);
  act(() => { socket.emit('connect'); });
  await screen.findByText('251 events');
  expect(fetch.mock.calls.slice(2).map(call => call[0])).toEqual([
    '/api/sessions/one', ...[0, 1, 2].map(i => '/api/sessions/one/trace?chunk=' + i),
  ]);
  expect(screen.getByText('3')).toBeTruthy();
  expect(screen.getByText('// <img src=x>')).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  click('Edit submission');
  expect(screen.getByLabelText('Source code').value).toBe(code);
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
  emit(status, '<img src=x>');
  expect(screen.getByRole('alert').textContent).toContain(title);
  expect(screen.getByText('<img src=x>')).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
});

test('trace failure can be retried without submitting again', async () => {
  queued();
  await submit();
  reply({}, 500);
  emit('done');
  expect(screen.getByText('Loading trace…')).toBeTruthy();
  await screen.findByRole('alert');
  reply({}, 404);
  click('Retry');
  await waitFor(() => expect(screen.getByText('0 events')).toBeTruthy());
  expect(fetch.mock.calls.filter(([, opts]) => opts.method === 'POST')).toHaveLength(1);
});
