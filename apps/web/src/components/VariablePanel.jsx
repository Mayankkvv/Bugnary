import { variableState } from '../variableState.js';
import ArrayView, { Value } from './ArrayView.jsx';
import Array2DView from './Array2DView.jsx';

export default function VariablePanel({ events, index, inspect }) {
  const { variables, incomplete } = variableState(events, index);
  return <section className="variables" aria-label="Variables">
    <div className="variable-title">
      <h2>Variables</h2>
      <span data-access="Read">Read</span>
      <span data-access="Written">Written</span>
    </div>
    {variables.length > 0 && <p>Select a value to see what produced it.</p>}
    {incomplete && <p>Some declaration details are missing. Run the code again with the updated tracer.</p>}
    {!variables.length && !incomplete && <p>No variables recorded yet.</p>}
    {variables.map(variable => {
      const matrix = variable.rows != null;
      const sequence = variable.size != null && !matrix;
      return <div className="variable" key={variable.key}>
        <div className="variable-name">
          <code>{variable.name}</code>
          <small title="Frame : declaration">Line {variable.line} · {variable.key}</small>
          {matrix ? <small>{variable.kind} · {variable.rows} × {variable.columns}</small>
            : sequence ? <small data-access={variable.sizeWritten
              ? (variable.sizeRead ? 'Read and written' : 'Written')
              : variable.sizeRead ? 'Read' : undefined}>{variable.kind} [{variable.size}]</small>
              : <Value variable={variable} inspect={inspect} />}
        </div>
        {sequence && <ArrayView key={index} variable={variable} inspect={inspect} />}
        {variable.kind === 'string' && <small>␠ space · \n newline · \t tab · \0 null byte</small>}
        {matrix && <Array2DView variable={variable} inspect={inspect} />}
      </div>;
    })}
  </section>;
}
