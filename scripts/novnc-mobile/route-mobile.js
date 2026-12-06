/* Runs before noVNC's modules and does not depend on a cached WebUI link. */
(function () {
  var params = new URLSearchParams(location.search);
  var explicitMobile = location.hash === '#hermes-mobile';
  var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024);
  if (!explicitMobile && (!mobile || params.get('hermes_original') === '1')) return;
  if (!explicitMobile) {
    // noVNC also accepts credentials/settings in the fragment.
    new URLSearchParams(location.hash.slice(1)).forEach(function (value, key) {
      if (!params.has(key)) params.set(key, value);
    });
  }
  params.delete('hermes_original');
  location.replace('hermes-mobile.html?' + params.toString());
})();
