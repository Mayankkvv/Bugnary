import { useLayoutEffect } from 'react';
import { displayValue } from '../displayValue.js';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, TriangleAlert } from 'lucide-react';

function details(event) {
  const warning = event.warning ?? (event.type === 'warning' ? event.value : null);
  let value;
  if (event.type === 'sort') {
    const preview = items => '[' + items.slice(0, 6).join(', ') + (items.length > 6 ? ', …' : '') + ']';
    value = event.direction + ' · ' + preview(event.oldValues) + ' → ' + preview(event.value);
    if (new Set(event.value).size < event.value.length)
      value += ' · Equal values cannot be distinguished by original position.';
  } else value = displayValue(event.value, event.kind);
  if (event.type === 'call' && event.args) {
    value = '(' + event.args.map(arg => arg.name + ' = ' + displayValue(arg.value, arg.kind)).join(', ') + ')';
  }
  if (event.type === 'return' && event.value == null) value = 'void';
  if (event.type === 'frame_exit' || event.type === 'scope_exit') value = null;
  return [
    ['Step', event.step], ['Type', event.type], ['Line', event.line],
    ['Target', event.target], ['Value', value], ['Warning', warning],
  ];
}

export default function Timeline({ events, index, select }) {
  const last = events.length - 1;
  const event = events[index];
  useLayoutEffect(() => {
    if (last < 1) return;
    function navigate(e) {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.isComposing ||
          e.target.isContentEditable || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      const key = e.key;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
      e.preventDefault();
      select(current => {
        if (key === 'Home') return 0;
        if (key === 'End') return last;
        return Math.max(0, Math.min(last, current + (key === 'ArrowLeft' ? -1 : 1)));
      });
    }
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [last, select]);

  if (!event) return <p className="notice">No trace events were recorded.</p>;
  return <section className="timeline" aria-label="Trace timeline">
    {events[last].truncated && <p className="notice truncated">
      <TriangleAlert size={17} />Trace truncated. Variable state is shown only up to the last recorded event (step {events[last].step}).
    </p>}
    <div className="transport">
      <div className="controls">
        <button disabled={!index} onClick={() => select(0)}><ChevronsLeft />First</button>
        <button disabled={!index} onClick={() => select(index - 1)}><ChevronLeft />Back</button>
        <button disabled={index === last} onClick={() => select(index + 1)}>Next<ChevronRight /></button>
        <button disabled={index === last} onClick={() => select(last)}>Last<ChevronsRight /></button>
      </div>
      <input aria-label="Trace event" type="range" min="1" max={events.length}
        value={index + 1} disabled={!last} onChange={e => select(e.target.valueAsNumber - 1)} />
      <span>{index + 1} / {events.length}</span>
    </div>
    <dl aria-label="Current event" aria-live="polite">
      {details(event).map(([label, value]) => <div key={label}>
        <dt>{label}</dt>
        <dd className={label === 'Warning' && value ? 'warning' : undefined}>
          {value == null || value === '' ? '—' : String(value)}
        </dd>
      </div>)}
    </dl>
  </section>;
}
