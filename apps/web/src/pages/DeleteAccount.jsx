import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { request } from '../api.js';

export default function DeleteAccount({ user, token, expire, logout }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function remove(event) {
    event.preventDefault();
    if (!password || pending) return;
    setPending(true);
    setError('');
    try {
      await request('account', { method: 'DELETE', body: { password }, token, expire });
      sessionStorage.removeItem('bugnary.import.' + user.id);
      history.replaceState(null, '', '/');
      logout();
    } catch (err) {
      setError(err.message);
      setPassword('');
      setPending(false);
    }
  }

  return <section className="panel delete-account">
    <div className="profile-line">
      <h2>Account</h2>
      {!open && <button className="danger" onClick={() => setOpen(true)}><Trash2 />Delete account</button>}
    </div>
    {open && <form onSubmit={remove}>
      <h3>Permanently delete {user.email}?</h3>
      <p>This cannot be undone. Your sessions, traces, stress tests, imported history, mistake labels,
        revisions and queued jobs will be deleted. Your Codeforces account is unaffected.</p>
      <label>Current password<input type="password" autoComplete="current-password" required
        value={password} disabled={pending} onChange={e => setPassword(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="profile-line">
        <button type="button" disabled={pending} onClick={() => {
          setOpen(false); setPassword(''); setError('');
        }}>Cancel</button>
        <button className="danger" type="submit" disabled={pending || !password}>
          {pending ? 'Deleting…' : 'Permanently delete my account'}
        </button>
      </div>
    </form>}
  </section>;
}
