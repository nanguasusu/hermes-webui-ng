import {createServer} from 'node:http';

const chrome = 'http://127.0.0.1:9334';
let fitted;
let browserConnection;
let mutation = Promise.resolve();

async function chromeJSON(path) {
  const response = await fetch(chrome + path, {signal: AbortSignal.timeout(2000), redirect: 'error'});
  if (!response.ok) throw new Error('Chrome debugging endpoint unavailable');
  return response.json();
}

async function activePage() {
  // /json/list is ordered by last activity, not by what the user sees: a tab created
  // over CDP can sit first while it is hidden. Ask each page whether it is visible.
  const pages = (await chromeJSON('/json/list')).filter(target => target.type === 'page');
  const visible = await Promise.all(pages.map(async page => {
    try {
      const connection = await connect('/devtools/page/' + encodeURIComponent(page.id));
      try {
        const {result} = await connection.send('Runtime.evaluate', {
          expression: 'document.visibilityState === "visible"',
          returnByValue: true,
        });
        return result?.value === true ? page : undefined;
      } finally {
        connection.socket.close();
      }
    } catch {
      return undefined;
    }
  }));
  return visible.find(Boolean);
}

async function connect(path) {
  const socket = new WebSocket('ws://127.0.0.1:9334' + path);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('Chrome connection timed out'));
    }, 2500);
    socket.addEventListener('open', () => {
      clearTimeout(timeout);
      resolve();
    }, {once: true});
    socket.addEventListener('error', () => {
      clearTimeout(timeout);
      reject(new Error('Chrome connection failed'));
    }, {once: true});
  });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
  });
  socket.addEventListener('close', () => {
    for (const complete of pending.values()) complete({error: {message: 'Chrome tab closed'}});
  });

  return {
    socket,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) {
          reject(new Error('Chrome tab closed'));
          return;
        }
        const id = ++nextId;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Chrome command timed out: ' + method));
        }, 2500);
        pending.set(id, ({result, error}) => {
          clearTimeout(timeout);
          pending.delete(id);
          if (error) reject(new Error(error.message));
          else resolve(result);
        });
        socket.send(JSON.stringify({id, method, params}));
      });
    },
  };
}

function getBrowser() {
  if (!browserConnection) {
    const opening = chromeJSON('/json/version').then(async version => {
      const browser = await connect(new URL(version.webSocketDebuggerUrl).pathname);
      browser.version = version.Browser;
      browser.socket.addEventListener('close', () => {
        if (browserConnection === opening) browserConnection = undefined;
      }, {once: true});
      return browser;
    }).catch(error => {
      if (browserConnection === opening) browserConnection = undefined;
      throw error;
    });
    browserConnection = opening;
  }
  return browserConnection;
}

// 控制器不保留常驻 CDP 连接，否则空闲回收会把它当成"有人在用"，
// Chrome 就永远不会休眠。手机模式生效期间（fitted）例外：恢复窗口还要用它。
function closeBrowser() {
  if (!browserConnection) return;
  const opening = browserConnection;
  browserConnection = undefined;
  opening.then(browser => browser.socket.close()).catch(() => {});
}

async function reset(session) {
  await session.send('Emulation.clearDeviceMetricsOverride');
  await session.send('Emulation.setTouchEmulationEnabled', {enabled: false});
  await session.send('Emulation.setUserAgentOverride', {userAgent: ''});
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForBounds(browser, windowId, matches) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const {bounds} = await browser.send('Browser.getWindowBounds', {windowId});
    if (matches(bounds)) return bounds;
    await delay(50);
  }
  throw new Error('Chrome window did not finish resizing');
}

async function waitForViewport(page, portrait) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const {result: {value: viewport}} = await page.send('Runtime.evaluate', {
      expression: '({width: innerWidth, height: innerHeight})', returnByValue: true,
    });
    if (viewport.width > 0 && viewport.width <= portrait.width &&
        viewport.height > 0 && viewport.height <= portrait.height) return viewport;
    await delay(50);
  }
  throw new Error('Chrome page did not follow the window resize');
}

async function makeNormal(browser, windowId, state) {
  if (state !== 'normal') {
    await browser.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'normal'}});
    await waitForBounds(browser, windowId, bounds => bounds.windowState === 'normal');
  }
}

async function restoreWindow(fit) {
  const {browser, windowId, savedBounds, savedState} = fit;
  const {bounds} = await browser.send('Browser.getWindowBounds', {windowId});
  await makeNormal(browser, windowId, bounds.windowState);
  const {left, top, width, height} = savedBounds;
  await browser.send('Browser.setWindowBounds', {windowId, bounds: {left, top, width, height}});
  await waitForBounds(browser, windowId, bounds => (
    Math.abs(bounds.left - left) <= 4 && Math.abs(bounds.top - top) <= 4 &&
    Math.abs(bounds.width - width) <= 4 && Math.abs(bounds.height - height) <= 4
  ));
  if (savedState !== 'normal') {
    await browser.send('Browser.setWindowBounds', {windowId, bounds: {windowState: savedState}});
    await waitForBounds(browser, windowId, bounds => bounds.windowState === savedState);
  }
}

