/* Hermes 串流皮肤 · 黑边填充（白色方格纸）
   串流画面按原始比例居中，两侧/上下留出的 letterbox 区域原本是纯黑。
   这里把它换成白色方格纸：白底 + 浅蓝灰网格，每 5 格一条稍深的主线。

   网格是静态的、与串流画面无关：只在容器尺寸变化时重画一次，不读画面像素，
   也不碰画面层（#videoCanvas，z-index:2）与输入层（#overlayInput，z-index:3），
   鼠标映射不受影响。 */
(function () {
  'use strict';
  if (window.__hermesFillInstalled) return;
  window.__hermesFillInstalled = true;

  var BG_ID = 'hermes-fill-bg';
  var PAPER = '#ffffff';
  var GRID = 24; // 细格边长（CSS px）
  var MAJOR = 5; // 每 N 格一条主线
  var LINE = 'rgba(122, 146, 180, 0.16)';
  var MAJOR_LINE = 'rgba(122, 146, 180, 0.26)';
  var CHECK_MS = 700;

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

  function drawGrid(ctx, W, H) {
    var i, x, y;
    ctx.lineWidth = 1;

    // 细格：所有非主线合并成一条 path，一次 stroke
    ctx.beginPath();
    for (i = 1; i * GRID <= W; i++) {
      if (i % MAJOR === 0) continue;
      x = Math.round(i * GRID) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (i = 1; i * GRID <= H; i++) {
      if (i % MAJOR === 0) continue;
      y = Math.round(i * GRID) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.strokeStyle = LINE;
    ctx.stroke();

    // 主线：稍深一档，也从贴边那条开始
    ctx.beginPath();
    for (i = 0; i * GRID <= W; i++) {
      if (i % MAJOR !== 0) continue;
      x = Math.round(i * GRID) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (i = 0; i * GRID <= H; i++) {
      if (i % MAJOR !== 0) continue;
      y = Math.round(i * GRID) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.strokeStyle = MAJOR_LINE;
    ctx.stroke();
  }

  function render(force) {
    var c = container();
    if (!c) return;
    var cr = c.getBoundingClientRect();
    var W = Math.round(cr.width);
    var H = Math.round(cr.height);
    if (W < 2 || H < 2) return;

    var key = W + ',' + H;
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
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    drawGrid(ctx, W, H);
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
