import { useEffect, useState } from 'react';
import { CheckCircle2, CodeXml, LoaderCircle, LogOut, Play, TriangleAlert } from 'lucide-react';
import Profile from './pages/Profile.jsx';
import MistakeLabel from './components/MistakeLabel.jsx';
import StressTest from './StressTest.jsx';
import { request } from './api.js';
import { active, useSession } from './useSession.js';
import CodeViewer from './components/CodeViewer.jsx';
import Timeline from './components/Timeline.jsx';
import VariablePanel from './components/VariablePanel.jsx';
import DependencySlice from './components/DependencySlice.jsx';
import CallStack from './components/CallStack.jsx';
import RecursionTree from './components/RecursionTree.jsx';
import { callState } from './callState.js';

const labels = {
  queued: 'Queued', compiling: 'Compiling', running: 'Running',
  compile_error: 'Compilation error', runtime_error: 'Runtime error',
  timeout: 'Time limit exceeded', unsupported: 'Unsupported code', failed: 'Submission failed',
};

export function CallViews({ events, index, select }) {
  const state = callState(events, index);
  if (!state.count) return <p className="notice no-calls">
    {events.some(e => e.type === 'call') ? 'No calls yet at this step.' : 'No function calls recorded.'}
  </p>;
  return <div className="call-views">
    <CallStack state={state} select={select} />
    <RecursionTree state={state} select={select} />
  </div>;
}

function Result({ job, issue, retry, edit, index, select, token, expire }) {
  const [selection, inspect] = useState(null);
  if (active(job.status)) return <section className="panel progress" role="status">
    <LoaderCircle className="spin" /> {labels[job.status]}… {issue}
  </section>;
  const runtimeError = job.status === 'runtime_error' || (job.status === 'timeout' && job.events?.length > 0);
  if (job.status !== 'done' && !runtimeError) return <section className="panel failure" role="alert">
    <h2><TriangleAlert />{labels[job.status] || 'Submission failed'}</h2>
    <pre>{job.error || 'Please check your code and try again.'}</pre>
    {job.status === 'timeout' && <p>The run stopped before a call trace was available.</p>}
    <button onClick={edit}>Edit submission</button>
  </section>;
  const { events } = job;
  return <section className="panel">
    <div className="bar">
      {runtimeError ? <div className="runtime" role="alert">
        <h2><TriangleAlert />{labels[job.status]}</h2><pre>{job.error}</pre>
      </div> : <h2><CheckCircle2 /> Done</h2>}
      {issue ? <span role="alert">{issue} <button onClick={retry}>Retry</button></span>
        : <span role="status">{!events ? 'Loading trace…'
          : events.length + (events.length === 1 ? ' event' : ' events')}</span>}
      <button onClick={edit}>Edit submission</button>
    </div>
    <div className={events?.length ? 'inspection' : undefined}>
      <CodeViewer code={job.code} line={events?.[index]?.line} />
      {events?.length > 0 && <VariablePanel events={events} index={index} inspect={inspect} />}
    </div>
    {events && <Timeline events={events} index={index} select={select} />}
    {selection && <DependencySlice key={selection.target + ':' + selection.step}
      selection={selection} events={events} sessionId={job.id} token={token} expire={expire}
      index={index} select={select} close={() => inspect(null)} />}
    {events?.length > 0 && <CallViews events={events} index={index} select={select} />}
  </section>;
}

