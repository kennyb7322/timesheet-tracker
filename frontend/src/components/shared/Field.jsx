import { useId } from 'react';

// Label + control + hint/error. `as` is 'input' (default), 'textarea' or 'select' (children = options).
export default function Field({ label, hint, error, as = 'input', children, className = '', ...props }) {
  const id = useId();
  const descId = `${id}-d`;
  const Tag = as;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <Tag
        id={id}
        className={`input ${className}`}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error || hint ? descId : undefined}
        {...props}
      >
        {children}
      </Tag>
      {(error || hint) && <div id={descId} className={error ? 'error' : 'hint'}>{error || hint}</div>}
    </div>
  );
}
