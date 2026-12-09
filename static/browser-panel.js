/* Owns the iframe and panel controls. The desktop runs outside the WebUI. */
(() => {
  'use strict';

  const launch = document.getElementById('btnBrowserPanel');
  const panel = document.getElementById('browserPanel');
  const stage = document.getElementById('browserPanelStage');
  const collapse = document.getElementById('browserPanelCollapse');
  const close = document.getElementById('browserPanelClose');
  const wakePath = '/browser-view/wake';
  const holdPath = '/browser-view/hold';
  const statusPath = '/browser-view/status';
  const fullscreen = document.getElementById('browserPanelFullscreen');
  const resize = document.getElementById('browserPanelResize');
  const bar = panel.querySelector('.browser-panel-bar');
  const layout = document.querySelector('.layout');
  const titlebar = document.querySelector('.app-titlebar');
  const home = launch.parentElement;
  let frame;
  let holdTimer;
  let barTimer;

  layout.append(panel);

  function positionLaunch() {
    const floating = !titlebar.offsetHeight;
    const destination = floating ? document.body : home;
    if (launch.parentElement !== destination) destination.append(launch);
    launch.classList.toggle('browser-launch-floating', floating);
  }

  new ResizeObserver(positionLaunch).observe(titlebar);
  positionLaunch();

  function syncFrameBackground() {
    const body = frame?.contentDocument?.body;
    if (body) body.style.backgroundColor = getComputedStyle(frame).backgroundColor;
  }

  new MutationObserver(syncFrameBackground).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-skin'],
  });

  // 全屏时 bar 3 秒后自动淡下去；在 bar 上触摸/移动时重新计时并恢复不透明。
  function scheduleBarFade() {
    clearTimeout(barTimer);
    bar.classList.remove('is-idle');
    if (!panel.classList.contains('is-fullscreen')) return;
    barTimer = setTimeout(() => bar.classList.add('is-idle'), 3000);
  }
  bar.addEventListener('pointerdown', scheduleBarFade);
  bar.addEventListener('pointermove', scheduleBarFade);

  // 顶栏收纳：收起整条 bar，只留左上角悬浮钮；点悬浮钮恢复。
  const barToggle = document.getElementById('browserPanelBarToggle');
  const barReveal = document.getElementById('browserPanelBarReveal');
  function setBarCollapsed(collapsed) {
    panel.classList.toggle('is-bar-collapsed', collapsed);
    barToggle.setAttribute('aria-expanded', String(!collapsed));
  }
  barToggle.addEventListener('click', () => setBarCollapsed(true));
  barReveal.addEventListener('click', () => setBarCollapsed(false));

  function setExpanded(expanded) {
    panel.classList.toggle('is-fullscreen', expanded);
    const label = expanded ? '退出全屏' : '全屏';
    fullscreen.setAttribute('aria-label', label);
    fullscreen.title = label;
    fullscreen.setAttribute('aria-pressed', String(expanded));
    renderCover();
    scheduleBarFade();
  }

  // 全屏 + 手机横屏时，把 1440×900 的画面按 cover 缩放铺满整块视口
  // （保留 iframe 内部完整分辨率，只在外层裁切，触摸坐标仍由浏览器正确映射）。
  // 全屏 + 手机横屏时用 cover（裁边铺满），其余情况用 contain（完整画面）。
  // iframe 自身固定 1440×900（与 Selkies 输出一致），只在外层缩放，
  // 不去改内部 video 尺寸——那样会让 Selkies 的局部刷新坐标错位，产生重影。
  function renderFit() {
    if (!frame || !stage.clientWidth || !stage.clientHeight) return;
    const cover = panel.classList.contains('is-fullscreen')
      && window.matchMedia('(orientation: landscape)').matches;
    const scale = cover
      ? Math.max(stage.clientWidth / 1440, stage.clientHeight / 900)
      : Math.min(stage.clientWidth / 1440, stage.clientHeight / 900);
    stage.style.setProperty('--frame-scale', scale);
  }

  function renderCover() {
    renderFit();
  }

  window.addEventListener('resize', renderCover);
  window.addEventListener('orientationchange', renderCover);
  const coverTimer = setInterval(renderCover, 1000);

  // 标题栏按钮上的圆点：Chrome 醒着还是休眠。GET /status 是只读查询，
  // 走生命周期 socket，不会把睡着的浏览器叫醒；别换成 /wake。
  const chromeDot = document.getElementById('browserChromeDot');

  async function refreshChromeStatus() {
    try {
      const response = await fetch(statusPath, {cache: 'no-store'});
      if (!response.ok) throw new Error('状态读取失败');
      const status = await response.json();
      const running = status.running === true;
      if (chromeDot) {
        chromeDot.hidden = false;
        chromeDot.classList.toggle('is-asleep', !running);
      }
      launch.title = running
        ? '浏览器（Chrome 已开启，打开即接上）'
        : '浏览器（Chrome 休眠中，打开即唤醒）';
    } catch {
      if (chromeDot) chromeDot.hidden = true;
      launch.title = '浏览器';
    }
  }

  refreshChromeStatus();
  setInterval(() => {
    if (!document.hidden) refreshChromeStatus();
  }, 20000);

  function holdChrome() {
    fetch(holdPath, {method: 'POST', cache: 'no-store'}).catch(() => {});
  }

  function wakeChrome() {
    // 打开面板即视为要用浏览器：先唤醒（休眠时约 0.6 秒），再每 30 秒续租。
    // 失败了也不阻断画面，帧里显示的就是空桌面。
    fetch(wakePath, {method: 'POST', cache: 'no-store'}).catch(() => {});
    clearInterval(holdTimer);
    holdTimer = setInterval(holdChrome, 30000);
  }

  async function hide() {
    const exitingFullscreen = document.fullscreenElement === panel && document.exitFullscreen();
    clearInterval(holdTimer);
    panel.inert = true;
    panel.classList.remove('is-open');
    setExpanded(false);
    launch.setAttribute('aria-expanded', 'false');
    if (typeof _closeMobileLayer === 'function') _closeMobileLayer('browser');
    if (!exitingFullscreen) launch.focus({preventScroll: true});
    await Promise.allSettled([
      exitingFullscreen,
      ...panel.getAnimations().map(animation => animation.finished),
    ]);
    if (panel.inert) {
      panel.hidden = true;
      if (exitingFullscreen) launch.focus({preventScroll: true});
    }
  }

  function show() {
    if (!panel.inert) return;
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = 'browser-panel-frame';
      frame.title = 'Hermes 浏览器画面';
      frame.addEventListener('load', () => {
        syncFrameBackground();
        stage.classList.add('is-live');
        renderCover();
      });
      frame.src = '/browser-view/';
      stage.append(frame);
    }
    panel.hidden = false;
    panel.inert = false;
    panel.classList.add('is-open');
    launch.setAttribute('aria-expanded', 'true');
    wakeChrome();
    close.focus({preventScroll: true});
    if (typeof _openMobileLayer === 'function') _openMobileLayer('browser');
  }

  launch.addEventListener('click', () => {
    if (panel.inert) show();
    else hide();
  });
  if (typeof _registerMobileLayer === 'function') {
    _registerMobileLayer('browser', show, () => { if (!panel.inert) hide(); });
  }

  collapse.addEventListener('click', hide);
  close.addEventListener('click', () => {
    frame.remove();
    frame = undefined;
    hide();
  });
  fullscreen.addEventListener('click', async () => {
    const expanded = !panel.classList.contains('is-fullscreen');
    setExpanded(expanded);
    if (expanded) {
      // 自动横屏要靠系统全屏：安卓 Chrome 只在全屏状态下允许锁方向。
      try {
        if (panel.requestFullscreen) await panel.requestFullscreen();
        else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      } catch {}
      try { await screen.orientation?.lock?.('landscape'); } catch {}
    } else {
      try { screen.orientation?.unlock?.(); } catch {}
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch {} }
    }
  });

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) setExpanded(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden && panel.contains(document.activeElement)) {
      if (panel.classList.contains('is-fullscreen') && !document.fullscreenElement) {
        setExpanded(false);
      } else if (!document.fullscreenElement) {
        hide();
      }
    }
  });

  function setWidth(width) {
    panel.style.setProperty('--browser-panel-width', Math.round(width) + 'px');
  }

  resize.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    resize.setPointerCapture(event.pointerId);
    panel.classList.add('is-resizing');
  });
  resize.addEventListener('pointermove', (event) => {
    if (resize.hasPointerCapture(event.pointerId)) {
      setWidth(layout.getBoundingClientRect().right - event.clientX);
    }
  });
  resize.addEventListener('lostpointercapture', () => panel.classList.remove('is-resizing'));
  resize.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setWidth(panel.offsetWidth + (event.key === 'ArrowLeft' ? 32 : -32));
  });
})();
