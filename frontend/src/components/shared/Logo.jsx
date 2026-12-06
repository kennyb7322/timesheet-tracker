import { useId } from 'react';

// RB mark: rounded tile with a route line ending in a pin.
export default function Logo({ size = 38 }) {
  const gid = useId();
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="RideshareB logo">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#16E0A3" />
          <stop offset="1" stopColor="#0FB587" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${gid})`} />
      <path d="M18 46V18h13a8 8 0 0 1 0 16H18m12 0h4a7 7 0 0 1 0 14H18" fill="none" stroke="#04130E" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
