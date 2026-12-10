/* Hermes 串流皮肤 · 黑边填充
   串流画面按原始比例居中，两侧/上下留出的 letterbox 区域原本是纯黑。
   这里把该区域换成「画面最外侧边缘色的延展」：只取画面边缘一条窄带的颜色，
   沿该方向拉伸铺满黑边。颜色与画面边缘同源，交界处无缝；又因为只取边缘像素，
   不会把桌面左侧的图标列糊成一片残影。

   画面层（#videoCanvas，z-index:2）与输入层（#overlayInput，z-index:3）
   的层级、几何都不改动，鼠标映射不受影响。 */
(function () {
  'use strict';
  if (window.__hermesFillInstalled) return;
  window.__hermesFillInstalled = true;

  var BG_ID = 'hermes-fill-bg';
  var PERIOD_MS = 400;
  // 背景画布按容器尺寸的 1/4 绘制，再由 CSS 放大；纯色渐变不需要更高精度
  var K = 0.25;
  // 取画面边缘多宽的一条带来算延展色（占画面边长的比例）
  var EDGE = 0.02;

  var stripV = document.createElement('canvas'); // 1px 宽的竖条
  var stripH = document.createElement('canvas'); // 1px 高的横条
  var avgCv = document.createElement('canvas');
  avgCv.width = 1;
  avgCv.height = 1;
  var avgCtx = avgCv.getContext('2d', { willReadFrequently: true });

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
    var cr = c.getBoundingClientRect();
    if (!sw || !sh || cr.width < 2 || cr.height < 2) return;

    // 画面在容器里实际占的矩形（Selkies 用内联 style 做 contain 居中）
    var sr = src.getBoundingClientRect();
    var left = Math.max(0, sr.left - cr.left);
    var right = Math.max(0, cr.right - sr.right);
    var top = Math.max(0, sr.top - cr.top);
    var bottom = Math.max(0, cr.bottom - sr.bottom);
    if (left < 1 && right < 1 && top < 1 && bottom < 1) return; // 没有黑边，不用画

    var bg = ensureBg(c);
    var ctx = bg.getContext('2d', { alpha: false });
    if (!ctx) return;

    var bw = Math.max(8, Math.round(cr.width * K));
    var bh = Math.max(8, Math.round(cr.height * K));
    if (bg.width !== bw || bg.height !== bh) {
      bg.width = bw;
      bg.height = bh;
    }
    ctx.imageSmoothingEnabled = true;

    // 底色：整幅画面缩成 1x1 的平均色，避免任何缝隙露出容器的深色底
    try {
      avgCtx.drawImage(src, 0, 0, 1, 1);
      var px = avgCtx.getImageData(0, 0, 1, 1).data;
      ctx.fillStyle = 'rgb(' + px[0] + ',' + px[1] + ',' + px[2] + ')';
    } catch (e) {
      ctx.fillStyle = '#0a0f18';
    }
    ctx.fillRect(0, 0, bw, bh);

    var ew = Math.max(1, Math.round(sw * EDGE));
    var eh = Math.max(1, Math.round(sh * EDGE));

    try {
      if (left >= 1) {
        stripV.width = 1;
        stripV.height = bh;
        stripV.getContext('2d').drawImage(src, 0, 0, ew, sh, 0, 0, 1, bh);
        ctx.drawImage(stripV, 0, 0, 1, bh, 0, 0, Math.ceil(left * K), bh);
      }
      if (right >= 1) {
        stripV.width = 1;
        stripV.height = bh;
        stripV.getContext('2d').drawImage(src, sw - ew, 0, ew, sh, 0, 0, 1, bh);
        ctx.drawImage(stripV, 0, 0, 1, bh, bw - Math.ceil(right * K), 0, Math.ceil(right * K), bh);
      }
      if (top >= 1) {
        stripH.width = bw;
        stripH.height = 1;
        stripH.getContext('2d').drawImage(src, 0, 0, sw, eh, 0, 0, bw, 1);
        ctx.drawImage(stripH, 0, 0, bw, 1, 0, 0, bw, Math.ceil(top * K));
      }
      if (bottom >= 1) {
        stripH.width = bw;
        stripH.height = 1;
        stripH.getContext('2d').drawImage(src, 0, sh - eh, sw, eh, 0, 0, bw, 1);
        ctx.drawImage(stripH, 0, 0, bw, 1, 0, bh - Math.ceil(bottom * K), bw, Math.ceil(bottom * K));
      }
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
