import { CheckIcon } from '../../icons';

export default function Chip({ active, onClick, children, disabled }) {
  return (
    <button type="button" className="chip" aria-pressed={!!active} onClick={onClick} disabled={disabled}>
      {active && <CheckIcon />}{children}
    </button>
  );
}
