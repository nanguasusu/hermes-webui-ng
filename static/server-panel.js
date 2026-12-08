/* Titlebar "server" popover: host metrics and Selkies readiness.
   Lives outside boot.js so a bad edit here can't brick the app shell. */
(function () {
  'use strict';

  var btn = null;
  var pop = null;
  var refreshTimer = null;
  var homeParent = null;

  /* 专注布局会把整个 .app-titlebar 隐藏（display:none），按钮跟着消失。
     此时把按钮摘出来浮在右上角，布局切回去再放原处。 */
  function ensureEntry() {
    if (!btn) return;
    var tb = document.querySelector('header.app-titlebar');
    var hidden = !tb || !tb.offsetHeight;
    if (hidden) {
      if (btn.parentElement !== document.body) {
        document.body.appendChild(btn);
        btn.classList.add('server-fab');
      }
    } else if (homeParent && btn.parentElement === document.body) {
      btn.classList.remove('server-fab');
      homeParent.appendChild(btn);
    }
  }

  function $(id) { return document.getElementById(id); }

  function fmtGB(n) {
    var v = Math.round((Number(n) || 0) * 10) / 10;
    return (v % 1 === 0 ? String(v) : v.toFixed(1));
  }

  function setBar(el, pct) {
    if (!el) return;
    var v = Math.max(0, Math.min(100, Number(pct) || 0));
    el.style.width = v + '%';
    el.classList.toggle('is-warn', v >= 70);
    el.classList.toggle('is-hot', v >= 90);
  }

  function positionPopover() {
    if (!btn || !pop || pop.hidden) return;
    var r = btn.getBoundingClientRect();
    var w = pop.offsetWidth || 320;
    var left = Math.min(window.innerWidth - w - 12, Math.max(12, r.right - w));
    var top = r.bottom + 8;
    // The keyboard can shrink/pan the visible viewport without a window resize.
    var viewport = window.visualViewport;
    var visibleTop = viewport ? viewport.offsetTop : 0;
    var visibleBottom = visibleTop + (viewport ? viewport.height : window.innerHeight);
    top = Math.max(visibleTop + 8, Math.min(top, visibleBottom - 128));
    pop.style.maxHeight = Math.max(0, visibleBottom - top - 8) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.left = Math.round(left) + 'px';
  }

  function render(data, latency) {
    var host = data.host || {};

    var badge = $('serverPopBadge');
    if (badge) badge.innerHTML = '<i></i>' + (data.online ? '在线' : '离线');
    if (badge) badge.classList.toggle('is-off', !data.online);

    var dot = $('serverTopDot');
    if (dot) dot.classList.toggle('is-off', !data.online);

    if ($('serverHostName')) $('serverHostName').textContent = host.name || '服务器';
    if ($('serverHostMeta')) {
      var meta = [host.cpu_model, host.os].filter(Boolean).join(' · ');
      $('serverHostMeta').textContent = meta || host.hostname || '—';
    }

    var cpu = (data.cpu && data.cpu.percent) || 0;
    if ($('serverCpuVal')) $('serverCpuVal').textContent = cpu + '%';
    setBar($('serverCpuBar'), cpu);

    var mem = data.mem || {};
    if ($('serverMemPct')) $('serverMemPct').textContent = Math.round(Number(mem.percent) || 0) + '%';
    if ($('serverMemVal')) {
      $('serverMemVal').textContent = fmtGB(mem.used_gb) + ' / ' + fmtGB(mem.total_gb) + ' GB';
    }
    setBar($('serverMemBar'), mem.percent);

    var disk = data.disk || {};
    if ($('serverDiskPct')) $('serverDiskPct').textContent = Math.round(Number(disk.percent) || 0) + '%';
    if ($('serverDiskVal')) {
      $('serverDiskVal').textContent = fmtGB(disk.used_gb) + ' / ' + fmtGB(disk.total_gb) + ' GB';
    }
    setBar($('serverDiskBar'), disk.percent);

    // 探针那条「我的电脑 → 本机」的 TCP RTT 才是主人真实体感的延迟；
    // 浏览器这次请求的往返 (latency) 只作对照放进 title。
    var probe = data.probe || null;
    if ($('serverNetVal')) {
      var netEl = $('serverNetVal');
      if (probe && probe.latency_ms != null) {
        netEl.textContent = probe.latency_ms + ' ms';
        netEl.title = (probe.source ? probe.source + ' → ' : '') + (probe.task || '探针') +
          ' · 近 1 小时均值 ' + probe.avg_ms + ' ms · 丢包 ' + probe.loss + '% · ' +
          probe.samples + ' 个样本' + (latency != null ? '（浏览器往返 ' + latency + ' ms）' : '');
      } else {
        netEl.textContent = latency != null ? '延迟 ' + latency + ' ms' : '—';
        netEl.title = '探针无数据，暂用浏览器到 WebUI 的请求往返';
      }
    }
    if ($('serverMoreProbe')) {
      $('serverMoreProbe').textContent = probe
        ? (probe.source ? probe.source + ' → ' : '') + (probe.task || '—') + ' · ' + probe.latency_ms + ' ms'
        : '无数据';
    }

    var vnc = data.vnc || {};
    var vncVal = $('serverVncVal');
    if (vncVal) {
      vncVal.textContent = vnc.ready ? '已就绪' : '未启动';
      vncVal.classList.toggle('is-ok', !!vnc.ready);
      vncVal.classList.toggle('is-off', !vnc.ready);
    }
    if ($('serverMoreHost')) $('serverMoreHost').textContent = host.hostname || '—';
    if ($('serverMoreCpu')) $('serverMoreCpu').textContent = host.cpu_model || '—';
    if ($('serverMoreOs')) $('serverMoreOs').textContent = host.os || '—';
    if ($('serverMoreCores')) {
      $('serverMoreCores').textContent = host.cores ? host.cores + ' vCPU' : '—';
    }
    if ($('serverMoreUptime')) {
      var hours = Number(host.uptime_hours) || 0;
      var days = Math.floor(hours / 24);
      var rest = Math.round(hours % 24);
      $('serverMoreUptime').textContent = (days > 0 ? days + ' 天 ' : '') + rest + ' 小时';
    }
    if ($('serverMoreVncPorts')) {
      $('serverMoreVncPorts').textContent =
        vnc.port ? vnc.port + (vnc.ready ? ' ✓' : ' ✗') : '—';
    }
  }

  function renderOffline() {
    render({ online: false, host: {}, cpu: {}, mem: {}, disk: {}, vnc: {} }, null);
  }

  function load() {
    var started = (window.performance && performance.now) ? performance.now() : Date.now();
    fetch('/api/server-panel', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        var now = (window.performance && performance.now) ? performance.now() : Date.now();
        render(data, Math.round(now - started));
      })
      .catch(renderOffline);
  }

  function openPopover() {
    if (!pop) return;
    pop.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
    if (typeof _openMobileLayer === 'function') _openMobileLayer('server');
    positionPopover();
    load();
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(function () {
      if (pop && !pop.hidden) load();
    }, 10000);
  }

  function closePopover() {
    if (!pop) return;
    pop.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
    if (typeof _closeMobileLayer === 'function') _closeMobileLayer('server');
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  function togglePopover() {
    if (!pop) return;
    if (pop.hidden) openPopover();
    else closePopover();
  }

  function init() {
    btn = $('btnServerPanel');
    pop = $('serverPopover');
    if (!btn || !pop) return;
    if (typeof _registerMobileLayer === 'function') {
      _registerMobileLayer('server', openPopover, closePopover);
    }

    homeParent = btn.parentElement;
    ensureEntry();
    setTimeout(ensureEntry, 350);
    setTimeout(ensureEntry, 1500);
    try {
      new MutationObserver(ensureEntry).observe(document.documentElement, {
        attributes: true, attributeFilter: ['data-chat-layout']
      });
    } catch (e) {}

    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      togglePopover();
    });

    document.addEventListener('click', function (ev) {
      if (pop.hidden) return;
      if (pop.contains(ev.target) || btn.contains(ev.target)) return;
      closePopover();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !pop.hidden) closePopover();
    });

    window.addEventListener('resize', function () { ensureEntry(); positionPopover(); });
    window.addEventListener('scroll', positionPopover, true);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', positionPopover);
      window.visualViewport.addEventListener('scroll', positionPopover);
    }

    var moreBtn = $('serverMoreBtn');
    var more = $('serverMore');
    if (moreBtn && more) {
      moreBtn.addEventListener('click', function () {
        more.hidden = !more.hidden;
        moreBtn.classList.toggle('is-open', !more.hidden);
        positionPopover();
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
