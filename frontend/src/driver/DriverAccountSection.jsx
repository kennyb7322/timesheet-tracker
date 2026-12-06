import VehiclesSection from './VehiclesSection';

// Driver extras on the Account page: vehicles (the hourly rate sits in the profile form above).
export default function DriverAccountSection({ toast }) {
  return <VehiclesSection toast={toast} />;
}