async function release(fit) {
  if (fitted === fit) fitted = undefined;
  try {
    if (fit.page.socket.readyState === WebSocket.OPEN) await reset(fit.page);
  } finally {
    try {
      if (fit.savedBounds) await restoreWindow(fit);
    } finally {
      fit.page.socket.close();
    }
  }
}

async function currentMode(tab) {
  if (!tab) return {available: false, mobile: false};
  const browser = await getBrowser();
  const {windowId, bounds} = await browser.send('Browser.getWindowForTarget', {targetId: tab.id});
  const mobile = fitted?.windowId === windowId;
  if (bounds.windowState === 'minimized') return {available: false, mobile};
  const {left, top, width, height} = bounds;
  return {available: true, mobile, crop: {left, top, width, height}};
}

async function toggle() {
  const tab = await activePage();
  if (!tab) return {available: false, mobile: false};

  if (fitted) {
    const mode = await currentMode(tab);
    await release(fitted);
    if (mode.mobile) return currentMode(tab);
  }

  const browser = await getBrowser();
  const major = browser.version.split('/')[1].split('.')[0];
  const page = await connect('/devtools/page/' + encodeURIComponent(tab.id));
  let fit;
  try {
    const {result: {value: screen}} = await page.send('Runtime.evaluate', {
      expression: '({visible: document.visibilityState === "visible", workLeft: screen.availLeft, workTop: screen.availTop, workWidth: screen.availWidth, workHeight: screen.availHeight})',
      returnByValue: true,
    });
    if (!screen.visible) {
      page.socket.close();
      return {available: false, mobile: false};
    }
    const {windowId, bounds: original} = await browser.send('Browser.getWindowForTarget', {targetId: tab.id});
    fit = {browser, page, windowId, savedState: original.windowState};
    await makeNormal(browser, windowId, original.windowState);
    const {bounds: savedBounds} = await browser.send('Browser.getWindowBounds', {windowId});
    fit.savedBounds = savedBounds;

    const targetWidth = 390;
    const targetHeight = screen.workHeight - 8;
    await browser.send('Browser.setWindowBounds', {windowId, bounds: {
      left: Math.round(screen.workLeft + (screen.workWidth - targetWidth) / 2),
      top: screen.workTop, width: targetWidth, height: targetHeight,
    }});
    const portrait = await waitForBounds(browser, windowId, bounds => (
      bounds.width <= 560 && Math.abs(bounds.height - targetHeight) <= 8
    ));
    const left = Math.round(screen.workLeft + (screen.workWidth - portrait.width) / 2);
    await browser.send('Browser.setWindowBounds', {windowId, bounds: {left}});
    await waitForBounds(browser, windowId, bounds => Math.abs(bounds.left - left) <= 2);

    const viewport = await waitForViewport(page, portrait);
    await page.send('Emulation.setDeviceMetricsOverride', {
      ...viewport, deviceScaleFactor: 2, mobile: true,
    });
    await page.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5});
    await page.send('Emulation.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + major + '.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      userAgentMetadata: {
        brands: [{brand: 'Chromium', version: major}, {brand: 'Google Chrome', version: major}],
        mobile: true, platform: 'Android', platformVersion: '13.0.0',
        architecture: 'arm', model: '', bitness: '64',
      },
    });
    fitted = fit;
    page.socket.addEventListener('close', () => {
      if (fitted === fit) {
        mutation = mutation.then(() => fitted === fit ? release(fit) : undefined)
          .catch(error => console.error('Restore closed tab window:', error.message));
      }
    }, {once: true});
    return await currentMode(tab);
  } catch (error) {
    if (fit) await release(fit);
    else page.socket.close();
    throw error;
  }
}

const server = createServer(async (request, response) => {
  function reply(status, body) {
    response.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    response.end(JSON.stringify(body));
  }
  if (request.url !== '/mobile-mode') return reply(404, {error: '未找到'});
  if (request.method !== 'GET' && request.method !== 'POST') return reply(405, {error: '不支持的请求'});
  try {
    if (request.method === 'POST') {
      const current = mutation.then(toggle);
      mutation = current.catch(() => {});
      const result = await current;
      return reply(result.available ? 200 : 409, result);
    }
    return reply(200, await currentMode(await activePage()));
  } catch (error) {
    console.error('Browser mobile mode:', error.message);
    return reply(503, {error: '暂时无法切换 Chrome'});
  } finally {
    if (!fitted) closeBrowser();
  }
});

server.listen('/run/hermes-browser-mode/control.sock');
process.once('SIGTERM', () => {
  server.close();
  mutation.then(async () => {
    try {
      if (fitted) await release(fitted);
    } finally {
      if (browserConnection) (await browserConnection).socket.close();
    }
  }).catch(error => console.error('Restore Chrome on shutdown:', error.message));
});
