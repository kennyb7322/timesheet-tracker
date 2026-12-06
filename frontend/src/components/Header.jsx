import { Logo } from './shared';
import { useTheme } from '../theme';
import { ShareIcon, SunIcon, MoonIcon } from '../icons';

export default function Header({ mode, canSwitch, onSwitch, onShare }) {
  const [theme, setTheme] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <header className="app-header">
      <div className="header-brand">
        <Logo size={34} />
        <div className="header-title">RideshareB<small>{mode === 'driver' ? 'Driver' : 'by You See Solutions'}</small></div>
      </div>
      <div className="header-actions">
        {canSwitch && (
          <button type="button" className="mode-pill" onClick={onSwitch}
            aria-label={mode === 'rider' ? 'Switch to driver mode' : 'Switch to rider mode'}>
            {mode === 'rider' ? 'Drive' : 'Ride'}
          </button>
        )}
        <button type="button" className="icon-btn" onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`}>
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>
        <button type="button" className="icon-btn" onClick={onShare} aria-label="Share RideshareB"><ShareIcon /></button>
      </div>
    </header>
  );
}
