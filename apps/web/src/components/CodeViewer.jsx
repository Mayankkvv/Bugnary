import { memo, useEffect, useRef } from 'react';

export default memo(function CodeViewer({ code, line }) {
  const current = useRef(null);
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [code, line]);

  return <pre className="source" aria-label="Submitted code">
    {code.split(/\r\n?|\n/).map((text, i) => {
      const selected = line === i + 1;
      return <span key={i} ref={selected ? current : null} aria-current={selected ? 'step' : undefined}>
        <b aria-hidden="true">{i + 1}</b><code>{text}</code>
      </span>;
    })}
  </pre>;
});
