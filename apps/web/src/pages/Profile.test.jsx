import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Profile from './Profile.jsx';
import MistakeLabel from '../components/MistakeLabel.jsx';

const account = { user: { id: 'test', codeforcesHandle: 'sample' } };
const stats = {
  from: '2024-02-28', to: '2024-03-01', range: 'month', submissions: 10, accepted: 6,
  acceptanceRate: 0.6, elapsedTimeToFix: { medianSeconds: 120, problems: 5 },
  weakTopics: [{ topic: 'dp', attempted: 6, wrongFirstShare: 0.5, unsolvedShare: 0 }],
  submissionsByPeriod: [{ start: '2024-02-01', count: 10 }],
  activityByDay: { '2024-02-29': 10 }, solvedByRating: { 800: 5, unrated: 1 },
  mistakesByPeriod: [{ start: '2024-02-01', counts: { off_by_one: 2 } }],
};
const revisions = [{ problem: { _id: 'problem', title: '<b>Pairs</b>', url: 'javascript:bad()' },
  stage: 2, dueAt: '2024-01-01T00:00:00Z' }];
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const response = data => Response.json(data);
const props = { visible: true, token: 'test', expire: vi.fn() };
let handlers;
beforeEach(() => {
  handlers = {
    '/api/auth/me': () => response(account),
    '/api/profile/stats': () => response(stats),
    '/api/profile/revisions': () => response({ revisions }),
  };
  vi.stubGlobal('fetch', vi.fn(async (path, options) => handlers[path.split('?')[0]](options)));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sessionStorage.clear();
});

test('shows stats, leap day, partial history and untrusted titles as plain text', async () => {
  render(<Profile {...props} />);
  await screen.findByText('60%');
  for (const text of ['2 min', 'dp', 'Off by one', 'unrated', 'LeetCode history is partial.', '2 / 3']) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(screen.getByText('<b>Pairs</b>').closest('a')).toBeNull();
  expect(screen.getByRole('img', { name: '2024-02-29 · 10 submissions' })).toBeTruthy();
  expect(screen.getAllByRole('img')).toHaveLength(3);
});

test('grouping and local dates reach the API and reversed dates stop requests', async () => {
  render(<Profile {...props} />);
  await screen.findByText('60%');
  click('Week');
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2022-03-05' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2022-03-08' } });
  const url = new URL(fetch.mock.calls.at(-1)[0], location.origin);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    from: '2022-03-05', to: '2022-03-08', range: 'week', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const calls = fetch.mock.calls.length;
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2022-03-01' } });
  expect(screen.getByRole('alert').textContent).toContain('From on or before To');
  expect(fetch).toHaveBeenCalledTimes(calls);
});

test('a stats error can be retried independently of account and revisions', async () => {
  handlers['/api/profile/stats'] = () => Response.json({ error: 'Offline' }, { status: 503 });
  render(<Profile {...props} />);
  expect(screen.getByText('Loading statistics…')).toBeTruthy();
  await screen.findByText(/Offline/);
  expect(screen.getByText('<b>Pairs</b>')).toBeTruthy();
  handlers['/api/profile/stats'] = () => response(stats);
  click('Retry');
  await screen.findByText('60%');
});

test('handle edits survive a failed save and successful saves use the authenticated endpoint', async () => {
  handlers['/api/auth/codeforces-handle'] = () => Response.json({ error: 'Invalid handle' }, { status: 400 });
  render(<Profile {...props} />);
  await screen.findByText('sample');
  click('Edit Codeforces handle');
  const input = screen.getByLabelText('Codeforces handle');
  fireEvent.change(input, { target: { value: 'fake_new' } });
  click('Save handle');
  await screen.findByText('Invalid handle');
  expect(input.value).toBe('fake_new');
  handlers['/api/auth/codeforces-handle'] = () => response({ user: { codeforcesHandle: 'fake_new' } });
  click('Save handle');
  await screen.findByText('fake_new');
  expect(fetch.mock.calls.at(-1)[1]).toMatchObject({
    method: 'POST', body: JSON.stringify({ codeforcesHandle: 'fake_new' }), headers: { Authorization: 'Bearer test' },
  });
});