export default function Workspace({ token, expire, logout, brand }) {
  const { job, start, issue, online, retry } = useSession(token, expire);
  const [code, setCode] = useState('');
  const [input, setInput] = useState('');
  const [expected, setExpected] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(true);
  const [index, select] = useState(0);

  const [page, setPage] = useState(location.pathname === '/stress-tests' ? 'stress'
    : location.pathname === '/profile' ? 'profile' : 'debugger');
  const [label, setLabel] = useState(null);
  const [debugId, setDebugId] = useState(null);
  const [route] = useState(() => location.pathname.match(/^\/sessions\/([^/]+)\/?$/)?.[1]);
  const [opening, setOpening] = useState(Boolean(route));
  const [openError, setOpenError] = useState('');

  useEffect(() => {
    if (!route || !opening) return;
    if (!/^[a-f0-9]{24}$/.test(route)) {
      setOpenError('Invalid session ID.');
      setOpening(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    request('sessions/' + route + '/submission', { token, expire, signal }).then(data => {
      if (signal.aborted) return;
      start(data);
      setLabel(data.mistake ?? null);
      setCode(data.code);
      setInput(data.input);
      setExpected(data.expected ?? '');
      setEditing(false);
      setOpening(false);
    }).catch(err => {
      if (signal.aborted) return;
      setOpenError(err.message || 'Could not open session.');
      setOpening(false);
    });
    return () => controller.abort();
  }, [route, opening, token, expire, start]);

  function switchPage(next, sessionId = job?.id || route) {
    const paths = { stress: '/stress-tests', profile: '/profile', debugger: sessionId ? '/sessions/' + sessionId : '/' };
    history.replaceState(null, '', paths[next]);
    setPage(next);
  }

  function openDebug(state, submission) {
    setDebugId(state.id);
    setCode(submission.code);
    setInput(submission.input);
    setExpected(submission.expected);
    setError('');
    setOpenError('');
    start({ ...state, code: submission.code, site: submission.site });
    select(0);
    setEditing(false);
    switchPage('debugger', state.id);
  }

  async function submit(event) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      const body = { site: job?.site || 'web', language: 'C++17', code, input, ...(expected && { expected }) };
      const state = await request('sessions', { token, body, expire });
      if (location.pathname.startsWith('/sessions/')) history.replaceState(null, '', '/sessions/' + state.id);
      start({ ...state, code, site: body.site });
      select(0);
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  return <>
    <header><div>{brand}
      <nav aria-label="Workspace">
        {Object.entries({ debugger: 'Debugger', stress: 'Stress Test', profile: 'Profile' }).map(([key, title]) =>
          <button key={key} aria-current={page === key ? 'page' : undefined} disabled={pending || opening}
            onClick={() => switchPage(key)}>{title}</button>)}
      </nav>
      <span className={online ? 'online' : 'offline'}>{online ? 'Live' : 'Connecting…'}</span>
      <button onClick={() => logout()}><LogOut /> Log out</button>
    </div></header>
    <main className="workspace">
      <Profile visible={page === 'profile'} token={token} expire={expire} logout={logout} />
      <StressTest visible={page === 'stress'} token={token} expire={expire} openDebug={openDebug} job={job} />
      {page === 'debugger' && (opening ? <p role="status">Opening session…</p> : openError ?
        <section className="panel failure" role="alert">
          <p>{openError}</p>
          <button onClick={() => { setOpenError(''); setOpening(true); }}>Retry</button>
          <a href="/">New submission</a>
        </section> : <>
      <div className="heading">
        <h1>{editing ? 'New submission' : 'Submission'}</h1>
        {job && !editing && !active(job.status) && <MistakeLabel key={job.id} sessionId={job.id}
          saved={label?.sessionId === job.id ? label.category : ''} onSave={setLabel} token={token} expire={expire} />}
        {debugId && debugId === job?.id && !editing &&
          <button onClick={() => switchPage('stress')}>Back to stress test</button>}
        {editing && job?.events && <button disabled={pending} onClick={() => setEditing(false)}>Back to trace</button>}
      </div>
      {!editing && job ? <Result job={job} issue={issue} retry={retry} index={index} token={token} expire={expire}
        select={select} edit={() => setEditing(true)} /> :
        <form onSubmit={submit} className="editor">
          <section className="panel code">
            <div className="bar"><label htmlFor="code"><CodeXml /> Source code</label><span>C++17</span></div>
            <textarea id="code" required spellCheck={false} wrap="off" value={code} disabled={pending}
              onChange={e => setCode(e.target.value)} placeholder="// Paste your C++17 code here" />
          </section>
          <aside>
            <label className="panel"><span className="bar">Input</span>
              <textarea spellCheck={false} value={input} disabled={pending}
                onChange={e => setInput(e.target.value)} placeholder="Standard input" />
            </label>
            <label className="panel"><span className="bar">Expected output <small>Optional</small></span>
              <textarea spellCheck={false} value={expected} disabled={pending}
                onChange={e => setExpected(e.target.value)} placeholder="Expected program output" />
            </label>
            {error && <div role="alert">{error}</div>}
            <button className="primary" disabled={pending || !code.trim()}>
              <Play size={17} />{pending ? 'Submitting…' : 'Run code'}
            </button>
          </aside>
        </form>}
      </>)}
    </main>
  </>;
}
