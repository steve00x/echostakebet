// Decides whether to show the opening screen (kept as a file: the site's
// security policy blocks inline scripts). Installed app: every launch.
// Website: once per visit. Skipped for automated test browsers.
(function () {
  try {
    var app = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
    // The app reloading itself for a new version is not a launch: no opening screen.
    var selfReload = Date.now() - Number(sessionStorage.getItem('es.reloaded') || 0) < 30000;
    if (!navigator.webdriver && !selfReload && (app || !sessionStorage.getItem('es.splash'))) {
      document.documentElement.classList.add('splash-on');
      sessionStorage.setItem('es.splash', '1');
    }
  } catch (e) {
    /* storage blocked: no opening screen */
  }
})();
