import DemoRibbon from './DemoRibbon';
import OfflineBanner from './OfflineBanner';

// Phone-width frame (full viewport below 600px, centred 430px frame on desktop) holding every screen.
export default function Frame({ children }) {
  return (
    <div className="frame">
      <DemoRibbon />
      <OfflineBanner />
      {children}
    </div>
  );
}
