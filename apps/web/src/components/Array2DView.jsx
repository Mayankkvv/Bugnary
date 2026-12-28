import { useState } from 'react';
import { cellKey } from '../variableState.js';
import { Value } from './ArrayView.jsx';

const height = 36;

// Leave a small buffer on either side while scrolling a sparse table.
function visible(count, offset, stride, span) {
  const start = Math.max(0, Math.floor(offset / stride) - 1);
  const end = Math.min(count, Math.ceil((offset + span) / stride) + 1);
  return Array.from({ length: end - start }, (_, n) => start + n);
}

export default function Array2DView({ variable, inspect }) {
  const { name, rows, columns, values } = variable;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  if (!rows || !columns) return <span className="empty-sequence">Empty</span>;

  // Fit signed integers without wrapping or hiding digits.
  let digits = String(columns - 1).length;
  for (const value of values.values()) digits = Math.max(digits, String(value).length);
  const width = Math.max(54, digits * 10 + 16);
  const gutter = Math.max(42, String(rows - 1).length * 9 + 12);
  const cols = visible(columns, offset.x, width, 720);
  const lines = visible(rows, offset.y, height, 216);
  const layout = { width: gutter + columns * width, height: (rows + 1) * height,
    '--gutter': gutter + 'px', '--cell-width': width + 'px', '--stride': height + 'px' };

  return <div className="matrix" onScroll={({ currentTarget }) =>
    setOffset({ x: currentTarget.scrollLeft, y: currentTarget.scrollTop })}>
    <div role="table" aria-label={name} aria-rowcount={rows + 1} aria-colcount={columns + 1} style={layout}>
      <div role="row" aria-rowindex={1}>
        <div role="columnheader" aria-label="Row and column">r / c</div>
        {cols.map(c => <div role="columnheader" key={c} aria-colindex={c + 2}
          style={{ left: gutter + c * width }}>{c}</div>)}
      </div>
      {lines.map(row => <div role="row" key={row} aria-rowindex={row + 2}
        style={{ top: (row + 1) * height }}>
        <div role="rowheader">{row}</div>
        {cols.map(column => <div role="cell" key={column} aria-colindex={column + 2}
          style={{ left: gutter + column * width }}>
          <Value variable={variable} index={cellKey({ row, column })} inspect={inspect} />
        </div>)}
      </div>)}
    </div>
  </div>;
}
