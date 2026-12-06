// Applies the saved theme before first paint (external file: the CSP has no inline scripts).
(function () {
  var t = 'dark';
  try { var v = localStorage.getItem('rb_theme'); if (v === 'light' || v === 'dark') t = v; } catch { /* storage unavailable */ }
  document.documentElement.setAttribute('data-theme', t);
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', t === 'light' ? '#F1F5FA' : '#0A0E14');
})();
