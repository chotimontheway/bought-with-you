// Applies the saved theme before the first paint so the page never flashes the wrong colours.
(function () {
  let t = null;
  try { t = localStorage.getItem('bwy-theme'); } catch { /* storage blocked: follow the system setting */ }
  const root = document.documentElement;
  if (t === 'dark' || t === 'light') root.dataset.theme = t;
  const dark = t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  root.classList.toggle('is-dark', dark);
})();
