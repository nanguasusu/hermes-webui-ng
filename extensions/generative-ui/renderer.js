(() => {
  'use strict';

  const {blocks} = window.HermesUiHtmlProtocol;
  const transcript = document.getElementById('msgInner');
  const scroller = document.getElementById('messages');
  if (!transcript || !scroller) return;

  const liveEvent = 'hermes:live-assistant-markdown';
  const templateUrl = new URL('sandbox.html', document.currentScript.src);
  const projectionSelector = '.assistant-turn[data-role="assistant"] .assistant-segment > .msg-body';
  const sourceAttribute = 'data-hermes-ui-html-source';
  const cards = new Map();
  const frames = new Map();
  const liveBodies = new WeakMap();
  const liveProse = new Map();
  const parsed = new WeakMap();
  const layer = element('div', 'hermes-ui-html-layer');
  scroller.append(layer);
  let sessionId;
  let scanFrame = 0;
  let layoutFrame = 0;
  let fullscreen = null;
  let template;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(label, action) {
    const node = element('button', '', label);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function theme() {
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  }

  function sandboxTemplate() {
    template ??= fetch(templateUrl, {credentials: 'same-origin'}).then(response => {
      if (!response.ok) throw new Error('Cannot load the preview template');
      return response.text();
    });
    return template;
  }

  function sendTheme(card) {
    card.frame.contentWindow?.postMessage({id: card.id, type: 'theme', theme: theme()}, '*');
  }

  function setStatus(card, text) {
    card.status.textContent = text;
    card.status.hidden = !text;
    scheduleLayout();
  }

  function failed(card, text) {
    card.failed = true;
    card.frame.hidden = true;
    card.toggle.disabled = true;
    card.fullscreen.disabled = true;
    card.code.hidden = false;
    card.sourceButton.textContent = 'Hide source';
    card.sourceButton.setAttribute('aria-expanded', 'true');
    setStatus(card, text);
  }

  function leaveFullscreen() {
    const card = fullscreen;
    if (!card) return;
    fullscreen = null;
    if (document.fullscreenElement === card.node) document.exitFullscreen().catch(() => {});
    if (card.node.hasAttribute('popover')) {
      card.node.hidePopover();
      card.node.removeAttribute('popover');
    }
    card.node.classList.remove('is-fullscreen');
    card.fullscreen.textContent = 'Full screen';
    card.fullscreen.setAttribute('aria-pressed', 'false');
    scheduleLayout();
  }

  function toggleFullscreen(card) {
    if (fullscreen === card) {
      leaveFullscreen();
      return;
    }
    leaveFullscreen();
    fullscreen = card;
    card.node.classList.add('is-fullscreen');
    card.fullscreen.textContent = 'Exit full screen';
    card.fullscreen.setAttribute('aria-pressed', 'true');
    if (card.node.showPopover) {
      card.node.setAttribute('popover', 'manual');
      card.node.showPopover();
    } else {
      card.node.requestFullscreen?.().catch(() => {});
    }
    card.fullscreen.focus();
  }

  function makeCard(view, source) {
    const id = 'hermes-ui-html-' + crypto.getRandomValues(new Uint32Array(2)).join('-');
    const node = element('section', 'hermes-ui-html-card');
    const toolbar = element('div', 'hermes-ui-html-toolbar');
    const label = element('strong', '', 'Interactive preview');
    const status = element('p', 'hermes-ui-html-status', 'Loading preview…');
    const code = element('pre', 'hermes-ui-html-code', source);
    const frame = element('iframe');
    node.id = id;
    node.setAttribute('aria-label', 'Interactive preview');
    status.setAttribute('role', 'status');
    code.hidden = true;
    code.id = `${id}-source`;
    frame.id = `${id}-frame`;
    frame.title = 'Generated HTML preview';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.style.height = '280px';

    const card = {id, node, frame, status, code, source};
    card.toggle = button('Collapse', () => {
      frame.hidden = !frame.hidden;
      card.toggle.textContent = frame.hidden ? 'Expand' : 'Collapse';
      card.toggle.setAttribute('aria-expanded', String(!frame.hidden));
      card.fullscreen.disabled = frame.hidden;
      if (frame.hidden && fullscreen === card) leaveFullscreen();
      scheduleLayout();
    });
    card.toggle.setAttribute('aria-controls', frame.id);
    card.toggle.setAttribute('aria-expanded', 'true');
    card.fullscreen = button('Full screen', () => toggleFullscreen(card));
    card.fullscreen.setAttribute('aria-pressed', 'false');
    card.sourceButton = button('Show source', () => {
      code.hidden = !code.hidden;
      card.sourceButton.textContent = code.hidden ? 'Show source' : 'Hide source';
      card.sourceButton.setAttribute('aria-expanded', String(!code.hidden));
      scheduleLayout();
    });
    card.sourceButton.setAttribute('aria-controls', code.id);
    card.sourceButton.setAttribute('aria-expanded', 'false');
    toolbar.append(label, card.toggle, card.fullscreen, card.sourceButton);
    node.append(toolbar, status, frame, code);
    card.view = view;
    layer.append(node);
    layoutObserver.observe(node);
    frames.set(id, card);

    sandboxTemplate().then(html => {
      if (!node.isConnected) return;
      const config = JSON.stringify({id, parentOrigin: location.origin, theme: theme()}).replaceAll('<', '\\u003c');
      frame.srcdoc = html
        .replace('/* HERMES_UI_CONFIG */ null', () => config)
        .replace('<!-- HERMES_UI_CONTENT -->', () => source);
      card.timer = setTimeout(() => failed(card, 'Preview did not load. The source is available below.'), 8000);
    }).catch(() => {
      if (node.isConnected) failed(card, 'Preview could not be loaded. The source is available below.');
    });
    return card;
  }

  function freeCard(card) {
    if (fullscreen === card) leaveFullscreen();
    clearTimeout(card.timer);
    frames.delete(card.id);
    layoutObserver.unobserve(card.node);
    card.node.remove();
  }

  window.addEventListener('message', event => {
    if (event.origin !== 'null' || !event.data || typeof event.data !== 'object') return;
    const {id, type, height} = event.data;
    const card = frames.get(id);
    if (!card || card.failed || event.source !== card.frame.contentWindow) return;
    if (type === 'ready') {
      clearTimeout(card.timer);
      if (!card.scriptError) setStatus(card, '');
      sendTheme(card);
    } else if (type === 'error') {
      card.scriptError = true;
      setStatus(card, 'The preview reported a script error.');
    } else if (type === 'resize' && Number.isFinite(height) && height > 0) {
      const px = `${Math.min(720, Math.max(120, Math.ceil(height)))}px`;
      if (card.frame.style.height !== px) card.frame.style.height = px;
    }
  });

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
      if (body.closest('[hidden], [aria-hidden="true"], details:not([open])')) continue;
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
          projections.set(key, {key, body, text: projected.text, live: true, stream: projected.streamId, user});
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
    const result = view.text.includes('ui-html') ? blocks(view.text, !view.live) : [];
    parsed.set(view.body, {text: view.text, live: view.live, result});
    return result;
  }

  // renderMd decodes these before parsing fences. Compare that projection, but
  // always use the source slice for srcdoc, so entities and JS strings survive.
  function visibleCode(source) {
    return source.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
      .replaceAll('&quot;', '"').replaceAll('&#39;', "'");
  }

  function matchingCode(code, source) {
    const actual = code.textContent.trim();
    const expected = source.replace(/\r\n?/g, '\n').trim();
    return actual === expected || actual === visibleCode(visibleCode(expected));
  }

  function place(card, body, pre, usedSlots, usedSources) {
    let slot = card.slot;
    if (!slot || slot.parentElement !== (pre?.parentElement ?? body)) {
      slot = element('div', 'hermes-ui-html-slot');
      slot.setAttribute('aria-owns', card.id);
      card.slot = slot;
    }
    if (pre) {
      let before = pre;
      const previous = pre.previousElementSibling;
      if (previous?.classList.contains('pre-header')) {
        usedSources.add(previous);
        before = previous;
      }
      if (slot.nextElementSibling !== before) before.before(slot);
      usedSources.add(pre);
    } else if (!slot.isConnected) {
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
      const found = previewBlocks(view);
      if (!found.length) continue;
      let previousIndex = -1;
      const available = [...view.body.querySelectorAll('pre > code.language-ui-html')]
        .filter(code => !code.closest('blockquote, li, details'));
      for (const [ordinal, source] of found.entries()) {
        const position = available.findIndex((code, index) => index > previousIndex && matchingCode(code, source));
        if (position === -1 && !view.live) continue;
        if (position !== -1) previousIndex = position;
        const key = `${view.key}:${ordinal}`;
        let card = cards.get(key);
        if (card?.source !== source || usedCards.has(card)) card = undefined;
        if (!card && !view.live) {
          // A live segment and its settled row use different core indices.
          // Only adopt a frame from the same stream or the same visible user turn.
          card = [...cards.values()].find(old => old.view.live && !usedCards.has(old) && old.source === source
            && ((view.stream && old.view.stream === view.stream) || (view.user && old.view.user === view.user)));
        }
        card ??= makeCard(view, source);
        card.view = view;
        next.set(key, card);
        usedCards.add(card);
        place(card, view.body, available[position]?.parentElement, usedSlots, usedSources);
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
      const rect = card.slot.getBoundingClientRect();
      if (fullscreen !== card) {
        card.node.hidden = !rect.width;
        if (!rect.width) continue;
        card.node.style.left = `${rect.left - origin.left}px`;
        card.node.style.top = `${rect.top - origin.top}px`;
        card.node.style.width = `${rect.width}px`;
        card.slot.style.height = `${card.node.offsetHeight}px`;
      }
    }
  }

  function scheduleLayout() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(layout);
  }

  const layoutObserver = new ResizeObserver(scheduleLayout);
  layoutObserver.observe(transcript);
  layoutObserver.observe(scroller);
  window.addEventListener('resize', scheduleLayout);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && fullscreen && !fullscreen.node.hasAttribute('popover')) leaveFullscreen();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && fullscreen) leaveFullscreen();
  });
  new MutationObserver(scheduleScan).observe(transcript, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['data-raw-text', 'hidden', 'open', 'aria-hidden'],
  });
  new MutationObserver(() => {
    for (const card of cards.values()) sendTheme(card);
  }).observe(document.documentElement, {attributes: true, attributeFilter: ['class']});
  document.addEventListener(liveEvent, event => {
    const view = event.detail;
    if (view.body) liveBodies.set(view.body, view);
    liveProse.set(`live-prose:${view.streamId}:${view.segment}`, view);
    scheduleScan();
  });
  document.documentElement.dataset.hermesUiHtml = '1';
  scheduleScan();
})();
