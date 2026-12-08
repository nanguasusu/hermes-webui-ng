/* Owns the iframe and panel controls. The desktop runs outside the WebUI. */
(() => {
  'use strict';

  const launch = document.getElementById('btnBrowserPanel');
  const panel = document.getElementById('browserPanel');
  const stage = document.getElementById('browserPanelStage');
  const placeholder = document.getElementById('browserPanelPlaceholder');
  const collapse = document.getElementById('browserPanelCollapse');
  const close = document.getElementById('browserPanelClose');
  const mobileMode = document.getElementById('browserPanelMobileMode');
  const mobileModePath = '/browser-view/mobile-mode';
  const wakePath = '/browser-view/wake';
  const holdPath = '/browser-view/hold';
  const statusPath = '/browser-view/status';
  const fullscreen = document.getElementById('browserPanelFullscreen');
  const resize = document.getElementById('browserPanelResize');
  const layout = document.querySelector('.layout');
  const titlebar = document.querySelector('.app-titlebar');
  const home = launch.parentElement;
  let frame;
  let crop;
  let modeTimer;
  let holdTimer;
  let modeRevision = 0;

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

  function setExpanded(expanded) {
    panel.classList.toggle('is-fullscreen', expanded);
    const label = expanded ? '退出全屏' : '全屏';
    fullscreen.setAttribute('aria-label', label);
    fullscreen.title = label;
    fullscreen.setAttribute('aria-pressed', String(expanded));
  }

  function renderCrop() {
    const viewer = frame?.contentDocument;
    const video = viewer?.getElementById('videoStream');
    const screenWidth = video?.videoWidth;
    const screenHeight = video?.videoHeight;
    if (!crop || !screenWidth || !screenHeight) {
      stage.classList.remove('is-cropped');
      return;
    }
    const {left, top, width, height} = crop;
    const x = Math.max(0, left);
    const y = Math.max(0, top);
    const right = Math.min(screenWidth, left + width);
    const bottom = Math.min(screenHeight, top + height);
    const visibleWidth = right - x;
    const visibleHeight = bottom - y;
    const scale = Math.min(stage.clientWidth / visibleWidth, stage.clientHeight / visibleHeight);
    if (!(scale > 0) || visibleWidth <= 0 || visibleHeight <= 0) {
      stage.classList.remove('is-cropped');
      return;
    }
    viewer.body.classList.add('hermes-chrome-fit');
    stage.classList.add('is-cropped');
    const offsetX = (stage.clientWidth - visibleWidth * scale) / 2 - x * scale;
    const offsetY = (stage.clientHeight - visibleHeight * scale) / 2 - y * scale;
    stage.style.setProperty('--stream-width', screenWidth + 'px');
    stage.style.setProperty('--stream-height', screenHeight + 'px');
    stage.style.setProperty('--stream-inset', `${y}px ${screenWidth - right}px ${screenHeight - bottom}px ${x}px`);
    stage.style.setProperty('--stream-offset', `${offsetX}px, ${offsetY}px`);
    stage.style.setProperty('--stream-scale', scale);
    const keyboard = viewer.querySelector('.virtual-keyboard-button');
    if (keyboard) {
      keyboard.style.setProperty('right', `${screenWidth - right + 12}px`);
      keyboard.style.setProperty('bottom', `${screenHeight - bottom + 12}px`);
    }
  }

  new ResizeObserver(renderCrop).observe(stage);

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

  function setMobileMode(mode) {
    mobileMode.setAttribute('aria-pressed', String(mode.mobile));
    mobileMode.title = mode.mobile ? '恢复桌面版' : '切换到手机版';
    crop = mode.crop;
    placeholder.textContent = mode.available ? '正在获取 Chrome 画面…' : 'Chrome 窗口暂不可见';
    renderCrop();
  }

  async function refreshMobileMode() {
    if (mobileMode.disabled) return;
    const revision = ++modeRevision;
    try {
      const response = await fetch(mobileModePath, {cache: 'no-store'});
      if (!response.ok) throw new Error('状态读取失败');
      const mode = await response.json();
      if (revision === modeRevision) setMobileMode(mode);
    } catch {
      if (revision === modeRevision) {
        mobileMode.title = '暂时无法读取 Chrome 模式';
        crop = undefined;
        placeholder.textContent = '暂时无法读取 Chrome 窗口';
        renderCrop();
      }
    }
  }

  mobileMode.addEventListener('click', async () => {
    ++modeRevision;
    mobileMode.disabled = true;
    try {
      const response = await fetch(mobileModePath, {method: 'POST'});
      if (response.status === 409) {
        showToast('请先选中要切换的 Chrome 标签页');
        return;
      }
      if (!response.ok) throw new Error('切换失败');
      const mode = await response.json();
      setMobileMode(mode);
    } catch {
      showToast('暂时无法切换 Chrome 模式', 4000, 'error');
    } finally {
      mobileMode.disabled = false;
    }
  });

  async function hide() {
    const exitingFullscreen = document.fullscreenElement === panel && document.exitFullscreen();
    clearInterval(modeTimer);
    clearInterval(holdTimer);
    ++modeRevision;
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
        const viewer = frame.contentDocument;
        if (viewer?.head) {
          const style = viewer.createElement('style');
          style.textContent = `
            .hermes-chrome-fit .video-container,
            .hermes-chrome-fit #videoStream,
            .hermes-chrome-fit #overlayInput {
              position: absolute !important;
              inset: 0 !important;
              width: 100vw !important;
              height: 100vh !important;
              max-width: none !important;
              max-height: none !important;
              transform: none !important;
            }
          `;
          viewer.head.append(style);
          viewer.addEventListener('loadedmetadata', renderCrop, true);
          viewer.addEventListener('resize', renderCrop, true);
        }
        renderCrop();
      });
      frame.src = '/browser-view/';
      stage.append(frame);
    }
    panel.hidden = false;
    panel.inert = false;
    panel.classList.add('is-open');
    launch.setAttribute('aria-expanded', 'true');
    wakeChrome();
    refreshMobileMode();
    modeTimer = setInterval(refreshMobileMode, 3000);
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
    if (!expanded && document.fullscreenElement === panel) {
      await document.exitFullscreen();
    } else if (expanded && document.fullscreenEnabled) {
      try {
        await panel.requestFullscreen();
      } catch {
        // The panel already fills the viewport when native fullscreen is denied.
      }
    }
  });

  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement !== panel) setExpanded(false);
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
