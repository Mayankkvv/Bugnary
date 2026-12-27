import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export function Value({ variable, index }) {
  const read = variable.reads.has(index);
  const written = variable.writes.has(index);
  const label = read && written ? 'Read and written' : read ? 'Read' : written ? 'Written' : undefined;
  return <span className="cell-value" data-access={label} title={label}>
    {String(variable.values.get(index) ?? '?')}
    {label && <span className="sr-only"> {label}</span>}
  </span>;
}

// Keep the DOM bounded even for a large, mostly unknown array.
const pageSize = 12;

export default function ArrayView({ variable }) {
  const { size, name, reads, writes } = variable;
  const accessed = [...new Set([...writes, ...reads])].filter(i => i >= 0 && i < size);
  const focus = accessed[0] ?? 0;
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
          <Value variable={variable} index={i} />
        </div>;
      })}
    </div>
  </>;
}
