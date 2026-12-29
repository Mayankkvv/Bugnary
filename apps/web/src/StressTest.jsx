import { useEffect, useState } from 'react';
import { Bug, CodeXml, FlaskConical, Play, TriangleAlert } from 'lucide-react';
import { request } from './api.js';
import './stress.css';

const example = {
  size: 6,
  code: `#include <iostream>
int main() {
  int x;
  std::cin >> x;
  int answer = x * x;
  if (x >= 4) answer += 1;
  std::cout << answer << '\\n';
}`,
  brute: `#include <iostream>
int main() {
  int x;
  std::cin >> x;
  std::cout << x * x << '\\n';
}`,
  generator: `#include <iostream>
int main() {
  int seed, size;
  std::cin >> seed >> size;
  std::cout << size + seed << '\\n';
}`,
};

const labels = { code: 'Solution', brute: 'Brute force', generator: 'Generator' };
const programs = { solution: labels.code, brute: labels.brute, generator: labels.generator };
const prompts = {
  code: 'Paste the program you want to test',
  brute: 'Paste a reference solution you trust',
  generator: 'Read seed and size, then print one input',
};
const waiting = status => status === 'queued' || status === 'running';

function Case({ title, data }) {
  return <section className="panel comparison" aria-label={title}>
    <div className="bar"><h3>{title}</h3><span>Size {data.size} · Seed {data.seed}</span></div>
    <dl>
      {[['Input', data.input], ['Solution output', data.solutionOutput], ['Brute output', data.bruteOutput]]
        .map(([name, text]) => <div key={name}>
          <dt>{name}</dt><dd>{text === '' ? <i>Empty</i> : <pre>{text}</pre>}</dd>
        </div>)}
    </dl>
  </section>;
}

function Outcome({ result, debug, busy }) {
  if (!result) return null;
  const { status, program, message, original, smallestFound } = result;
  if (waiting(status)) return <p role="status">{status === 'queued' ? 'Queued' : 'Running'}…</p>;
  if (status === 'no_mismatch') return <p role="status">{message} Other inputs may still fail.</p>;
  if (status !== 'mismatch') return <div role="alert">
    <strong>{programs[program] || 'Stress test'} failed</strong>
    {result.seed != null && <span> · Seed {result.seed}</span>}
    <pre>{message || result.reason}</pre>
  </div>;
  return <>
    <div className="stress-actions">
      <h2 role="status"><TriangleAlert /> Mismatch</h2>
      <p>{message}</p>
      <button disabled={busy} onClick={debug}><Bug />Debug this input</button>
    </div>
    {(result.shrinkStop || result.shrinkErrors > 0) && <p>
      {result.shrinkStop && 'Search stopped (' + result.shrinkStop + '). '}
      {result.shrinkErrors > 0 && 'Failed attempts skipped during shrinking (' + result.shrinkErrors + ').'}
    </p>}
    <div className="stress-cases">
      <Case title="Original" data={original} />
      <Case title="Smallest found" data={smallestFound} />
    </div>
  </>;
}

export default function StressTest({ visible, token, expire, openDebug, job }) {
  const [form, setForm] = useState({ code: '', brute: '', generator: '', size: 6 });
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const result = run?.result;
  const pending = waiting(result?.status);

  useEffect(() => {
    if (!pending || pollError) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    async function poll() {
      try {
        const next = await request('stress-tests/' + run.id, { token, expire, signal });
        if (signal.aborted) return;
        setRun(previous => ({ ...previous, result: next }));
        if (waiting(next.status)) timer = setTimeout(poll, 1000);
      } catch (err) {
        if (!signal.aborted) setPollError(err.message);
      }
    }
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [pending, run?.id, token, expire, pollError]);

  if (!visible) return null;
  const locked = (pending && !pollError) || busy;
  const change = e => setForm({ ...form, [e.target.name]: e.target.value });

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { ...form, size: Number(form.size) };
      const queued = await request('stress-tests', { token, expire, body });
      // Debug the tested source even if the draft changes after submission.
      setPollError('');
      setRun({ id: queued.id, code: body.code, result: queued });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function debug() {
    setBusy(true);
    setError('');
    const { input, bruteOutput } = result.smallestFound;
    const body = { site: 'web', language: 'C++17', code: run.code, input, expected: bruteOutput };
    try {
      const session = await request('sessions', { token, expire, body });
      setRun({ ...run, debugId: session.id });
      openDebug(session, body);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="stress">
    <div className="heading">
      <h1>Stress Test</h1>
      <button disabled={locked} onClick={() => setForm(example)}><FlaskConical />Load example</button>
    </div>
    <form onSubmit={submit}>
      <div className="stress-programs">
        {Object.entries(labels).map(([name, label]) => <section className="panel" key={name}>
          <div className="bar"><label htmlFor={name}><CodeXml />{label}</label><span>C++17</span></div>
          <textarea required id={name} name={name} value={form[name]} placeholder={prompts[name]}
            spellCheck={false} wrap="off" onChange={change} disabled={locked} />
        </section>)}
      </div>
      <div className="stress-actions">
        <label>Size<input type="number" name="size" min="1" max="100000" required
          value={form.size} onChange={change} disabled={locked} /></label>
        <p>The generator reads seed and size and prints one input for both programs.</p>
        <button className="primary" disabled={locked || Object.keys(labels).some(k => !form[k].trim())}>
          <Play />Run stress test
        </button>
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    {run?.debugId && run.debugId === job?.id && job.status === 'unsupported' &&
      <div role="alert"><strong>Unsupported code in debugger</strong><pre>{job.error}</pre></div>}
    {pollError ? <p role="alert">
      Status unavailable. {pollError} <button disabled={busy} onClick={() => setPollError('')}>Check status</button>
    </p> : <Outcome result={result} debug={debug} busy={busy} />}
  </div>;
}
