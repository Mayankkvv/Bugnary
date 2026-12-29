import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { io } from 'socket.io-client';
import { request } from './api.js';

const labels = {
  queued: 'Queued', compiling: 'Compiling', running: 'Running', done: 'Done',
  compile_error: 'Compilation error', runtime_error: 'Runtime error',
  timeout: 'Time limit exceeded', unsupported: 'Unsupported code', failed: 'Submission failed',
};

export default function Run({ job, token, expire }) {
  const [state, setState] = useState(job);
  const [issue, setIssue] = useState('');
  const { id } = job;
  const active = ['queued', 'compiling', 'running'].includes(state.status);
  useEffect(() => {
    if (!active) return;
    const socket = io(__API__, { auth: { token }, transports: ['websocket'], autoConnect: false });
    const controller = new AbortController();
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const data = await request('sessions/' + id, { token, signal: controller.signal });
        if (controller.signal.aborted || current !== revision) return;
        setIssue('');
        setState(data);
      } catch (err) {
        if (controller.signal.aborted || current !== revision) return;
        if (err.expired) expire();
        else setIssue(err.message + ' Retrying…');
      }
    }
    socket.on('session:status', event => {
      if (event.sessionId !== id) return;
      revision++;
      setIssue('');
      setState(event);
    });
    socket.on('connect', refresh);
    socket.on('connect_error', err => {
      if (err.message === 'Unauthorized') expire();
      else setIssue('Live connection unavailable. Checking status…');
    });
    socket.on('disconnect', reason => {
      if (reason === 'io server disconnect') expire();
    });
    socket.connect();
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [active, expire, id, token]);

  return <section className="run">
    <div role="status"><span className={active ? 'pulse' : ''} />{labels[state.status]}</div>
    {(state.error || issue) && <p role="alert">{state.error || issue}</p>}
    <button className="open" onClick={() =>
      chrome.tabs.create({ url: __WEB__ + '/sessions/' + id })}>
      Open debugger <ExternalLink size={16} />
    </button>
  </section>;
}
