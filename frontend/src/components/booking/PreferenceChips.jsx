import { Chip } from '../shared';
import { prefGroupsForKind, togglePref } from '../../prefs';

// Preference chips grouped by the server catalogue. Exclusive groups behave like radio buttons.
export default function PreferenceChips({ kind = 'ride', selected, onChange }) {
  return (
    <div>
      {prefGroupsForKind(kind).map((g) => (
        <div className="chip-group" key={g.id} role="group" aria-label={g.title}>
          <div className="chip-group-title">{g.title}</div>
          <div className="chip-grid">
            {g.items.map(([key, label]) => (
              <Chip key={key} active={selected.includes(key)} onClick={() => onChange(togglePref(selected, key, kind))}>{label}</Chip>
            ))}
          </div>
        </div>
      ))}
      <p className="muted small">Preferences are requests, not guarantees. Your driver sees them before pickup.</p>
    </div>
  );
}
