import { useEffect, useState } from 'react';
import { Check, Download, Pencil } from 'lucide-react';
import { request } from '../api.js';

const waiting = state => ['queued', 'running'].includes(state);
const messages = {
  invalid_handle: 'Codeforces could not find that handle.',
  api_unavailable: 'Codeforces is unavailable. Try again later.',
  rate_limited: 'Codeforces is limiting requests. Try again later.',
  invalid_response: 'Codeforces returned an unreadable page.',
  pagination_stalled: 'Codeforces repeated a page of submissions.',
};

function ImportStatus({ job }) {
  if (!job) return null;
  if (waiting(job.status)) return <p role="status">{job.status === 'queued' ? 'Import queued'
    : 'Import running · ' + job.processed + ' processed'}</p>;
  const counts = job.processed + ' processed · ' + job.inserted + ' new · ' + job.updated + ' updated';
  if (job.status === 'done') return <p role="status">Import complete · {counts}</p>;
  return <p role="alert">{job.status === 'partial' ? 'Partial import · ' + counts : 'Import failed'}
    {' · '}{messages[job.error] || 'Please try the import again.'}</p>;
}

export default function CodeforcesImport({ token, expire, user, refresh }) {
  const storageKey = 'bugnary.import.' + user.id;
  const [handle, setHandle] = useState(user.codeforcesHandle || '');
  const [draft, setDraft] = useState(handle);
  const [editing, setEditing] = useState(!handle);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [job, setJob] = useState(() => {
    const id = sessionStorage.getItem(storageKey);
    return id ? { id, status: 'queued' } : null;
  });
  const active = waiting(job?.status);
  const id = job?.id;

  useEffect(() => {
    if (!active || pollError) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    async function check() {
      try {
        const data = await request('import/codeforces/' + id, { token, expire, signal });
        if (signal.aborted) return;
        setJob(data);
        if (waiting(data.status)) timer = setTimeout(check, 1500);
        else {
          sessionStorage.removeItem(storageKey);
          refresh();
        }
      } catch (err) {
        if (!signal.aborted) setPollError(err.message);
      }
    }
    check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, id, token, expire, pollError, storageKey, refresh]);

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (editing) {
        const result = await request('auth/codeforces-handle', {
          token, expire, body: { codeforcesHandle: draft.trim() },
        });
        setHandle(result.user.codeforcesHandle);
        setDraft(result.user.codeforcesHandle);
        setEditing(false);
        setJob(null);
      } else {
        const next = await request('import/codeforces', { token, expire, body: {} });
        sessionStorage.setItem(storageKey, next.id);
        setJob(next);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="cf-import" aria-label="Codeforces history">
    <form onSubmit={submit}>
      <strong>Codeforces</strong>
      {editing ? <>
        <input aria-label="Codeforces handle" placeholder="Your handle" value={draft} disabled={busy}
          onChange={e => setDraft(e.target.value)} required maxLength={100} />
        <button className="solid" disabled={busy || !draft.trim()}><Check />{busy ? 'Saving…' : 'Save handle'}</button>
        {handle && <button type="button" disabled={busy} onClick={() => {
          setDraft(handle); setEditing(false); setError('');
        }}>Cancel</button>}
      </> : <>
        <button type="button" aria-label="Edit Codeforces handle" disabled={active || busy}
          onClick={() => { setEditing(true); setError(''); }}>{handle} <Pencil /></button>
        <button className="solid" disabled={busy || active}><Download />{busy ? 'Starting…' : 'Import history'}</button>
      </>}
    </form>
    {error ? <p role="alert">{error}</p> : pollError ? <p role="alert">
      {pollError} <button onClick={() => setPollError('')}>Check status</button>
    </p> : <ImportStatus job={job} />}
  </section>;
}
