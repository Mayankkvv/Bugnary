import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { request } from '../api.js';
import { displayValue } from '../displayValue.js';

function sortDetails(event, groups) {
  const labels = positions => positions.slice(0, 5).map(i => event.target + '[' + i + ']').join(', ') +
    (positions.length > 5 ? ' and ' + (positions.length - 5) + ' more' : '');
  return <>Sort {event.direction}
    {groups?.slice(0, 12).map(({ before, after }) =>
      <span key={after[0]}> · {labels(after)} = {event.value[after[0]]}
        {!before.length ? ' · Source unavailable' : before.length > 1
          ? ' · Equal values cannot be distinguished. Possible sources include ' + labels(before)
          : before[0] === after[0] ? ' · Stayed in place' : ' · Moved from ' + labels(before)}
      </span>)}
    {groups?.length > 12 && ' · Showing 12 of ' + groups.length + ' values'}
  </>;
}

export default function DependencySlice({ selection, events, sessionId, token, expire, index, select, close }) {
  const { step, target, cell } = selection;
  const [slice, setSlice] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const panel = useRef(null);

  useEffect(() => {
    if (!step) return;
    const controller = new AbortController();
    const { signal } = controller;
    const query = '?step=' + step + (cell == null ? '' : '&index=' + cell);
    request('sessions/' + sessionId + '/slice' + query, { token, expire, signal })
      .then(data => {
        if (!signal.aborted) setSlice(data);
      })
      .catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [step, cell, sessionId, token, expire, attempt]);

  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [slice, failed]);

  const outgoing = new Map();
  for (const edge of slice?.edges ?? []) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
  }
  const positions = useMemo(() => new Map(events.map((event, i) => [event.step, i])), [events]);
  return <section className="slice" ref={panel} aria-label="Dependency slice">
    <div className="slice-title">
      <h2>Dependencies for <code>{target}</code>{step && ' at step ' + step}</h2>
      <button aria-label="Close dependencies" onClick={close}><X /></button>
    </div>
    {!step ? <p role="status">No write recorded for this value at or before the selected step.</p>
      : failed ? <p role="alert">Could not load dependencies. <button onClick={() => {
        setFailed(false);
        setAttempt(n => n + 1);
      }}>Retry</button></p>
      : !slice ? <p role="status">Loading dependencies…</p>
      : <>
        {slice.truncated && <p className="truncated">Slice truncated. The depth or size limit was reached.</p>}
        {slice.missing.length > 0 && <p className="truncated">
          Missing dependencies for {Array.from(new Set(slice.missing.map(edge => 'step ' + edge.to))).join(', ')}.
          Only recorded causes are shown.
        </p>}
        <ol>
          {slice.steps.map(n => {
            const position = positions.get(n);
            const event = events[position];
            if (!event) return <li key={n}>Step {n} is missing from the loaded trace.</li>;
            return <li key={n}>
              <button className="slice-item" aria-current={index === position ? 'step' : undefined}
                onClick={() => select(position)}>
                <span>Step {n}</span>{' '}<span>Line {event.line}</span>{' '}
                <code>{event.type === 'sort' ? sortDetails(event, slice.sorts?.[n])
                  : event.type === 'declare' && ['vector', 'string'].includes(event.kind)
                  ? event.target + '.size() = ' + (event.size ?? event.rows)
                  : event.target + ' = ' + displayValue(event.value, event.kind)}</code>{' '}
                {event.operation && <small>{event.operation} · size {event.newSize}</small>}
                <span className="links">
                  {n === step && <small>{event.type === 'sort' ? 'Selected sort' : 'Selected write'}</small>}
                  {outgoing.get(n)?.map(({ kind, to }) =>
                    <small key={kind + to} className={kind}>{kind} <ArrowRight /> Step {to}</small>)}
                </span>
              </button>
            </li>;
          })}
        </ol>
      </>}
  </section>;
}
