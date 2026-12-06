import { CheckIcon, CloseIcon } from '../../icons';

// Four milestones from the API (Planned, Authorized, In transit, Delivered/Arrived). Done state uses icon + text, not colour alone.
export default function MilestoneBar({ milestones = [], milestone }) {
  const cancelled = milestone === 'cancelled';
  const lastDone = milestones.reduce((n, m, i) => (m.done ? i : n), -1);
  return (
    <ol className="milestones" aria-label="Progress">
      {milestones.map((m, i) => {
        const current = !cancelled && i === lastDone && lastDone < milestones.length - 1;
        return (
          <li key={m.key} className={`milestone ${m.done ? 'done' : ''} ${current ? 'current' : ''}`} aria-current={current ? 'step' : undefined}>
            <div className="dot">{m.done ? <CheckIcon /> : <span aria-hidden="true">{i + 1}</span>}</div>
            {m.label}
            <span className="sr-only">{m.done ? ' (done)' : ' (not yet)'}</span>
          </li>
        );
      })}
      {cancelled && (
        <li className="milestone cancelled" aria-current="step">
          <div className="dot"><CloseIcon /></div>Cancelled
        </li>
      )}
    </ol>
  );
}
