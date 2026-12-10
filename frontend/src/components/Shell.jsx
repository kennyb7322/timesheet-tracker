import { useState, useEffect, useRef, useCallback } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';
import { useToast } from './shared';
import Header from './Header';
import BottomNav from './BottomNav';
import RiderHome from './RiderHome';
import ActivityPage from './ActivityPage';
import PaymentsPage from './PaymentsPage';
import AccountPage from './AccountPage';
import { DRIVER_TABS } from '../driver';
import { pushLayer, popLayer } from '../nav';
import { CarIcon, ListIcon, WalletIcon, UserIcon } from '../icons';

const RIDER_TABS = [
  { key: 'ride', label: 'Ride', Icon: CarIcon, Page: RiderHome },
  { key: 'trips', label: 'Trips', Icon: ListIcon, Page: ActivityPage },
  { key: 'wallet', label: 'Wallet', Icon: WalletIcon, Page: PaymentsPage },
  { key: 'account', label: 'Account', Icon: UserIcon, Page: AccountPage },
];
const ACCOUNT_TAB = { key: 'account', label: 'Account', Icon: UserIcon, Page: AccountPage };

export default function Shell() {
  const { user, intent, clearIntent } = useAuth();
  const toast = useToast();
  const canDrive = user.role === 'driver' || user.role === 'both';
  const canRide = user.role === 'rider' || user.role === 'both';
  const [mode, setMode] = useState(() => (canDrive && (!canRide || intent.as === 'driver') ? 'driver' : 'rider'));
  const driverTabs = [...DRIVER_TABS, ACCOUNT_TAB];
  const tabs = mode === 'driver' ? driverTabs : RIDER_TABS;
  const [tab, setTab] = useState(tabs[0].key);
  const [focusRide, setFocusRide] = useState(null);
  const mainRef = useRef(null);

  // Back from any tab but the first returns to the first tab; the first tab is the way out of the app.
  const firstKey = useRef(tabs[0].key);
  useEffect(() => { firstKey.current = tabs[0].key; });
  const tabLayer = useRef(0);
  const dropTabLayer = useCallback(() => { const id = tabLayer.current; tabLayer.current = 0; popLayer(id); }, []);
  const selectTab = useCallback((key) => {
    setTab(key);
    if (mainRef.current) mainRef.current.scrollTop = 0;
    if (key === firstKey.current) dropTabLayer();
    else if (!tabLayer.current) tabLayer.current = pushLayer(() => { tabLayer.current = 0; setTab(firstKey.current); });
  }, [dropTabLayer]);
  const switchMode = () => {
    const next = mode === 'rider' ? 'driver' : 'rider';
    dropTabLayer();
    setMode(next);
    setTab((next === 'driver' ? driverTabs : RIDER_TABS)[0].key);
  };
  const openRide = useCallback((id) => { dropTabLayer(); setMode('rider'); setFocusRide(id); setTab('ride'); }, [dropTabLayer, setMode, setFocusRide, setTab]);

  // Stripe return links: confirm once, then open the ride. Handled once per page load.
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    if (intent.paid) {
      handled.current = true;
      const id = intent.paid;
      (intent.sessionId
        ? api.confirmPay(id, { session_id: intent.sessionId })
        : Promise.reject(new Error('Missing payment session')))
        .then(() => toast('Payment confirmed. Thank you!', 'success'))
        .catch((e) => toast(e.message, 'error'))
        .finally(() => { clearIntent(['paid', 'sessionId']); openRide(id); });
    } else if (intent.payCancelled) {
      handled.current = true;
      toast('Payment cancelled. You can pay again from your trip.', 'info');
      openRide(intent.payCancelled);
      clearIntent(['payCancelled']);
    }
  }, [intent, clearIntent, openRide, toast]);

  const share = async () => {
    const url = window.location.origin;
    try {
      if (navigator.share) await navigator.share({ title: 'RideshareB', text: 'Ride. Hire by the hour. Hand off deliveries.', url });
      else { await navigator.clipboard.writeText(url); toast('Link copied', 'info'); }
    } catch { /* cancelled */ }
  };

  const Page = (tabs.find((t) => t.key === tab) || tabs[0]).Page;
  // The Ride tab stays mounted (hidden) in rider mode so a half-filled booking survives a trip to Wallet or Trips.
  const onRideTab = mode === 'rider' && tab === 'ride';
  const pageProps = {
    toast, mode, openRide, goTab: selectTab, focusRide, clearFocus: () => setFocusRide(null), intent, clearIntent,
  };

  return (
    <>
      <Header mode={mode} canSwitch={canRide && canDrive} onSwitch={switchMode} onShare={share} />
      <main className="app-main" ref={mainRef} id="main">
        {mode === 'rider' && <div hidden={!onRideTab}><RiderHome {...pageProps} /></div>}
        {!onRideTab && <Page {...pageProps} />}
      </main>
      <BottomNav tabs={tabs} tab={tab} onTab={selectTab} />
    </>
  );
}
