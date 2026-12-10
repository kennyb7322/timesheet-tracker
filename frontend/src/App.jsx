import { useEffect, useState } from 'react';
import { HealthProvider } from './health';
import { AuthProvider, useAuth } from './auth';
import { ToastProvider, Frame, PageLoader } from './components/shared';
import AuthPage from './components/AuthPage';
import OfflineScreen from './components/OfflineScreen';
import Shell from './components/Shell';
import TrackPage from './track/TrackPage';

function trackToken() {
  const t = new URLSearchParams(window.location.search).get('track');
  return t && /^[0-9a-f]{16}$/i.test(t) ? t.toLowerCase() : (t ? t.slice(0, 64) : null);
}

function Gate() {
  const { user, loading, offlineSession } = useAuth();
  if (loading) return <main className="app-main"><PageLoader label="Starting RideshareB" /></main>;
  if (!user && offlineSession) return <OfflineScreen />;
  return user ? <Shell /> : <AuthPage />;
}

export default function App() {
  const [track] = useState(trackToken);
  // Keep the document title in step with the screen for screen readers.
  useEffect(() => { document.title = track ? 'Track your delivery - RideshareB' : 'RideshareB - Ride. Hire by the hour. Hand off deliveries.'; }, [track]);
  return (
    <HealthProvider>
      <ToastProvider>
        <Frame>
          {track ? <TrackPage token={track} /> : <AuthProvider><Gate /></AuthProvider>}
        </Frame>
      </ToastProvider>
    </HealthProvider>
  );
}
