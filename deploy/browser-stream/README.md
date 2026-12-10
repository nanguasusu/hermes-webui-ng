# 浏览器串流（Selkies）

WebUI 标题栏那颗「浏览器」按钮打开的实时画面：同一台 Xvfb 桌面上的常驻 Chrome。
和 `browser_exec` 用的是同一个浏览器进程，所以你能看见 agent 正在点的东西。

## 链路

```
你的浏览器  https://hermes.nnann.cc/browser-view/
      │  （CF 隧道 agentdock-cloudflared，不归本目录管）
      ▼
nginx 反代 127.0.0.1:16084   auth_request → WebUI 8787 /api/auth/status
      │                      + Origin 白名单
      ▼
Selkies 127.0.0.1:16083      h264enc / 20fps / websockets
      ▼
Xvfb :99 (1440x900)  →  Chrome --remote-debugging-port=9334

旁路：「浏览器」按钮上的状态点 → GET /browser-view/status
      → unix:/run/chrome-lifecycle/control.sock → GET /status（只读，不唤醒）
```

面板直接显示整个 `:99` 桌面（Selkies 原版画面），不裁剪到 Chrome 窗口。

## 黑边填充（`skin/`）

桌面是 1440×900（16:10），浏览器视口往往更宽（16:9），Selkies 又不开 `--enable-resize`，
画面只能按原比例居中，两侧留纯黑。`skin/` 就是补这个口子：

- `fill.js`：在 `.video-container` 里垫一张 1/8 尺寸的 canvas，每 400ms 把 `#videoCanvas`
  当前帧按 cover 画进去。
- `fill.css`：把这张 canvas 模糊放大（`blur(26px) saturate(1.15) brightness(0.99)`，`scale(1.08)`）
  铺满容器，作为画面下方的延展背景。

于是黑边变成桌面自身的模糊延伸：**画面不裁、不拉，几何和鼠标映射都不动**
（`#videoCanvas` 仍是 z-index:2，输入层 `#overlayInput` 仍是 3）。

Selkies 没有自定义 CSS 入口（`--web-root` 要接管整个前端，升级就得重做），
所以走 nginx `sub_filter` 在 `</body>` 前挂两个标签，静态文件由 `/browser-view/_skin/` 直出：

- 改 `skin/` 里的文件**刷新页面即生效**，不用 `install.sh`，也不用重启任何服务。
- 新增/删除皮肤文件才需要跑 `install.sh`（它只 reload nginx，不断正在看的画面）。
- 想调观感改 `fill.css` 的 `blur` / `brightness` / `scale`；不想模糊延展就把
  `sub_filter` 那段注释掉回 origin 纯黑。

`skin/_test/mock.html` 是按真实比例（1792×1009 窗口 / 1440×900 画面）做的复现页，
可直接用 headless Chrome 截图对比改动前后。

## 端口

| 端口 | 谁 | 说明 |
|---|---|---|
| 8787 | hermes-webui | 鉴权来源，反代每请求都会问它 |
| 16083 | selkies-screen | 只监听 127.0.0.1，靠反代对外 |
| 16084 | hermes-browser-proxy | 唯一对外（经隧道）的入口 |
| 9334 | chrome-wake | CDP 入口，代理模式见 `../chrome-lifecycle` |
| 9335 | chrome-me | 真正的 CDP 端口，Chrome 可能处于休眠 |

## 仓库 ↔ 机器 映射

| 仓库 | 安装到 |
|---|---|
| `deploy/browser-stream/nginx.conf` | `/etc/hermes-browser-proxy/nginx.conf` |
| `deploy/browser-stream/auth.js` | `/etc/hermes-browser-proxy/auth.js` |
| `deploy/browser-stream/upstream-auth.py` | `/etc/hermes-browser-proxy/upstream-auth.py` |
| `deploy/browser-stream/skin/*.{css,js}` | `/etc/hermes-browser-proxy/skin/`（经 `/browser-view/_skin/` 直出） |
| `deploy/browser-stream/systemd/*.service` | `/etc/systemd/system/*.service`（xvfb99、selkies-screen、hermes-browser-proxy） |

Chrome 本身和它的端口不归这里管：休眠/唤醒见 `deploy/chrome-lifecycle/`。
反代里的 `/browser-view/wake`、`/browser-view/hold` 依赖那边的 unix socket，装的时候先装生命周期层。

## 依赖（重建机器时要先装）

- `nginx` + `libnginx-mod-http-js`（`ngx_http_js_module`）
- `Xvfb`
- Google Chrome（`/usr/bin/google-chrome`）
- Selkies 发行包在 `/opt/selkies/<版本>/AppRun`
- `/etc/selkies/hermes-password`：Selkies basic auth 口令，**秘密，不入库**。
  缺失时 `install.sh` 直接报错；生成：`head -c 24 /dev/urandom | base64 > /etc/selkies/hermes-password && chmod 600 ...`

## 维护

```bash
sudo deploy/browser-stream/install.sh   # 装/更新，幂等，只重启有变化的服务
deploy/browser-stream/check.sh          # 仓库↔机器一致性 + 服务 + 端到端探活
```

改前端（`static/browser-panel.*`、`index.html`）不需要 `install.sh`，重启 `hermes-webui` 即可。

## 硬约束（改之前先看）

1. **Origin 白名单写死**在 `nginx.conf` 的 `$browser_origin`：只认 `https://hermes.nnann.cc`
   和 `http://127.0.0.1:16083`。换域名/端口必须同步改，否则面板 403。
2. **Selkies 只认一个显示拥有者**：同入口开两个页面会互相按掉视频流，表现是卡在
   *Waiting for stream*。不是并发 bug，别去改 streamer。
3. **面板 DOM 钉在 `index.html`**：`btnBrowserPanel`、`browserPanel`、`browserPanelStage`、
   `browserPanelPlaceholder`、`browserPanelCollapse`、`browserPanelClose`、
   `browserPanelFullscreen`、`browserPanelResize`。
   删掉任何一个，`static/browser-panel.js` 会静默失效。
4. **状态点只能走 `GET /browser-view/status`**：它转发到生命周期 socket 的 `GET /status`，
   只读、不唤醒。改成 `/wake` 会让「检测浏览器开没开」本身把浏览器打开，圆点也就失去意义。
   前端 `static/browser-panel.js` 每 20 秒轮询一次，`document.hidden` 时跳过；
   绿点=`running:true`，灰点=休眠，无端点时点不显示。
5. **面板显示整个桌面**：iframe 直接加载 `/browser-view/`，由 Selkies 输出 1440×900 的完整画面；
   Chrome 只是桌面上一个窗口，关掉窗口不等于断流。不要再加「裁到 Chrome 窗口」这类裁剪逻辑。

## 排障顺序

```bash
systemctl status selkies-screen hermes-browser-proxy
journalctl -u selkies-screen -n 50          # 卡 Waiting for stream 先看这里
```

面板 401：WebUI 未登录 / 会话失效。面板 403：Origin 不在白名单（换了域名或从别的端口访问）。
