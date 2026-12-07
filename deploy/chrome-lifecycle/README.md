# Chrome 生命周期（手动 / 常驻）

Chrome 常驻要 **806 MB**（这台机 3.6G 内存的两成），而冷启动到 CDP 可用只要 **0.58 秒**。

所以默认是 **手动**：你点窗口的 X，它就真的停了，不会被守护进程拉回来；
谁要用它（agent 调 `browser_exec`、你打开面板）就在 0.6 秒内自动唤醒。

**关闭与否由你决定**，系统不猜"你是不是不用了"。

## 两种模式

| 模式 | 行为 |
|---|---|
| `manual`（默认） | 开机不自启；你关窗口就停；任何客户端连 9334 自动唤醒 |
| `resident` | 开机自启，崩溃自动拉起，不回收 |

```bash
sudo chrome-mode            # 看模式、是否运行、是否开机自启
sudo chrome-mode manual     # 切回手动（默认）
sudo chrome-mode resident   # 切常驻
```

### 可选：空闲兜底回收

`IDLE_MINUTES` 默认 `0`（关闭，完全听你的）。设成正数就变成"怕自己忘了关"的兜底：
连续这么多分钟无人使用才自动关。

```bash
sudo sed -i 's/^IDLE_MINUTES=.*/IDLE_MINUTES=10/' /etc/chrome-lifecycle.conf
```

`install.sh` 不会覆盖已存在的配置，模式改动是持久的。

## 端口为什么要分两个

```
客户端（browser_exec / browser_cdp / 手机版控制器）
   │  连 127.0.0.1:9334（配置里一直是这个，不用改）
   ▼
chrome-wake.service  ── 唤醒代理：没起就 start，等 CDP 就绪再转发
   │
   ▼
Chrome  --remote-debugging-port=9335
```

代理是纯 TCP 转发，不解析协议，HTTP 和 WebSocket 都透明。这样 **agent 侧零改动**：
`browser_exec` 连的还是 9334，中间多一跳本地转发，代价可以忽略。

手动模式下 Chrome 停下来是因为**你关了窗口**（正常退出，systemd 不重启），
不是靠定时器杀进程。

## 租约（只在启用兜底回收时起作用）

不会拿连接数当判据：手机版控制器（`mobile-mode.mjs`）曾经会持有常驻 CDP 连接，
计进去 Chrome 就永远显示"忙"。现在控制器用完即断（手机模式生效期间除外）。

兜底回收的判据：`没有 9335 客户端连接` **且** `租约过期`，5 秒后二次确认。
租约来源：唤醒代理每次接受连接 touch 一次；面板打开期间每 30 秒 `POST /browser-view/hold`。

## 为什么关了不会自己回来

Chrome 退出后，agent 的浏览器客户端可能立刻重连一次——那会把刚关掉的浏览器拉回来，
这就是"关了又会开"。所以 chrome-me 每次停止都会记一个时间戳（`ExecStopPost`），
唤醒代理在之后 **20 秒**内一律拒绝普通连接（日志：`within close grace, refusing`）。

- 你点 X → 20 秒内谁连都进不来 → 真的停住
- 你打开面板 → `/wake` 由 lifecycle 直接 start，不走代理，不受这 20 秒限制
- 20 秒后 agent 再调用 → 正常唤醒

## 组件

| 文件 | 安装到 | 作用 |
|---|---|---|
| `wake-proxy.py` | `/etc/chrome-lifecycle/wake-proxy.py` | 9334 转发 + 按需启动 |
| `lifecycle.py` | `/etc/chrome-lifecycle/lifecycle.py` | 租约端点（unix socket）+ 可选回收 |
| `chrome-mode` | `/usr/local/bin/chrome-mode` | 模式切换 |
| `chrome-lifecycle.conf` | `/etc/chrome-lifecycle.conf` | `MODE` / `IDLE_MINUTES` |
| `systemd/*.service` | `/etc/systemd/system/` | chrome-me(9335) / chrome-wake / chrome-lifecycle |

端点（unix socket `/run/chrome-lifecycle/control.sock`，nginx 转成 `/browser-view/wake|hold`）：

```
POST /wake    → 唤醒并续租（等就绪，约 0.6s）
POST /hold    → 续租
GET  /status  → {mode, idle_minutes, running, clients, lease_age_seconds}
```

## 维护

```bash
sudo deploy/chrome-lifecycle/install.sh          # 幂等安装
deploy/chrome-lifecycle/check.sh                 # 一致性 + 端口归属 + 端点
deploy/chrome-lifecycle/check.sh --wake-test     # 额外验证"停掉后连接能唤醒"（会重启 Chrome）
```

依赖 `xvfb99.service`（在 `deploy/browser-stream/systemd/`）提供 `:99` 显示，装的时候先装那边。

## 坑

1. **关掉会丢标签**：unit 带 `--restore-last-session`，下次启动恢复上次会话；崩溃退出可能弹恢复提示。
2. **面板首帧**：Chrome 停着时打开面板，会先看到空桌面，约 0.6 秒后窗口出现。前端调 `/wake` 后立刻加载 iframe，不额外等。
3. **`check.sh --wake-test` 会重启 Chrome**，正在跑 agent 任务时别用。
4. **9334 必须是代理**：如果 `ss` 看到 9334 被 chrome 占用，说明 `chrome-me.service` 还是旧的 9334 版本，跑一次 `install.sh`。
5. **崩溃也会被拉起**：`Restart=on-failure` 只对非零退出生效；你点 X 是正常退出（0），所以不会被拉回。
6. 手机版控制器连 9334，所以 Chrome 停着时点手机版按钮也会自动唤醒（多等约 0.6 秒）。
