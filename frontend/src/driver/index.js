// Driver mode seam. The driver part replaces the pages behind these tabs (Drive, Earnings, Fuel) and the account section.
import DriverDashboard from './DriverDashboard';
import DriverEarnings from './DriverEarnings';
import { SteeringIcon, WalletIcon } from '../icons';

export const DRIVER_TABS = [
  { key: 'drive', label: 'Drive', Icon: SteeringIcon, Page: DriverDashboard },
  { key: 'earnings', label: 'Earnings', Icon: WalletIcon, Page: DriverEarnings },
];
export { default as DriverAccountSection } from './DriverAccountSection';
