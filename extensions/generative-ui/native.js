'use strict';

(() => {
  function boot(info) {
    const port = window.__hermesNativePort;
    delete window.__hermesNativePort;
    const html = document.documentElement;
    let viewportWidth = -1;
    let viewportHeight = -1;
    let lastHeight = -1;
    let logCount = 0;
    const stringify = value => {
      if (value instanceof Error) return value.message;
      if (typeof value === 'string') return value;
      try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
    };
    const report = (level, values, line) => {
      if (logCount++ >= 40) return;
      const message = values.slice(0, 6).map(stringify).join(' ').slice(0, 600);
      port.postMessage({type:'diagnostic', level, message, line});
    };
    for (const level of ['log', 'info', 'warn', 'error']) {
      const original = console[level].bind(console);
      console[level] = (...args) => { original(...args); report(level, args); };
    }
    window.addEventListener('error', event => {
      report('error', [event.message || 'Resource could not load'], event.lineno);
    }, true);
    window.addEventListener('unhandledrejection', event => report('error', [event.reason]));
    document.addEventListener('securitypolicyviolation', event => {
      report('warn', ['Blocked resource (' + event.effectiveDirective + ')']);
    });

    const aliases = {
      background: ['--ui-background','--bg'], foreground: ['--ui-foreground','--fg'],
      muted: ['--ui-muted','--muted'], border: ['--ui-border','--border'], accent: ['--ui-accent','--accent'],
    };
    function appearance({theme, appearance}) {
      html.dataset.theme = theme;
      html.style.colorScheme = theme;
      for (const [source, names] of Object.entries(aliases)) {
        if (appearance[source]) for (const name of names) html.style.setProperty(name, appearance[source]);
      }
      for (const name of ['fontFamily','fontSize','lineHeight']) {
        if (appearance[name]) html.style[name] = appearance[name];
      }
    }
    function measure() {
      const width = html.clientWidth;
      // A height-only change is the parent applying our last report. Do not
      // echo any growth caused by viewport-relative CSS back to the parent.
      const resizedByParent = viewportWidth === width && viewportHeight !== innerHeight;
      if (width !== viewportWidth) html.style.setProperty('--ui-width', width + 'px');
      viewportWidth = width;
      viewportHeight = innerHeight;
      const body = document.body;
      const box = body.getBoundingClientRect();
      const margin = parseFloat(getComputedStyle(body).marginBottom) || 0;
      const height = Math.max(0, Math.ceil(Math.max(box.bottom + margin, box.top + body.scrollHeight) + scrollY));
      if (lastHeight !== height) {
        lastHeight = height;
        if (!info.inlineFlow || !resizedByParent) port.postMessage({type:'resize', height});
      }
    }
    if (info.inlineFlow) html.style.setProperty('overflow-y', 'hidden', 'important');
    port.onmessage = ({data}) => { if (data?.type === 'theme') appearance(data); };
    appearance(info);

    const data = new Map(Object.entries(info.storage || {}));
    function save() { port.postMessage({type:'storage', values:Object.fromEntries(data)}); }
    Object.defineProperty(window, 'localStorage', {value: {
      get length() { return data.size; },
      key: index => [...data.keys()][index] ?? null,
      getItem: key => data.get(String(key)) ?? null,
      setItem(key, value) {
        key = String(key);
        value = String(value);
        const previous = data.get(key);
        data.set(key, value);
        if (key.length > 150 || data.size > 64 || JSON.stringify(Object.fromEntries(data)).length > 16384) {
          if (previous === undefined) data.delete(key);
          else data.set(key, previous);
          throw new DOMException('Preview storage exceeds 16 KiB', 'QuotaExceededError');
        }
        save();
      },
      removeItem(key) { data.delete(String(key)); save(); },
      clear() { data.clear(); save(); },
    }});

    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      const key = assetName(url);
      const target = key !== null && Object.hasOwn(info.files, key) ? info.files[key] : null;
      if (target) {
        if ((options?.method || input.method || 'GET').toUpperCase() !== 'GET') {
          return Promise.resolve(new Response(null, {status:405}));
        }
        return nativeFetch(target);
      }
      if (key !== null) return Promise.resolve(new Response(null, {status:404}));
      return nativeFetch(input, options);
    };

    function assetName(value) {
      const base = 'https://hermes-artifact.invalid/';
      try {
        const url = new URL(value, base);
        if (url.origin !== new URL(base).origin || value.startsWith('/')) return null;
        return decodeURIComponent(url.pathname.slice(1));
      } catch { return null; }
    }
    document.addEventListener('DOMContentLoaded', () => {
      new ResizeObserver(measure).observe(document.body);
      window.addEventListener('resize', measure);
      measure();
      port.postMessage({type:'ready'});
    }, {once:true});
    html.style.setProperty('--ui-width', innerWidth + 'px');
  }

  function buildFiles(files) {
    const blobs = Object.create(null);
    const originals = Object.create(null);
    const assetURL = (path, parent = '') => {
      const base = 'https://hermes-artifact.invalid/';
      try {
        const parsed = new URL(path, new URL(parent, base));
        if (parsed.origin !== new URL(base).origin || path.startsWith('/')) return null;
        return blobs[decodeURIComponent(parsed.pathname.slice(1))];
      } catch { return null; }
    };
    const css = (text, parent) => text.replace(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/gi,
      (match, a, b, c) => {
        const path = a ?? b ?? c;
        if (path.startsWith('#')) return match;
        const url = assetURL(path, parent);
        return url ? 'url("' + url + '")' : match;
      });
    for (const [name, file] of Object.entries(files)) {
      const bytes = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0));
      originals[name] = {bytes, type:file.type};
      if (file.type !== 'text/css') blobs[name] = URL.createObjectURL(new Blob([bytes], {type:file.type}));
    }
    for (const [name, file] of Object.entries(originals)) {
      if (file.type === 'text/css') {
        blobs[name] = URL.createObjectURL(new Blob([css(new TextDecoder().decode(file.bytes), name)], {type:file.type}));
      }
    }
    return {blobs, assetURL, css};
  }

  function markup({source, files, storage, ...appearance}) {
    const content = new DOMParser().parseFromString(source, 'text/html');
    const assets = buildFiles(files);
    for (const node of content.querySelectorAll('base, meta[http-equiv]')) node.remove();
    for (const node of content.querySelectorAll('[src], [href], [poster], [style], style')) {
      for (const attr of ['src','href','poster']) {
        const value = node.getAttribute(attr);
        const url = value && assets.assetURL(value);
        if (url) node.setAttribute(attr, url);
      }
      if (node.hasAttribute('style')) node.setAttribute('style', assets.css(node.getAttribute('style')));
      if (node.localName === 'style') node.textContent = assets.css(node.textContent);
    }
    const script = content.createElement('script');
    const json = JSON.stringify({...appearance, files:assets.blobs, storage}).replaceAll('<', '\\u003c');
    script.textContent = '(' + boot.toString() + ')(' + json + ');';
    const style = content.createElement('style');
    style.textContent = `
      :root { --ui-background:#fff; --ui-foreground:#24292f; font:14px/1.5 system-ui,sans-serif; }
      :root[data-theme=dark] { --ui-background:#16191e; --ui-foreground:#e6e9ef; }
      body { display:flow-root; margin:0; color:var(--ui-foreground); overflow-wrap:anywhere; }
      :where(img, svg, canvas) { max-width:100%; }
    `;
    content.head.prepend(script, style);
    return '<!doctype html>' + content.documentElement.outerHTML;
  }

  function connect(event) {
    if (event.source !== parent || event.origin !== location.origin ||
        event.data?.type !== 'connect-preview' || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    const port = event.ports[0];
    port.onmessage = ({data}) => {
      if (data?.type !== 'render') return;
      try {
        const source = markup({files:{}, ...data});
        document.open();
        window.__hermesNativePort = port;
        document.write(source);
        document.close();
      } catch {
        port.postMessage({type:'unavailable'});
      }
    };
    port.postMessage({type:'connected'});
  }
  window.addEventListener('message', connect);
})();
