/* Hermes 串流皮肤 · 黑边填充（米色 + 手绘小元素）
   串流画面按原始比例居中，两侧/上下留出的 letterbox 区域原本是纯黑。
   这里把它换成米色底 + 手绘感的小装饰（星星、爱心、月亮、橘子、点点）。

   装饰是静态的、与串流画面无关：只在容器尺寸或黑边几何变化时重画一次，
   不读画面像素，也不碰画面层（#videoCanvas，z-index:2）与输入层
   （#overlayInput，z-index:3），鼠标映射不受影响。 */
(function () {
  'use strict';
  if (window.__hermesFillInstalled) return;
  window.__hermesFillInstalled = true;

  var BG_ID = 'hermes-fill-bg';
  var CREAM = '#f8f1e4';
  var INK = 'rgba(146, 116, 84, 0.20)'; // 手绘描边，浅浅一层
  var GREEN = '#a9c9a4';
  var PALETTE = ['#ecc56f', '#eda6a6', '#c8b6dd', '#f2b98a', '#b9d3e8'];
  var CHECK_MS = 700;
  var STEP = 150; // 期望的元素间距

  var lastKey = '';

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

  // 固定种子的伪随机，保证同一布局不会每帧跳动
  function rnd(seed) {
    var x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  /* ---------- 形状（都以 0,0 为中心，r 为半径） ---------- */

  function shapeStar(ctx, r) {
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var a = -Math.PI / 2 + (i * Math.PI) / 5;
      var rr = i % 2 ? r * 0.45 : r;
      var x = Math.cos(a) * rr;
      var y = Math.sin(a) * rr;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  function shapeHeart(ctx, r) {
    var s = r / 10;
    ctx.beginPath();
    ctx.moveTo(0, 8.4 * s);
    ctx.bezierCurveTo(-12.5 * s, -1.5 * s, -6.2 * s, -11 * s, 0, -5 * s);
    ctx.bezierCurveTo(6.2 * s, -11 * s, 12.5 * s, -1.5 * s, 0, 8.4 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  function shapeMoon(ctx, r) {
    ctx.beginPath();
    ctx.arc(0, 0, r, Math.PI * 0.42, Math.PI * 1.58, false);
    ctx.arc(r * 0.52, 0, r * 0.86, Math.PI * 1.56, Math.PI * 0.44, true);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  function shapeOrange(ctx, r) {
    ctx.beginPath();
    ctx.arc(0, r * 0.22, r * 0.82, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // 小叶子
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.56);
    ctx.quadraticCurveTo(r * 0.5, -r * 1.05, r * 0.9, -r * 0.6);
    ctx.quadraticCurveTo(r * 0.42, -r * 0.36, 0, -r * 0.56);
    ctx.closePath();
    ctx.save();
    ctx.fillStyle = GREEN;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function shapeDot(ctx, r) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
  }

  var SHAPES = [shapeStar, shapeHeart, shapeMoon, shapeOrange, shapeStar, shapeDot];

  /* ---------- 在一条带子里散布元素 ---------- */

  function drawBand(ctx, x, y, w, h, vertical, seed) {
    // 带宽（垂直于延展方向的尺寸）决定元素最大半径，保证整颗都落在带子里
    var span = vertical ? w : h;
    var rMax = Math.min(20, span / 2 - 7);
    if (rMax < 5) return; // 太窄，放不下，留纯米色

    var along = vertical ? h : w;
    var n = Math.max(1, Math.round(along / STEP));

    for (var i = 0; i < n; i++) {
      var t = (i + 0.5) / n;
      var idx = Math.floor(rnd(seed + i * 7.3) * SHAPES.length);
      var shape = SHAPES[idx];
      var small = shape === shapeDot;
      var base = small ? 2.4 : Math.min(12, rMax * 0.7);
      var r = Math.min(rMax, base + rnd(seed + i * 3.1 + 1) * (small ? 2.2 : rMax - base));
      var rot = (rnd(seed + i * 5.7 + 2) - 0.5) * 0.7;

      // 沿带方向的中心线，以及垂直于带方向的最大可偏移量（含内边距）
      var off = Math.max(0, span / 2 - r - 7) * (rnd(seed + i + 4) - 0.5) * 2;

      var cx, cy;
      if (vertical) {
        cy = y + along * t + (rnd(seed + i + 3) - 0.5) * Math.min((along / n) * 0.3, 18);
        cx = x + w / 2 + off;
      } else {
        cx = x + along * t + (rnd(seed + i + 3) - 0.5) * Math.min((along / n) * 0.3, 18);
        cy = y + h / 2 + off;
      }

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.fillStyle = PALETTE[Math.floor(rnd(seed + i * 2.2) * PALETTE.length)];
      // 每个图形附近再撒一颗小点，增加手绘的松散感（同样不许出界）
      if (shape !== shapeDot) {
        var room = Math.max(0, span / 2 - r - 5);
        var dx = (rnd(seed + i * 9.1) - 0.5) * r * 2;
        var dy = (rnd(seed + i * 9.7) - 0.5) * r * 2;
        if (vertical) dx = Math.max(-room, Math.min(room, dx));
        else dy = Math.max(-room, Math.min(room, dy));
        ctx.save();
        ctx.translate(dx, dy);
        ctx.fillStyle = PALETTE[Math.floor(rnd(seed + i * 4.4) * PALETTE.length)];
        shapeDot(ctx, 1.6 + rnd(seed + i) * 1.4);
        ctx.restore();
      }
      shape(ctx, r);
      ctx.restore();
    }
  }

  /* ---------- 主绘制 ---------- */

  function render(force) {
    var c = container();
    if (!c) return;
    var cr = c.getBoundingClientRect();
    var W = Math.round(cr.width);
    var H = Math.round(cr.height);
    if (W < 2 || H < 2) return;

    var src = document.getElementById('videoCanvas') || document.getElementById('videoStream');
    var left = 0, right = 0, top = 0, bottom = 0;
    if (src) {
      var sr = src.getBoundingClientRect();
      left = Math.max(0, sr.left - cr.left);
      right = Math.max(0, cr.right - sr.right);
      top = Math.max(0, sr.top - cr.top);
      bottom = Math.max(0, cr.bottom - sr.bottom);
    }

    var key = [W, H, Math.round(left), Math.round(right), Math.round(top), Math.round(bottom)].join(',');
    if (!force && key === lastKey) return;
    lastKey = key;

    var bg = ensureBg(c);
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.round(W * dpr);
    var ph = Math.round(H * dpr);
    if (bg.width !== pw || bg.height !== ph) {
      bg.width = pw;
      bg.height = ph;
    }
    var ctx = bg.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, 0, W, H);

    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = INK;

    if (left >= 24) drawBand(ctx, 0, 0, left, H, true, 1);
    if (right >= 24) drawBand(ctx, W - right, 0, right, H, true, 23);
    if (top >= 24) drawBand(ctx, 0, 0, W, top, false, 47);
    if (bottom >= 24) drawBand(ctx, 0, H - bottom, W, bottom, false, 71);
  }

  var timer = null;
  function start() {
    render(true);
    if (timer === null) timer = setInterval(render, CHECK_MS);
    window.addEventListener('resize', function () { render(true); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
