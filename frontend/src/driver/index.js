// Driver mode: the tabs shown in the bottom navigation (the Account tab is added by the shell).
import DriverDashboard from './DriverDashboard';
import DriverEarnings from './DriverEarnings';
import FuelPage from './FuelPage';
import { SteeringIcon, WalletIcon, FuelIcon } from '../icons';

export const DRIVER_TABS = [
  { key: 'drive', label: 'Drive', Icon: SteeringIcon, Page: DriverDashboard },
  { key: 'earnings', label: 'Earnings', Icon: WalletIcon, Page: DriverEarnings },
  { key: 'fuel', label: 'Fuel', Icon: FuelIcon, Page: FuelPage },
];
export { default as DriverAccountSection } from './DriverAccountSection';
