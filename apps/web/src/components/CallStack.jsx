import { Layers } from 'lucide-react';
import { signature } from '../callState.js';

export default function CallStack({ state, select }) {
  return <section className="call-stack" aria-label="Call stack">
    <h2><Layers /> Call stack <small>{state.stack.length} active</small></h2>
    <ol key={state.current}>
      {state.stack.map(node => <li key={node.frame}>
        <button type="button" aria-current={node.frame === state.current ? 'step' : undefined}
          onClick={() => select(node.start)} title={'Jump to step ' + node.step}>
          <span>#{node.frame}</span>
          <code>{signature(node, true)}</code>
          <small>{node.unfinished && 'Unfinished · '}Line {node.line}</small>
        </button>
      </li>)}
    </ol>
  </section>;
}
