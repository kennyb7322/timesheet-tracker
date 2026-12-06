export default function Spinner({ label = 'Loading' }) {
  return <span className="spinner" role="status" aria-label={label} />;
}
export const PageLoader = ({ label }) => <div className="center-load"><Spinner label={label} /></div>;
