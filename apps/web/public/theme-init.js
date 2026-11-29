// Applies the saved theme before first paint (kept external for a strict CSP).
try {
  var t = localStorage.getItem('echostake-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
