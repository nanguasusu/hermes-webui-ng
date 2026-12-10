/* Hermes 串流皮肤 · 黑边填充
   在 .video-container 里垫一张小尺寸 canvas，定时把串流画面按 cover
   缩放绘制进去，再由 CSS 模糊放大铺满整个容器。
   只读取画面像素，不改画面元素的位置、尺寸和层级。 */
(function () {
  'use strict';
  if (window.__hermesFillInstalled) return;
  window.__hermesFillInstalled = true;

  var BG_ID = 'hermes-fill-bg';
  var PERIOD_MS = 400;

  function container() {
    return document.querySelector('.video-container');
  }

  function ensureBg(c) {
    var el = document.getElementById(BG_ID);
    if (el && el.parentElement === c) return el;
    if (el && el.parentElement) el.parentElement.removeChild(el);
    el = document.createElement('canvas');
    el.id = BG_ID;
    el.setAttribute('aria-hidden', 'true');
    c.insertBefore(el, c.firstChild);
    return el;
  }

  function source() {
    var v = document.getElementById('videoStream');
    if (v && v.videoWidth > 0 && v.videoHeight > 0) return v;
    var c = document.getElementById('videoCanvas');
    if (c && c.width > 0 && c.height > 0) return c;
    return null;
  }

  function paint() {
    if (document.hidden) return;
    var c = container();
    if (!c) return;
    var src = source();
    if (!src) return;
    var sw = src.videoWidth || src.width;
    var sh = src.videoHeight || src.height;
    var cw = c.clientWidth;
    var ch = c.clientHeight;
    if (!sw || !sh || cw < 2 || ch < 2) return;

    var bg = ensureBg(c);
    var ctx = bg.getContext('2d', { alpha: false });
    if (!ctx) return;

    // 模糊之后看不出细节，按容器尺寸的 1/8 绘制，开销可忽略
    var bw = Math.max(24, Math.round(cw / 8));
    var bh = Math.max(14, Math.round(ch / 8));
    if (bg.width !== bw || bg.height !== bh) {
      bg.width = bw;
      bg.height = bh;
    }

    var s = Math.max(bw / sw, bh / sh);
    var dw = sw * s;
    var dh = sh * s;
    try {
      ctx.drawImage(src, (bw - dw) / 2, (bh - dh) / 2, dw, dh);
    } catch (e) {
      // 源画布暂时不可读时保留上一帧，不影响串流本身
    }
  }

  var timer = null;
  function start() {
    if (timer === null) timer = setInterval(paint, PERIOD_MS);
    paint();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
