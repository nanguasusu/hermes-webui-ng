(() => {
  'use strict';

  const {inspect, artifact} = window.HermesUiHtmlProtocol;
  const transcript = document.getElementById('msgInner');
  const scroller = document.getElementById('messages');
  if (!transcript || !scroller) return;

  const liveEvent = 'hermes:live-assistant-markdown';
  const previewUrl = new URL('native.html', document.currentScript.src);
  previewUrl.searchParams.set('runtime', 'native-2');
  // Reject pathological sizes rather than trapping the reply in an inner scroller.
  const maxInlineHeight = 65536;
  const projectionSelector = '.assistant-turn[data-role="assistant"] .assistant-segment > .msg-body';
  const sourceAttribute = 'data-hermes-ui-html-source';
  const cards = new Map();
  const frames = new Set();
  const liveBodies = new WeakMap();
  const liveProse = new Map();
  const parsed = new WeakMap();
  const layer = element('div', 'hermes-ui-html-layer');
  scroller.append(layer);
  let sessionId;
  let scanFrame = 0;
  let layoutFrame = 0;
  let reportTimer = 0;
  let lastLayout = '';

  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function themeFields(element) {
    const body = getComputedStyle(element);
    const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    return {
      theme,
      appearance: {
        background: body.getPropertyValue('--bg').trim(),
        foreground: body.color,
        muted: body.getPropertyValue('--muted').trim(),
        border: body.getPropertyValue('--border').trim(),
        accent: body.getPropertyValue('--accent').trim(),
        fontFamily: body.fontFamily,
        fontSize: body.fontSize,
        lineHeight: body.lineHeight,
      },
    };
  }

  function sendTheme(card) {
    const fields = themeFields(card.view.body);
    card.frame.style.colorScheme = fields.theme;
    card.port.postMessage({type: 'theme', ...fields});
  }

  function reportLayout() {
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      const recent = [...frames].at(-1);
      const body = recent?.view.body ?? transcript.querySelector('.assistant-turn .msg-body');
      if (!sessionId || !body) return;
      const width = Math.round((recent?.slot ?? body).getBoundingClientRect().width);
      if (width < 200 || width > 2400) return;
      const json = JSON.stringify({session_id:sessionId, width, ...themeFields(body)});
      if (json === lastLayout) return;
      lastLayout = json;
      api('/api/generative-ui/layout', {method:'POST', body:json, retries:0, timeoutToast:false})
        .catch(() => { if (lastLayout === json) lastLayout = ''; });
    }, 160);
  }

  function stored(card) {
    if (!card.storageKey) return {};
    try { return JSON.parse(localStorage.getItem(card.storageKey)) ?? {}; }
    catch { return {}; }
  }

  function persist(card, data) {
    if (!card.storageKey || !data || typeof data !== 'object' || Array.isArray(data)) return;
    const items = Object.entries(data);
    if (items.length > 64 || items.some(([key, value]) => key.length > 150 || typeof value !== 'string')) return;
    const json = JSON.stringify(data);
    if (json.length > 16384) return;
    try { localStorage.setItem(card.storageKey, json); }
    catch { /* The browser may disable its own persistent storage. */ }
  }

  function failed(card, error) {
    card.failed = true;
    freeCard(card);
    console.warn('[Hermes Generative UI]', error);
    scheduleScan();
  }

  function makeCard(view, source, slot) {
    const id = 'hermes-ui-html-' + crypto.getRandomValues(new Uint32Array(2)).join('-');
    const node = element('div', 'hermes-ui-html-card');
    const frame = element('iframe');
    node.id = id;
    frame.id = `${id}-frame`;
    frame.title = 'Generated HTML preview';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.style.height = '280px';
    const channel = new MessageChannel();
    frame.addEventListener('load', () => {
      frame.contentWindow.postMessage({type: 'connect-preview'}, '*', [channel.port2]);
    }, {once: true});
    frame.src = previewUrl.href;
    node.append(frame);

    const ref = artifact(source);
    const storageKey = ref ? 'hermes-ui-artifact:' + sessionId + ':' + ref : null;
    const card = {id, node, frame, source, view, slot, ref, session:sessionId, storageKey,
      abort:new AbortController(), port:channel.port1};
    card.port.onmessage = event => handleFrameMessage(card, event.data);
    layer.append(node);
    layoutObserver.observe(node);
    frames.add(card);

    card.timer = setTimeout(() => failed(card, 'Preview did not load.'), ref ? 20000 : 8000);
    return card;
  }

  function freeCard(card) {
    if (card.source === null) return;
    clearTimeout(card.timer);
    card.abort.abort();
    card.port.close();
    frames.delete(card);
    layoutObserver.unobserve(card.node);
    card.node.remove();
  }

  async function handleFrameMessage(card, data) {
    if (!data || !frames.has(card)) return;
    const {type, height} = data;
    if (type === 'connected') {
      try {
        const query = card.ref && new URLSearchParams({session_id:card.session, id:card.ref});
        const payload = query ? await api('/api/generative-ui/artifact?' + query,
          {signal:card.abort.signal, retries:0, timeoutMs:18000, timeoutToast:false}) : {source:card.source};
        if (frames.has(card)) {
          card.port.postMessage({type:'render', ...payload, ...themeFields(card.view.body), storage:stored(card), inlineFlow:true});
        }
      } catch (error) {
        if (frames.has(card)) failed(card, error.message);
      }
    } else if (type === 'unavailable') {
      failed(card, 'Preview rejected the content.');
    } else if (type === 'ready') {
      clearTimeout(card.timer);
      sendTheme(card);
    } else if (type === 'storage') {
      persist(card, data.values);
    } else if (type === 'resize' && Number.isFinite(height) && height >= 0) {
      if (height > maxInlineHeight) {
        failed(card, 'Generated content is too tall to display inline.');
        return;
      }
      const px = `${Math.ceil(height)}px`;
      if (!card.ready || card.frame.style.height !== px) {
        card.frame.style.height = px;
        card.ready = true;
        scheduleLayout();
      }
    }
  }

  function precedingUser(turn) {
    for (let node = turn.previousElementSibling; node; node = node.previousElementSibling) {
      if (node.dataset.role === 'user') return node.dataset.sessionMsgIdx || '';
    }
    return '';
  }

  function collectViews() {
    const views = [];
    const projections = new Map();
    const seenParts = new Map();
    const liveTurn = document.getElementById('liveAssistantTurn');
    for (const body of transcript.querySelectorAll(projectionSelector)) {
      if (body.closest('[hidden], [aria-hidden="true"], details:not([open]), .assistant-segment-worklog-source')) continue;
      const segment = body.parentElement;
      const turn = segment.closest('.assistant-turn');
      if (turn.dataset.sessionId && turn.dataset.sessionId !== sessionId) continue;
      const user = precedingUser(turn);
      if (turn === liveTurn || segment.dataset.liveAssistant === '1') {
        const projected = liveBodies.get(body) ?? liveProse.get(segment.dataset.anchorLocalId);
        if (!projected || projected.sessionId !== sessionId) continue;
        const key = `live:${projected.streamId}:${projected.segment}`;
        // There may be an inline copy and a Worklog copy of the same prose.
        const existing = projections.get(key);
        if (!existing || (existing.body.parentElement.dataset.anchorSceneProse && !segment.dataset.anchorSceneProse)) {
          projections.set(key, {key, body, text: projected.source ?? projected.text, live: true, stream: projected.streamId, user});
        }
      } else {
        const index = segment.dataset.sessionMsgIdx;
        const anchor = segment.dataset.anchorRowId;
        if (!segment.dataset.rawText || (!index && !anchor)) continue;
        const key = anchor ? `anchor:${user}:${anchor}` : `message:${index}`;
        const part = seenParts.get(key) ?? 0;
        seenParts.set(key, part + 1);
        const message = S.messages[Number(segment.dataset.msgIdx)];
        const stream = message?._anchor_stream_id;
        views.push({key: `${key}:${part}`, body, text: segment.dataset.rawText, live: false, stream, user});
      }
    }
    if (!liveTurn && !projections.size) liveProse.clear();
    views.push(...projections.values());
    return views;
  }

  function previewBlocks(view) {
    const cached = parsed.get(view.body);
    if (cached?.text === view.text && cached.live === view.live) return cached.result;
    const result = inspect(view.text, !view.live);
    parsed.set(view.body, {text: view.text, live: view.live, result});
    return result;
  }

  // renderMd decodes these before parsing fences. Compare that projection, but
  // always use the source slice for srcdoc, so entities and JS strings survive.
  function visibleCode(source) {
    return source.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
      .replaceAll('&quot;', '"').replaceAll('&#39;', "'");
  }

  function matchingCode(code, source, live) {
    const actual = code.textContent.trim();
    const expected = source.replace(/\r\n?/g, '\n').trim();
    const decoded = visibleCode(visibleCode(expected));
    return live ? expected.startsWith(actual) || decoded.startsWith(actual)
      : actual === expected || actual === decoded;
  }

  function setPending(slot, pending) {
    if (slot.classList.contains('is-pending') === pending) return;
    slot.classList.toggle('is-pending', pending);
    if (pending) {
      slot.setAttribute('role', 'status');
      slot.setAttribute('aria-label', document.documentElement.lang.startsWith('zh') ? '正在生成图表' : 'Generating chart');
    } else {
      slot.removeAttribute('role');
      slot.removeAttribute('aria-label');
    }
  }

  function place(card, body, pre, usedSlots, usedSources) {
    let slot = card.slot;
    if (!slot) {
      slot = element('div', 'hermes-ui-html-slot');
      card.slot = slot;
    }
    if (card.id && slot.getAttribute('aria-owns') !== card.id) slot.setAttribute('aria-owns', card.id);
    setPending(slot, !card.ready && (card.view.live || slot.classList.contains('is-pending')));
    if (pre) {
      let before = pre;
      const previous = pre.previousElementSibling;
      if (previous?.classList.contains('pre-header')) {
        usedSources.add(previous);
        before = previous;
      }
      if (slot.nextElementSibling !== before) before.before(slot);
      usedSources.add(pre);
    } else if (slot.parentElement !== body) {
      body.append(slot);
    }
    usedSlots.add(slot);
  }

  function scan() {
    scanFrame = 0;
    const currentSession = S.session?.session_id;
    if (currentSession !== sessionId) {
      for (const card of cards.values()) freeCard(card);
      cards.clear();
      for (const [key, view] of liveProse) {
        if (view.sessionId !== currentSession) liveProse.delete(key);
      }
      sessionId = currentSession;
    }
    const next = new Map();
    const usedCards = new Set();
    const usedSlots = new Set();
    const usedSources = new Set();
    for (const view of collectViews()) {
      if (!view.text.includes('ui-html')) continue;
      const {closed, pending} = previewBlocks(view);
      if (!closed.length && pending === null) continue;
      let previousIndex = -1;
      // The incremental renderer uses the bare language class. The settled
      // Markdown renderer uses a language-* class for the same fence.
      const available = [...view.body.querySelectorAll('pre > code:is(.ui-html, .language-ui-html)')]
        .filter(code => !code.closest('blockquote, li, details'));
      const found = pending === null ? closed : [...closed, pending];
      for (const [ordinal, text] of found.entries()) {
        const isPending = ordinal === closed.length;
        const source = isPending ? null : text;
        const position = available.findIndex((code, index) => index > previousIndex && matchingCode(code, text, view.live));
        if (position === -1 && !view.live) continue;
        if (position !== -1) previousIndex = position;
        const key = `${view.key}:${ordinal}`;
        const previous = cards.get(key);
        let card = previous;
        if (card?.source !== source || usedCards.has(card)) card = undefined;
        if (!card && !view.live) {
          // A live segment and its settled row use different core indices.
          // Only adopt a frame from the same stream or the same visible user turn.
          card = [...cards.values()].find(old => old.view.live && !usedCards.has(old) && old.source === source
            && ((view.stream && old.view.stream === view.stream) || (view.user && old.view.user === view.user)));
        }
        const slot = previous?.source === null ? previous.slot : undefined;
        card ??= isPending ? {source, slot} : makeCard(view, source, slot);
        card.view = view;
        next.set(key, card);
        usedCards.add(card);
        if (!card.failed) place(card, view.body, available[position]?.parentElement, usedSlots, usedSources);
      }
    }
    for (const card of cards.values()) if (!usedCards.has(card)) freeCard(card);
    for (const slot of transcript.querySelectorAll('.hermes-ui-html-slot')) {
      if (!usedSlots.has(slot)) slot.remove();
    }
    for (const source of transcript.querySelectorAll(`[${sourceAttribute}]`)) {
      if (!usedSources.has(source)) source.removeAttribute(sourceAttribute);
    }
    for (const source of usedSources) {
      if (!source.hasAttribute(sourceAttribute)) source.setAttribute(sourceAttribute, '');
    }
    cards.clear();
    for (const [key, card] of next) cards.set(key, card);
    scheduleLayout();
  }

  function scheduleScan() {
    if (!scanFrame) scanFrame = requestAnimationFrame(scan);
  }

  function layout() {
    layoutFrame = 0;
    const origin = layer.getBoundingClientRect();
    for (const card of cards.values()) {
      if (card.failed || card.source === null) continue;
      const rect = card.slot.getBoundingClientRect();
      card.node.hidden = !rect.width;
      if (!rect.width) continue;
      card.node.style.left = `${rect.left - origin.left}px`;
      card.node.style.top = `${rect.top - origin.top}px`;
      card.node.style.width = `${rect.width}px`;
      if (card.ready) {
        card.slot.style.height = `${card.node.offsetHeight}px`;
        setPending(card.slot, false);
        card.node.classList.add('is-ready');
      }
    }
    reportLayout();
  }

  function scheduleLayout() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(layout);
  }

  const layoutObserver = new ResizeObserver(scheduleLayout);
  layoutObserver.observe(transcript);
  layoutObserver.observe(scroller);
  window.addEventListener('resize', scheduleLayout);
  new MutationObserver(scheduleScan).observe(transcript, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['data-raw-text', 'hidden', 'open', 'aria-hidden'],
  });
  new MutationObserver(() => {
    for (const card of frames.values()) sendTheme(card);
    reportLayout();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-skin', 'data-font-size', 'style'],
  });
  document.addEventListener(liveEvent, event => {
    const view = event.detail;
    if (view.body) liveBodies.set(view.body, view);
    liveProse.set(`live-prose:${view.streamId}:${view.segment}`, view);
    if ((view.source ?? view.text).includes('ui-html')) {
      // The core notification is synchronous with the streamed Markdown paint.
      // Replace the visible code before the browser can paint that frame.
      if (scanFrame) cancelAnimationFrame(scanFrame);
      scan();
    } else {
      scheduleScan();
    }
  });
  document.documentElement.dataset.hermesUiHtml = '1';
  scheduleScan();
})();