test('polls queued and running imports, shows partial counts and refreshes data', async () => {
  vi.useFakeTimers();
  handlers['/api/import/codeforces'] = () => response({ id: 'one', status: 'queued' });
  let resume;
  handlers['/api/import/codeforces/one'] = () => new Promise(resolve => { resume = resolve; });
  await act(async () => { render(<Profile {...props} />); });
  await act(async () => click('Import history'));
  expect(screen.getByText('Import queued')).toBeTruthy();
  await act(async () => resume(response({ id: 'one', status: 'running', processed: 500 })));
  expect(screen.getByText(/Import running · 500/)).toBeTruthy();
  handlers['/api/import/codeforces/one'] = () => response({
    id: 'one', status: 'partial', processed: 500, inserted: 450, updated: 10, error: 'rate_limited',
  });
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByRole('alert').textContent).toContain('Partial import · 500 processed · 450 new · 10 updated');
  expect(fetch.mock.calls.filter(([path]) => path.startsWith('/api/profile/stats'))).toHaveLength(2);
  expect(fetch.mock.calls.filter(([path]) => path === '/api/profile/revisions')).toHaveLength(2);
});

test('recovers an ongoing import after navigation without creating a second job', async () => {
  sessionStorage.setItem('bugnary.import.test', 'ongoing');
  handlers['/api/import/codeforces/ongoing'] = () => Response.json({ error: 'Offline' }, { status: 503 });
  render(<Profile {...props} />);
  await screen.findByText(/Offline/);
  handlers['/api/import/codeforces/ongoing'] = () => response({ id: 'ongoing', status: 'failed', error: 'invalid_handle' });
  click('Check status');
  await screen.findByText(/could not find that handle/);
  expect(sessionStorage.getItem('bugnary.import.test')).toBeNull();
  expect(fetch.mock.calls.every(([, opts]) => opts.method === 'GET')).toBe(true);
});

test('a label can be corrected after an error without losing the chosen category', async () => {
  const onSave = vi.fn();
  render(<MistakeLabel {...props} sessionId="one" saved="overflow" onSave={onSave} />);
  const input = screen.getByLabelText('Mistake label');
  fireEvent.change(input, { target: { value: 'off_by_one' } });
  handlers['/api/mistakes'] = () => Response.json({ error: 'Session not found' }, { status: 404 });
  click('Save label');
  await screen.findByText('Session not found');
  expect(input.value).toBe('off_by_one');
  const label = { sessionId: 'one', category: 'off_by_one' };
  handlers['/api/mistakes'] = () => response(label);
  click('Save label');
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(label));
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual(label);
});

test('account deletion needs confirmation and clears only this account’s pending import', async () => {
  const logout = vi.fn();
  render(<Profile {...props} logout={logout} />);
  await screen.findByText('Delete account');
  click('Delete account');
  expect(screen.getByText(/cannot be undone/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Permanently delete my account' }).disabled).toBe(true);
  click('Cancel');
  expect(screen.queryByLabelText('Current password')).toBeNull();
  click('Delete account');
  sessionStorage.setItem('bugnary.import.test', 'job');
  sessionStorage.setItem('bugnary.import.other', 'unrelated');
  handlers['/api/account'] = () => new Response(null, { status: 204 });
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'sample-only' } });
  click('Permanently delete my account');
  await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
  expect(fetch.mock.calls.at(-1)[1]).toMatchObject({ method: 'DELETE', body: '{"password":"sample-only"}' });
  expect(sessionStorage.getItem('bugnary.import.test')).toBeNull();
  expect(sessionStorage.getItem('bugnary.import.other')).toBe('unrelated');
});
