import { useHealth } from '../../health';

// Small corner ribbon, shown on every screen when /api/health reports demo=true.
export default function DemoRibbon() {
  const { demo } = useHealth();
  if (!demo) return null;
  return <div className="demo-ribbon" role="img" aria-label="Demo - no money moves">Demo</div>;
}
