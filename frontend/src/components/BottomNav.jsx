export default function BottomNav({ tabs, tab, onTab }) {
  return (
    <nav className="bottom-nav" aria-label="Main">
      {tabs.map(({ key, label, Icon }) => (
        <button key={key} type="button" className="nav-item" aria-current={tab === key ? 'page' : undefined} onClick={() => onTab(key)}>
          <Icon /><span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
