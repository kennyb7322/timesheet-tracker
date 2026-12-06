import { initial } from '../../format';

const lum = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 0.3;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// Initial on a coloured disc; the ink colour is chosen for readable contrast on any avatar colour.
export default function Avatar({ name, color = '#5B8DEF', size = 42 }) {
  const L = lum(color);
  const dark = (L + 0.05) / 0.056 >= 1.05 / (L + 0.05);
  return (
    <span className="avatar" aria-hidden="true"
      style={{ background: color, color: dark ? '#04130e' : '#ffffff', width: size, height: size, fontSize: size * 0.46 }}>
      {initial(name)}
    </span>
  );
}
