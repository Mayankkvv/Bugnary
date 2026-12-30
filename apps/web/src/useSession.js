import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { apiOrigin, loadTrace, request } from './api.js';

export const active = status => ['queued', 'compiling', 'running'].includes(status);

export function useSession(token, expire) {
  const [job, setJob] = useState(null);
  const [online, setOnline] = useState(false);
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const id = job?.id;
  const hasTrace = job?.status === 'done' || job?.status === 'runtime_error';
  const [socket] = useState(() => {
    const options = { auth: { token }, autoConnect: false };
    return apiOrigin ? io(apiOrigin, options) : io(options);
  });

  useEffect(() => {
    socket.on('connect', () => setOnline(true));
    socket.on('disconnect', reason => {
      setOnline(false);
      if (reason === 'io server disconnect') socket.connect();
    });
    socket.on('connect_error', err => {
      setOnline(false);
      if (err.message === 'Unauthorized') expire();
    });
    socket.connect();
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [socket, expire]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    let version = 0;
    let terminal = false;
    function apply({ status, error }) {
      if (terminal || signal.aborted) return;
      terminal = !active(status);
      setJob(previous => previous?.id === id ? { ...previous, status, error } : previous);
      setIssue('');
    }
    async function refresh() {
      if (terminal) return;
      const current = ++version;
      try {
        const state = await request('sessions/' + id, { token, expire, signal });
        // A live event can arrive while the GET is in flight.
        if (version === current) apply(state);
      } catch {
        if (!signal.aborted && current === version) setIssue('Status unavailable. Retrying…');
      }
    }
    function receive(event) {
      if (event.sessionId !== id) return;
      version++;
      apply(event);
    }
    socket.on('connect', refresh);
    socket.on('session:status', receive);
    // Reconcile early events and recover from missed Redis messages.
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
      socket.off('connect', refresh);
      socket.off('session:status', receive);
    };
  }, [id, token, expire, socket]);

  useEffect(() => {
    if (!hasTrace) return;
    const controller = new AbortController();
    const { signal } = controller;
    loadTrace(id, { token, expire, signal }).then(events => {
      if (!signal.aborted) setJob(previous => previous?.id === id ? { ...previous, events } : previous);
    }).catch(error => {
      if (!signal.aborted) setIssue(error.expiredTrace ? 'Trace expired. Run the code again.' : 'Could not load the trace.');
    });
    return () => controller.abort();
  }, [id, hasTrace, token, expire, attempt]);

  const start = useCallback(next => { setIssue(''); setJob(next); }, []);
  return {
    job, online, issue, start,
    retry() { setIssue(''); setAttempt(n => n + 1); },
  };
}
