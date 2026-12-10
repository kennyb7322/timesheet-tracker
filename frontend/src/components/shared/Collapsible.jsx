import { useState } from 'react';
import { ChevronIcon } from '../../icons';

// A card section that starts closed (or open, with `open`, on first render only) and shows a one-line summary of its current choice.
// Native <details>: keyboard and screen reader friendly, and the person's own open/close is never overwritten.
export default function Collapsible({ title, summary, children, open = false, id }) {
  const [initial] = useState(open);
  return (
    <details className="card collapse" open={initial || undefined} id={id}>
      <summary>
        <span className="card-title">{title}</span>
        <span className="collapse-sum">{summary}</span>
        <ChevronIcon className="collapse-chev" aria-hidden="true" />
      </summary>
      <div className="collapse-body">{children}</div>
    </details>
  );
}
