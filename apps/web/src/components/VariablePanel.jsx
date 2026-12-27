import { variableState } from '../variableState.js';
import ArrayView, { Value } from './ArrayView.jsx';

export default function VariablePanel({ events, index }) {
  const { variables, incomplete } = variableState(events, index);
  return <section className="variables" aria-label="Variables">
    <div className="variable-title">
      <h2>Variables</h2>
      <span data-access="Read">Read</span>
      <span data-access="Written">Written</span>
    </div>
    {incomplete && <p>Some declaration details are missing. Run the code again with the updated tracer.</p>}
    {!variables.length && !incomplete && <p>No variables recorded yet.</p>}
    {variables.map(variable => {
      const sequence = variable.size != null;
      return <div className="variable" key={variable.key}>
        <div className="variable-name">
          <code>{variable.name}</code>
          <small title="Frame : declaration">Line {variable.line} · {variable.key}</small>
          {sequence ? <small>{variable.kind} [{variable.size}]</small> : <Value variable={variable} />}
        </div>
        {sequence && <ArrayView key={index} variable={variable} />}
      </div>;
    })}
  </section>;
}
