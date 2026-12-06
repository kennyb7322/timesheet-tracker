// Single-choice control built from toggle buttons.
export default function Segmented({ options, value, onChange, label }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(({ value: v, label: text, Icon, disabled }) => (
        <button key={v} type="button" aria-pressed={value === v} disabled={disabled} onClick={() => onChange(v)}>
          {Icon && <Icon />}{text}
        </button>
      ))}
    </div>
  );
}
