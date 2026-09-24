/* PWA helpers — include before page scripts */
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function (err) {
        console.warn('SW register failed', err);
      });
    });
  }

  // iOS standalone detection
  if (window.navigator.standalone === false) {
    document.documentElement.classList.add('pwa-not-installed');
  }
})();
