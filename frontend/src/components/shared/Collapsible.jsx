import { ChevronIcon } from '../../icons';

// A card section that starts closed and shows a one-line summary of its current choice (native <details>: keyboard and screen reader friendly).
export default function Collapsible({ title, summary, children, open = false, id }) {
  return (
    <details className="card collapse" open={open || undefined} id={id}>
      <summary>
        <span className="card-title">{title}</span>
        <span className="collapse-sum">{summary}</span>
        <ChevronIcon className="collapse-chev" aria-hidden="true" />
      </summary>
      <div className="collapse-body">{children}</div>
    </details>
  );
}
