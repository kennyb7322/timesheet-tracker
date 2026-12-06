import { PackageIcon, CameraIcon, LockIcon } from '../icons';
import { formatMoney } from '../format';


// Single-choice card list for sizes. `fees` shows the surcharge on each card.
export function SizePicker({ options, value, onChange, label, fees = true }) {
  return (
    <div className="tier-row" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" className="tier-opt" aria-pressed={value === o.key} onClick={() => onChange(o.key)}>
          <span className="tier-ico"><PackageIcon /></span>
          <span><span className="tier-name">{o.name}</span><br /><span className="tier-desc">{o.desc}</span></span>
          {fees && <span className="tier-price">{o.fee ? `+${formatMoney(o.fee)}` : 'No fee'}</span>}
        </button>
      ))}
    </div>
  );
}

// "Leave with the recipient (PIN)" or "Leave at the door (photo)".
export function LeaveWithPicker({ value, onChange }) {
  const opts = [
    { key: 'recipient', name: 'Hand to the recipient', desc: 'They give the driver a delivery PIN', Icon: LockIcon },
    { key: 'door', name: 'Leave at the door', desc: 'No PIN. The driver takes a proof photo', Icon: CameraIcon },
  ];
  return (
    <div className="tier-row" role="group" aria-label="Leave the delivery">
      {opts.map(({ key, name, desc, Icon }) => (
        <button key={key} type="button" className="tier-opt" aria-pressed={value === key} onClick={() => onChange(key)}>
          <span className="tier-ico"><Icon /></span>
          <span><span className="tier-name">{name}</span><br /><span className="tier-desc">{desc}</span></span>
        </button>
      ))}
    </div>
  );
}

