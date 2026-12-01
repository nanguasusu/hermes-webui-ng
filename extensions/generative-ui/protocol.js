(() => {
  'use strict';

  // Other fences also have to be consumed so a Markdown example cannot start a UI block.
  function inspect(markdown, settled) {
    const closed = [];
    let fence = null;
    const lines = /[^\r\n]*(?:\r\n|[\r\n]|$)/g;
    for (const match of markdown.matchAll(lines)) {
      if (!match[0]) break;
      const line = match[0].replace(/[\r\n]+$/, '');
      const complete = match[0].length > line.length;
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (!marker) continue;
      const [, run, info] = marker;
      if (fence) {
        if (run[0] !== fence.char || run.length < fence.length || info.trim()) continue;
        if (!complete && !settled) break;
        if (fence.ui) closed.push(markdown.slice(fence.start, match.index));
        fence = null;
      } else if (complete && (run[0] !== '`' || !info.includes('`'))) {
        fence = {
          char: run[0],
          length: run.length,
          start: match.index + match[0].length,
          ui: run[0] === '`' && info.trim() === 'ui-html',
        };
      }
    }
    return {
      closed,
      pending: !settled && fence?.ui ? markdown.slice(fence.start) : null,
    };
  }

  function blocks(markdown, settled) {
    return inspect(markdown, settled).closed;
  }

  window.HermesUiHtmlProtocol = Object.freeze({inspect, blocks});
})();
