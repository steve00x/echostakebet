// Applies the saved theme before first paint (kept external for a strict CSP).
// "auto" follows the phone's light / dark setting; dark is the default.
try {
  var t = localStorage.getItem('echostake-theme');
  if (t && t.charAt(0) === '"') t = JSON.parse(t);
  if (t === 'auto') t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
