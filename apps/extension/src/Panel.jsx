import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Bug, LogOut, Play } from 'lucide-react';
import { request } from './api.js';
import Run from './Run.jsx';

export default function Panel() {
  const [token, setToken] = useState(undefined);
  const [code, setCode] = useState('');
  const [site, setSite] = useState('leetcode');
  const [input, setInput] = useState('');
  const [job, setJob] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    chrome.storage.session.get('token').then(data => setToken(data.token || null))
      .catch(() => { setToken(null); setError('Cannot read session storage.'); });
  }, []);

  const expire = useCallback(() => {
    setToken(null);
    setJob(null);
    setError('Session expired. Log in again.');
    chrome.storage.session.remove('token');
  }, []);

  useEffect(() => {
    if (!token) return;
    // Expiry is a local UI hint. The server verifies every token.
    try {
      const payload = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
      const remaining = JSON.parse(atob(payload)).exp * 1000 - Date.now();
      if (!(remaining > 0)) return expire();
      const timer = setTimeout(expire, remaining);
      return () => clearTimeout(timer);
    } catch { expire(); }
  }, [token, expire]);

  async function login(event) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      const body = Object.fromEntries(new FormData(event.currentTarget));
      const data = await request('auth/login', { body });
      await chrome.storage.session.set({ token: data.token });
      setToken(data.token);
    } catch (err) { setError(err.message); }
    finally { setPending(false); }
  }

  async function logout() {
    await chrome.storage.session.remove('token');
    setCode('');
    setInput('');
    setJob(null);
    setError('');
    setToken(null);
  }

  async function debug() {
    setPending(true);
    setError('');
    setJob(null);
    try {
      const body = { code, input, site, language: 'C++17' };
      const data = await request('sessions', { token, body });
      if (!/^[a-f0-9]{24}$/.test(data.id)) throw new Error('Invalid session ID.');
      setJob(data);
    } catch (err) {
      if (err.expired) expire();
      else setError(err.message);
    } finally { setPending(false); }
  }

  if (token === undefined) return <main>Loading…</main>;
  return <>
    <header><span><Bug size={21} /></span>Bugnary
      {token && <button onClick={logout} disabled={pending}><LogOut size={15} />Log out</button>}
    </header>
    <main>
      <p className="practice">Practice only. Do not use during live contests.</p>
      {token ? <>
        <h1>Debug a solution</h1>
        <div>
          <label htmlFor="program-format">Program format</label>
          <select id="program-format" value={site} disabled={pending} onChange={e => setSite(e.target.value)}>
            <option value="leetcode">LeetCode · class Solution</option>
            <option value="codeforces">Codeforces · main()</option>
          </select>
        </div>
        <label>Solution
          <textarea rows={11} spellCheck={false} placeholder={site === 'leetcode' ? 'class Solution { … };' : 'int main() { … }'} value={code}
            disabled={pending} onChange={e => setCode(e.target.value)} />
        </label>
        <label>Input <small>{site === 'leetcode' ? 'One argument per line' : 'Standard input for all test cases'}</small>
          <textarea rows={4} spellCheck={false} placeholder={site === 'leetcode' ? '[2,7,11,15]\n9' : '1\n3\n2 -1 5'} value={input}
            disabled={pending} onChange={e => setInput(e.target.value)} />
        </label>
        <button className="primary" disabled={pending || !code.trim()} onClick={debug}>
          <Play size={16} />{pending ? 'Submitting…' : 'Debug this'}
        </button>
        {job && <Run key={job.id} job={job} token={token} expire={expire} />}
        <small>Code and input stay here until you click Debug this.</small>
      </> : <form onSubmit={login}>
        <h1>Welcome back</h1>
        <p>Log in with your local Bugnary account.</p>
        <label>Email<input name="email" type="email" autoComplete="email" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <button className="primary" disabled={pending}>{pending ? 'Logging in…' : 'Log in'} <ArrowRight size={17} /></button>
      </form>}
      {error && <p role="alert">{error}</p>}
    </main>
  </>;
}
