import { useLayoutEffect, useRef } from 'react';
import { hierarchy, tree } from 'd3-hierarchy';
import { linkVertical } from 'd3-shape';
import { Network } from 'lucide-react';
import { nodeLimit, signature } from '../callState.js';

const rowHeight = 84;
const edge = linkVertical().x(d => d.x).y(d => d.y);

function caption(node, current) {
  if (node.result !== undefined) return 'Return ' + (node.result ?? 'void');
  if (node.unfinished) return 'Unfinished';
  return current ? 'Current' : 'Waiting';
}

export default function RecursionTree({ state, select }) {
  const viewport = useRef(null);
  const root = hierarchy(state.main);
  const nodes = root.descendants();
  // Keep long decimal arguments and results readable without rounding them.
  const chars = Math.max(15, ...nodes.map(({ data }) => {
    const name = signature(data);
    const result = caption(data, false);
    return /\d{13,}/.test(name + ' ' + result) ? Math.max(name.length, result.length + 5) : 0;
  }));
  const half = chars === 15 ? 68 : Math.min(320, chars * 4 + 16);
  tree().nodeSize([half * 2 + 16, rowHeight]).separation(() => 1)(root);
  const xs = nodes.map(n => n.x);
  const left = Math.min(...xs) - half - 16;
  const width = Math.max(...xs) + half + 16 - left;
  const height = root.height * rowHeight + 86;
  const focus = nodes.find(n => n.data.frame === state.current);

  // Move only the diagram's scrollbars. Leave the page and timeline in place.
  useLayoutEffect(() => {
    const el = viewport.current;
    el.scrollLeft = focus.x - left - el.clientWidth / 2;
    el.scrollTop = focus.y - 2 * rowHeight;
  }, [state.current, focus.x, focus.y, left]);

  return <section className="call-tree" aria-label="Recursion tree">
    <h2><Network /> Recursion tree <small>{state.count} {state.count === 1 ? 'call' : 'calls'}</small></h2>
    {state.hidden > 0 && <p className="truncated">Tree truncated to {nodeLimit} nodes.
      {' '}{state.hidden} {state.hidden === 1 ? 'call' : 'calls'} hidden. The active path is included.</p>}
    <div className="tree-viewport" ref={viewport}>
      <svg width={width} height={height} viewBox={[left, -43, width, height].join(' ')}
        aria-label="Calls in execution order">
        {root.links().map(link => <path key={link.target.data.frame} d={edge(link)}
          className={link.target.data.active ? 'live-link' : undefined} />)}
        {nodes.map(({ data: node, x, y }) => {
          const current = node.frame === state.current;
          const name = signature(node);
          const detail = caption(node, current);
          const label = name + ', frame ' + node.frame + ', ' + detail + ', step ' + node.step;
          return <g key={node.frame} transform={'translate(' + x + ',' + y + ')'}
            role="button" tabIndex={0} aria-label={label} aria-current={current ? 'step' : undefined}
            className={node.unfinished ? 'unfinished' : node.active ? 'live' : undefined}
            onClick={() => select(node.start)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                select(node.start);
              }
            }}>
            <title>{label}</title>
            <rect x={-half} y="-27" width={2 * half} height="54" rx="9" />
            <text x={12 - half} y="-6">{name.length > Math.min(chars, 76) ? name.slice(0, Math.min(chars, 76) - 1) + '…' : name}</text>
            <text x={12 - half} y="15" className="node-status">
              {detail.length > 12 && half === 68 ? '↳ ' + node.result : detail}
            </text>
            <text x={half - 12} y="15" textAnchor="end" className="node-id">#{node.frame}</text>
          </g>;
        })}
      </svg>
    </div>
  </section>;
}
