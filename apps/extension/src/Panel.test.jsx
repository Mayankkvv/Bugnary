import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { io } from 'socket.io-client';
import { extensionOrigin } from '../../api/src/origins.js';
import manifest from '../manifest.json';
import Panel from './Panel.jsx';

vi.mock('socket.io-client', () => ({ io: vi.fn() }));
const id = '1'.repeat(24);
const jwt = exp => 'test.' + btoa(JSON.stringify({ exp })) + '.test';
const token = jwt(Date.now() / 1000 + 3600);
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const reply = (body, status = 200) => fetch.mockResolvedValueOnce(Response.json(body, { status }));
let socket, storage;

beforeEach(() => {
  storage = { get: vi.fn().mockResolvedValue({ token }), set: vi.fn(), remove: vi.fn() };
  vi.stubGlobal('chrome', { storage: { session: storage }, tabs: { create: vi.fn() } });
  vi.stubGlobal('fetch', vi.fn());
  socket = Object.assign(new EventEmitter(), { connect: vi.fn(), disconnect: vi.fn() });
  io.mockReturnValue(socket);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('only session storage, side panel and local API access with a pinned ID', () => {
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toEqual(['sidePanel', 'storage']);
  expect(manifest.host_permissions).toEqual(['http://localhost/*']);
  for (const key of ['content_scripts', 'optional_permissions', 'optional_host_permissions', 'externally_connectable'])
    expect(manifest[key]).toBeUndefined();
  const hash = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
  const id = hash.slice(0, 32).replace(/./g, h => String.fromCharCode(97 + parseInt(h, 16)));
  expect('chrome-extension://' + id).toBe(extensionOrigin);
  expect(manifest.content_security_policy.extension_pages).toMatch(/connect-src http:\/\/localhost:3000 ws:\/\/localhost:3000$/);
});

test('login stores the token only in Chrome session storage and logout clears it', async () => {
  storage.get.mockResolvedValue({});
  render(<Panel />);
  await screen.findByLabelText('Email');
  fill('Email', 'sample@example.org');
  fill('Password', 'example-password');
  reply({ token });
  click('Log in');
  await screen.findByLabelText('Solution');
  expect(storage.set).toHaveBeenCalledWith({ token });
  expect(fetch.mock.calls[0][0]).toBe(__API__ + '/api/auth/login');
  click('Log out');
  await screen.findByLabelText('Email');
  expect(storage.remove).toHaveBeenCalledWith('token');
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

async function paste() {
  render(<Panel />);
  await screen.findByLabelText('Solution');
  fill('Solution', 'class Solution {};');
  fill(/Input/, '[1,2]\n3');
}

test('Codeforces format sends a full program and standard input only on click', async () => {
  render(<Panel />);
  await screen.findByLabelText('Program format');
  fill('Program format', 'codeforces');
  fill('Solution', 'int main(){}');
  fill(/Input/, '2\n1\n3');
  expect(fetch).not.toHaveBeenCalled();
  reply({ id, status: 'queued' }, 201);
  reply({ status: 'queued' });
  click('Debug this');
  await screen.findByText('Queued');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    site: 'codeforces', language: 'C++17', code: 'int main(){}', input: '2\n1\n3',
  });
});

test('only a click sends pasted text, follows this job and opens an ID-only URL', async () => {
  await paste();
  expect(fetch).not.toHaveBeenCalled();
  expect(io).not.toHaveBeenCalled();
  reply({ id, status: 'queued' }, 201);
  reply({ status: 'queued' });
  click('Debug this');
  await screen.findByText('Queued');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    site: 'leetcode', language: 'C++17', code: 'class Solution {};', input: '[1,2]\n3',
  });
  expect(io).toHaveBeenCalledWith(__API__, expect.objectContaining({ auth: { token } }));
  act(() => { socket.emit('session:status', { sessionId: 'different', status: 'done' }); });
  expect(screen.getByText('Queued')).toBeTruthy();
  act(() => { socket.emit('session:status', { sessionId: id, status: 'running' }); });
  expect(screen.getByText('Running')).toBeTruthy();
  reply({ status: 'compile_error', error: '<b>line 2</b>' });
  act(() => { socket.emit('connect'); });
  await screen.findByText('<b>line 2</b>');
  click('Open debugger');
  expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'http://127.0.0.1:5173/sessions/' + id });
});

test('expired stored token is cleared locally', async () => {
  storage.get.mockResolvedValue({ token: jwt(1) });
  render(<Panel />);
  await screen.findByText(/Session expired/);
  expect(storage.remove).toHaveBeenCalledWith('token');
  expect(fetch).not.toHaveBeenCalled();
});

test('401 on submission returns to login without resubmitting', async () => {
  await paste();
  reply({}, 401);
  click('Debug this');
  await screen.findByLabelText('Email');
  expect(storage.remove).toHaveBeenCalledWith('token');
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('socket expiry ends the session', async () => {
  await paste();
  reply({ id, status: 'queued' }, 201);
  reply({ status: 'queued' });
  click('Debug this');
  await waitFor(() => expect(socket.connect).toHaveBeenCalled());
  act(() => { socket.emit('connect_error', new Error('Unauthorized')); });
  await screen.findByLabelText('Email');
  expect(socket.disconnect).toHaveBeenCalled();
});

test('offline API keeps the draft and waits for a manual retry', async () => {
  await paste();
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  click('Debug this');
  await screen.findByText(/Cannot reach/);
  expect(screen.getByLabelText('Solution').value).toBe('class Solution {};');
  expect(fetch).toHaveBeenCalledTimes(1);
});
