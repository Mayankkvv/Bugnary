import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { displayValue } from '../displayValue.js';

export function Value({ variable, index, inspect }) {
  const read = variable.reads.has(index);
  const written = variable.writes.has(index);
  const label = read && written ? 'Read and written' : read ? 'Read' : written ? 'Written' : undefined;
  const suffix = variable.rows != null ? index : index == null ? '' : '[' + index + ']';
  const target = variable.name + suffix;
  const step = variable.lastWrites.get(index);
  const value = displayValue(variable.values.get(index), variable.kind === 'string' ? 'char' : variable.kind);
  return <button type="button" className="cell-value" data-access={label} title={label}
    aria-label={'Explain ' + target + ' at line ' + variable.line + ', value ' + value}
    onClick={() => inspect({ target, step, cell: step && step === variable.lastSort ? index : undefined })}>
    {value}
    {label && <span className="sr-only"> {label}</span>}
  </button>;
}

// Keep the DOM bounded even for a large, mostly unknown array.
const pageSize = 12;

export default function ArrayView({ variable, inspect }) {
  const { size, name, reads, writes } = variable;
  const accessed = variable.sort ? [] : [...new Set([...writes, ...reads])].filter(i => i >= 0 && i < size);
  const focus = accessed[0] ?? (variable.sizeWritten && size ? size - 1 : 0);
  const [page, setPage] = useState(() => Math.floor(focus / pageSize));
  const first = page * pageSize;
  const end = Math.min(first + pageSize, size);
  if (!size) return <span className="empty-sequence">Empty</span>;
  return <>
    {size > pageSize && <div className="array-pages">
      {accessed.filter(i => i < first || i >= end).map(i =>
        <button key={i} onClick={() => setPage(Math.floor(i / pageSize))}>
          {writes.has(i) ? 'Written' : 'Read'} [{i}]
        </button>)}
      <button aria-label={'Previous indices of ' + name} disabled={!first}
        onClick={() => setPage(page - 1)}><ChevronLeft /></button>
      <span>{first}–{end - 1} of {size}</span>
      <button aria-label={'More indices of ' + name} disabled={end === size}
        onClick={() => setPage(page + 1)}><ChevronRight /></button>
    </div>}
    <div className="cells">
      {Array.from({ length: end - first }, (_, offset) => {
        const i = first + offset;
        return <div key={i} aria-label={name + '[' + i + ']'}>
          <small>[{i}]</small>
          {variable.sort && <small>was {variable.sort.oldValues[i]}</small>}
          <Value variable={variable} index={i} inspect={inspect} />
        </div>;
      })}
    </div>
  </>;
}
