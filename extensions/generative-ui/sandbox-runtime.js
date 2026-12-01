'use strict';

(() => {
  const {
    create, setAttribute, loadMarkup, getProperty, setProperty, HTML, SVG, maxNodes,
  } = HermesPreviewDom;
  const root = document.getElementById('hermes-preview');
  const sourceLimit = 262144;
  const events = new Set(['click', 'input', 'change', 'keydown', 'keyup', 'pointerenter',
    'pointerleave', 'pointerdown', 'pointerup', 'pointermove', 'focus', 'blur']);
  const drawMethods = new Set(('save restore beginPath closePath moveTo lineTo rect roundRect arc arcTo ellipse ' +
    'bezierCurveTo quadraticCurveTo clearRect fillRect strokeRect fill stroke clip fillText strokeText ' +
    'translate rotate scale transform setTransform resetTransform setLineDash').split(' '));
  const drawProperties = new Set(('fillStyle strokeStyle lineWidth lineCap lineJoin miterLimit globalAlpha ' +
    'globalCompositeOperation font textAlign textBaseline direction shadowColor shadowBlur shadowOffsetX ' +
    'shadowOffsetY lineDashOffset').split(' '));

  // This source runs in QuickJS. Host values enter it only as bounded JSON.
  const guest = String.raw`
    (() => {
      const host = globalThis.__hermesHost;
      delete globalThis.__hermesHost;
      const call = (op, ...args) => {
        const response = JSON.parse(host(op, JSON.stringify(args)));
        if (!response.ok) throw new Error("Unsupported or oversized visual operation");
        return response.value;
      };
      const SVG = 'http://www.w3.org/2000/svg';
      const elements = new Map(), callbacks = new Map();
      let callbackId = 0;
      const register = (callback, once = false) => {
        if (typeof callback !== 'function') throw new TypeError('Expected function');
        const id = ++callbackId;
        callbacks.set(id, {callback, once});
        return id;
      };
      const wrap = id => {
        if (!id) return null;
        if (!elements.has(id)) elements.set(id, new Element(id));
        return elements.get(id);
      };
      const kebab = name => name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
      class CanvasGradient {
        constructor(type, args) { this.type = type; this.args = args; this.stops = []; }
        addColorStop(offset, color) { this.stops.push([Number(offset), String(color)]); }
      }
      class Element {
        constructor(id) {
          this._id = id;
          this._events = new Map();
          this.style = new Proxy({
            setProperty: (name, value) => call('style', id, String(name), String(value)),
            }, {
            set: (_, name, value) => { call('style', id, kebab(name), String(value)); return true; },
          });
          this.dataset = new Proxy(Object.create(null), {
            get: (_, name) => this.getAttribute('data-' + kebab(name)) ?? undefined,
            set: (_, name, value) => { this.setAttribute('data-' + kebab(name), value); return true; },
          });
          this.classList = {
            add: (...tokens) => call('class', id, 'add', tokens.map(String)),
            remove: (...tokens) => call('class', id, 'remove', tokens.map(String)),
            contains: token => call('class', id, 'contains', [String(token)]),
            toggle: (token, ...force) => call('class', id, 'toggle', [String(token), ...force.map(Boolean)]),
          };
        }
        setAttribute(name, value) { call('attribute', this._id, String(name), String(value)); }
        getAttribute(name) { return call('getAttribute', this._id, String(name)); }
        removeAttribute(name) { call('removeAttribute', this._id, String(name)); }
        hasAttribute(name) { return this.getAttribute(name) !== null; }
        closest(selector) { return wrap(call('closest', this._id, String(selector))); }
        querySelector(selector) { return wrap(call('query', this._id, String(selector))); }
        querySelectorAll(selector) { return call('queryAll', this._id, String(selector)).map(wrap); }
        append(...nodes) {
          for (const node of nodes) {
            if (node instanceof Element) this.appendChild(node);
            else call('appendText', this._id, String(node));
          }
        }
        appendChild(node) { call('append', this._id, node._id); return node; }
        replaceChildren(...nodes) { this.textContent = ''; this.append(...nodes); }
        remove() { call('remove', this._id); }
        focus() { call('focus', this._id); }
        get children() { return call('children', this._id).map(wrap); }
        get firstElementChild() { return this.children[0] || null; }
        get clientWidth() { return call('dimension', this._id, 'clientWidth'); }
        get clientHeight() { return call('dimension', this._id, 'clientHeight'); }
        get width() { return call('dimension', this._id, 'width'); }
        set width(value) { this.setAttribute('width', value); }
        get height() { return call('dimension', this._id, 'height'); }
        set height(value) { this.setAttribute('height', value); }
        get innerHTML() { return call('markup', this._id); }
        set innerHTML(value) { call('setMarkup', this._id, String(value)); }
        addEventListener(type, cb) {
          if (typeof cb !== 'function') return;
          let mapping = this._events.get(type);
          if (!mapping) { mapping = new Map(); this._events.set(type, mapping); }
          if (mapping.has(cb)) return;
          const id = register(cb);
          call('listen', this._id, String(type), id);
          mapping.set(cb, id);
        }
        removeEventListener(type, cb) {
          const mapping = this._events.get(type);
          if (!mapping?.has(cb)) return;
          const id = mapping.get(cb);
          call('unlisten', id);
          callbacks.delete(id);
          mapping.delete(cb);
        }
        getContext(kind) {
          if (kind !== '2d' || !call('canvas', this._id)) return null;
          if (!this._canvas) {
            const id = this._id;
            this._canvas = new Proxy({canvas:this}, {
              get: (target, key) => {
                if (key in target) return target[key];
                if (key === 'createLinearGradient' || key === 'createRadialGradient') {
                  return (...args) => new CanvasGradient(key, args.map(Number));
                }
                return (...args) => call('draw', id, String(key), args);
              },
              set: (_, key, value) => { call('drawingProperty', id, String(key), value); return true; },
            });
          }
          return this._canvas;
        }
      }
      for (const name of ['value','checked','disabled','className','id','textContent']) {
        Object.defineProperty(Element.prototype, name, {
          get() { return call('property', this._id, name); },
          set(value) { call('setProperty', this._id, name, value); },
        });
      }
      for (const type of ['click','input','change','keydown','pointerenter','pointerleave','pointerdown','pointermove']) {
        const key = 'on' + type;
        Object.defineProperty(Element.prototype, key, {
          get() { return this['_'+key] || null; },
          set(cb) {
            this.removeEventListener(type, this['_'+key]);
            this['_'+key] = cb;
            this.addEventListener(type, cb);
          },
        });
      }
      const body = wrap(1);
      const ready = [];
      const document = {
        body,
        readyState: 'loading',
        getElementById: name => wrap(call('byId', String(name))),
        querySelector: selector => body.querySelector(selector),
        querySelectorAll: selector => body.querySelectorAll(selector),
        createElement: name => wrap(call('create', String(name).toLowerCase(), null)),
        createElementNS: (namespace, name) => namespace === SVG ? wrap(call('create', String(name), SVG)) : null,
        addEventListener: (type, cb) => {
          if (type === 'DOMContentLoaded' && typeof cb === 'function' && document.readyState === 'loading') ready.push(cb);
          if (type !== 'DOMContentLoaded') body.addEventListener(type, cb);
        },
      };
      const schedule = (kind, cb, duration) => {
        const id = register(cb, kind !== 'interval');
        call('schedule', kind, id, duration);
        return id;
      };
      const cancel = id => { callbacks.delete(id); call('cancel', id); };
      Object.assign(globalThis, {
        document,
        window: globalThis,
        self: globalThis,
        setTimeout: (cb, duration) => schedule('timeout', cb, Number(duration) || 0),
        setInterval: (cb, duration) => schedule('interval', cb, Number(duration) || 0),
        clearTimeout: cancel,
        clearInterval: cancel,
        requestAnimationFrame: cb => schedule('frame', cb, 0),
        cancelAnimationFrame: cancel,
        performance: {now: () => call('time')},
        console: {log(){},warn(){},error(){}},
      });
      Object.defineProperty(globalThis, '__hermesEvent', {value(id, json) {
        const entry = callbacks.get(id);
        if (!entry) return;
        if (entry.once) callbacks.delete(id);
        const data = JSON.parse(json);
        if (!data || typeof data !== 'object') { entry.callback(data); return; }
        const target = wrap(data.target);
        const currentTarget = wrap(data.currentTarget);
        entry.callback.call(currentTarget, {
          ...data, target, currentTarget,
          preventDefault() { call('eventControl', 'preventDefault'); },
          stopPropagation() { call('eventControl', 'stopPropagation'); },
        });
      }});
      Object.defineProperty(globalThis, '__hermesReady', {value() {
        document.readyState = 'complete';
        for (const fn of ready.splice(0)) fn({type:'DOMContentLoaded'});
      }});
    })();
  `;

  function startGuest(engine, scripts) {
    const runtime = engine.newRuntime();
    runtime.setMemoryLimit(24 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    const vm = runtime.newContext();
    const nodes = [null, root];
    const identifiers = new WeakMap([[root, 1]]);
    const listeners = new Map();
    const timers = new Map();
    const contexts = new WeakMap();
    let canvasCount = 0;
    let markupRemaining = 2 * 1024 * 1024;
    let activeEvent = null;
    let deadline = 0;
    let budget = 0;
    let stopped = false;
    runtime.setInterruptHandler(() => performance.now() > deadline);

    function id(node) {
      if (!node) return null;
      if (identifiers.has(node)) return identifiers.get(node);
      if (nodes.length > maxNodes) throw new RangeError('Too many visual nodes');
      nodes.push(node);
      identifiers.set(node, nodes.length - 1);
      return nodes.length - 1;
    }

    function node(number) {
      if (!Number.isInteger(number) || !nodes[number]) throw new RangeError('Unknown visual node');
      return nodes[number];
    }

    function teardown() {
      if (stopped) return;
      stopped = true;
      for (const remove of listeners.values()) remove();
      for (const cancel of timers.values()) cancel();
      listeners.clear();
      timers.clear();
      vm.dispose();
      runtime.dispose();
    }
    window.addEventListener('pagehide', teardown, {once:true});

    function run(action) {
      if (stopped) return false;
      deadline = performance.now() + 55;
      budget = 2400;
      const result = action();
      if (result.error) {
        result.error.dispose();
        console.warn('[Hermes Generative UI] Generated script stopped.');
        teardown();
        return false;
      }
      result.value.dispose();
      const jobs = runtime.executePendingJobs(20);
      if (jobs.error) jobs.error.dispose();
      if (jobs.error || runtime.hasPendingJob()) {
        console.warn('[Hermes Generative UI] Generated script exceeded the job limit.');
        teardown();
        return false;
      }
      return true;
    }

    function emit(cid, value) {
      run(() => vm.newNumber(cid).consume(callback => vm.newString(JSON.stringify(value)).consume(payload =>
        vm.getProp(vm.global, '__hermesEvent').consume(fn => vm.callFunction(fn, vm.undefined, callback, payload)))));
    }

    function schedule(kind, cid, duration) {
      if (timers.size >= 24 || timers.has(cid)) throw new RangeError('Too many visual timers');
      if (kind === 'frame') {
        const request = requestAnimationFrame(time => { timers.delete(cid); emit(cid, time); });
        timers.set(cid, () => cancelAnimationFrame(request));
      } else if (kind === 'timeout' || kind === 'interval') {
        const delay = Math.min(60000, Math.max(16, Number(duration) || 0));
        if (kind === 'timeout') {
          const request = setTimeout(() => { timers.delete(cid); emit(cid, null); }, delay);
          timers.set(cid, () => clearTimeout(request));
        } else {
          const request = setInterval(() => emit(cid, null), delay);
          timers.set(cid, () => clearInterval(request));
        }
      }
    }

    function listen(el, type, cid) {
      if (!events.has(type) || listeners.size >= 180 || listeners.has(cid)) throw new RangeError('Invalid event');
      const listener = event => {
        if (type === 'pointermove' && performance.now() < (listener.last || 0) + 32) return;
        listener.last = performance.now();
        const target = event.target instanceof Element && root.contains(event.target) ? event.target : el;
        activeEvent = event;
        try {
          emit(cid, {type, target:id(target), currentTarget:id(el), key:event.key,
            clientX:event.clientX, clientY:event.clientY, offsetX:event.offsetX, offsetY:event.offsetY});
        } finally {
          activeEvent = null;
        }
      };
      el.addEventListener(type, listener);
      listeners.set(cid, () => el.removeEventListener(type, listener));
    }

    function select(el, selector, all) {
      if (selector.length > 256) throw new RangeError('Selector is too long');
      return all ? Array.from(el.querySelectorAll(selector), id) : id(el.querySelector(selector));
    }

    function drawingProperty(context, name, value) {
      if (['string','number'].includes(typeof value)) {
        context[name] = value;
      } else if (value && (name === 'fillStyle' || name === 'strokeStyle')) {
        const {type, args, stops} = value;
        if ((type !== 'createLinearGradient' && type !== 'createRadialGradient') ||
            !Array.isArray(args) || args.length !== (type === 'createLinearGradient' ? 4 : 6) ||
            !args.every(Number.isFinite) || !Array.isArray(stops) || stops.length > 32) return;
        const gradient = context[type](...args);
        for (const [offset, color] of stops) gradient.addColorStop(offset, color);
        context[name] = gradient;
      }
    }

    function operation(op, args) {
      if (--budget < 0 || performance.now() > deadline) throw new RangeError('Too many visual operations');
      const [a,b,c] = args;
      switch (op) {
        case 'byId': {
          const found = document.getElementById(a);
          return found !== root && root.contains(found) ? id(found) : null;
        }
        case 'create': return id(create(a, b === SVG ? SVG : HTML));
        case 'schedule': return schedule(a, b, c);
        case 'cancel': timers.get(a)?.(); return timers.delete(a);
        case 'unlisten': listeners.get(a)?.(); return listeners.delete(a);
        case 'eventControl':
          if (a === 'preventDefault') activeEvent?.preventDefault();
          if (a === 'stopPropagation') activeEvent?.stopPropagation();
          return null;
        case 'time': return performance.now();
      }
      const el = node(a);
      switch (op) {
        case 'query': return select(el, b, false);
        case 'queryAll': return select(el, b, true);
        case 'closest': {
          if (b.length > 256) throw new RangeError('Selector is too long');
          const found = el.closest(b);
          return root.contains(found) ? id(found) : null;
        }
        case 'children': return Array.from(el.children, id);
        case 'append': {
          const child = node(b);
          if (child !== root) el.append(child);
          return null;
        }
        case 'appendText':
        case 'setMarkup':
          markupRemaining -= b.length;
          if (markupRemaining < 0) throw new RangeError('Too much generated preview markup');
          if (op === 'appendText') el.append(document.createTextNode(b));
          else loadMarkup(el, b);
          return null;
        case 'remove': if (el !== root) el.remove(); return null;
        case 'focus': el.focus?.({preventScroll:true}); return null;
        case 'property': return getProperty(el, b);
        case 'setProperty': setProperty(el, b, c); return null;
        case 'attribute': setAttribute(el, b, c); return null;
        case 'getAttribute': return el.getAttribute(b);
        case 'removeAttribute': el.removeAttribute(b); return null;
        case 'markup': return el.innerHTML;
        case 'style': if (/^(?:--[\w-]+|[a-z][a-z-]+)$/.test(b)) el.style.setProperty(b, c); return null;
        case 'class':
          if (['add','remove','contains','toggle'].includes(b) && Array.isArray(c)) return el.classList[b](...c);
          return null;
        case 'listen': return listen(el, b, c);
        case 'dimension':
          return ['width','height','clientWidth','clientHeight'].includes(b) ? Number(el[b]) || 0 : null;
        case 'canvas': {
          if (el.localName !== 'canvas') return false;
          if (contexts.has(el)) return true;
          if (canvasCount >= 4) throw new RangeError('Too many visual canvases');
          const context = el.getContext('2d');
          if (context) {
            contexts.set(el, context);
            canvasCount += 1;
          }
          return Boolean(context);
        }
        case 'draw': {
          const context = contexts.get(el);
          if (!context || !Array.isArray(c) || c.length >= 20) return null;
          if (b === 'measureText') return {width: context.measureText(c[0]).width};
          if (drawMethods.has(b)) context[b](...c);
          return null;
        }
        case 'drawingProperty': {
          const context = contexts.get(el);
          if (context && drawProperties.has(b)) drawingProperty(context, b, c);
          return null;
        }
        default: throw new TypeError('Unknown visual operation');
      }
    }

    const bridge = vm.newFunction('__hermesHost', (op, args) => {
      try {
        if (vm.typeof(op) !== 'string' || vm.typeof(args) !== 'string') throw new TypeError('Expected JSON');
        const text = vm.getString(args);
        if (text.length > sourceLimit) throw new RangeError('Oversized visual operation');
        budget -= text.length / 128;
        const value = operation(vm.getString(op), JSON.parse(text));
        return vm.newString(JSON.stringify({ok:true, value:value ?? null}));
      } catch {
        return vm.newString('{"ok":false}');
      }
    });
    vm.setProp(vm.global, '__hermesHost', bridge);
    bridge.dispose();

    if (!run(() => vm.evalCode(guest, 'webui-visual-api.js'))) return;
    for (const [index, script] of scripts.entries()) {
      if (!run(() => vm.evalCode(script, 'widget-' + (index + 1) + '.js'))) return;
    }
    run(() => vm.getProp(vm.global, '__hermesReady').consume(fn => vm.callFunction(fn, vm.undefined)));
  }

  function applyTheme({theme, appearance}) {
    const html = document.documentElement;
    html.dataset.theme = theme;
    html.style.setProperty('--ui-background', appearance.background);
    html.style.setProperty('--ui-foreground', appearance.foreground);
    html.style.fontFamily = appearance.fontFamily;
    html.style.fontSize = appearance.fontSize;
    html.style.lineHeight = appearance.lineHeight;
  }

  function measure(port) {
    let pending = false;
    let last = -1;
    function report() {
      pending = false;
      const height = Math.ceil(Math.max(document.body.getBoundingClientRect().height, document.body.scrollHeight));
      if (last !== height) {
        last = height;
        port.postMessage({type:'resize', height});
      }
    }
    new ResizeObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(report);
    }).observe(document.body);
    report();
  }

  function connect(event) {
    // The URL origin remains available on Location in an opaque sandbox.
    if (event.source !== parent || event.origin !== location.origin ||
        event.data?.type !== 'connect-preview' || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    const port = event.ports[0];
    let rendered = false;
    port.onmessage = async ({data}) => {
      if (data?.type === 'theme') {
        applyTheme(data);
      } else if (!rendered && data?.type === 'render') {
        rendered = true;
        try {
          if (typeof data.source !== 'string' || data.source.length > sourceLimit) throw new RangeError();
          applyTheme(data);
          const scripts = loadMarkup(root, data.source, true);
          if (scripts.length) {
            try {
              startGuest(await HermesPreviewVM.load(), scripts);
            } catch {
              console.warn('[Hermes Generative UI] Script runtime unavailable.');
            }
          }
          measure(port);
          port.postMessage({type:'ready'});
        } catch {
          console.warn('[Hermes Generative UI] Could not initialize generated content.');
          port.postMessage({type:'unavailable'});
        }
      }
    };
    port.postMessage({type:'connected'});
  }

  window.addEventListener('message', connect);
})();
