import { useId } from 'react';
import { Segmented } from '../shared';
import { scheduleBounds, defaultSchedule, validateSchedule } from './schedule';

// "Now" or "Later" with a date and time. value is '' for now, else a local datetime string.
export default function SchedulePicker({ value, onChange }) {
  const id = useId();
  const later = value !== '';
  const error = later ? validateSchedule(value) : '';
  const { min, max } = scheduleBounds();
  return (
    <div>
      <Segmented label="When" value={later ? 'later' : 'now'}
        onChange={(v) => onChange(v === 'now' ? '' : defaultSchedule())}
        options={[{ value: 'now', label: 'Now' }, { value: 'later', label: 'Schedule for later' }]} />
      {later && (
        <div className="field">
          <label htmlFor={id}>Pickup date and time</label>
          <input id={id} type="datetime-local" className="input" value={value} min={min} max={max}
            aria-invalid={error ? 'true' : undefined} aria-describedby={`${id}-d`}
            onChange={(e) => onChange(e.target.value)} />
          <div id={`${id}-d`} className={error ? 'error' : 'hint'} role={error ? 'alert' : undefined}>
            {error || 'Between 15 minutes and 30 days from now. Unaccepted requests are cancelled 30 minutes after the pickup time.'}
          </div>
        </div>
      )}
    </div>
  );
}
