#!/usr/bin/env python3
"""CDP 唤醒代理：监听 127.0.0.1:9334，按需拉起 chrome-me（它听 9335）后转发。

对外仍是 9334，所以 browser_exec / browser_cdp / 手机版控制器都不用改配置。
纯 TCP 转发（Chrome 的 HTTP 与 WebSocket 同端口），不解析协议。
"""
import asyncio
import sys
import time
from pathlib import Path

LISTEN_PORT = 9334
UPSTREAM_PORT = 9335
LEASE = Path('/run/chrome-lifecycle/lease')
CLOSED_AT = Path('/run/chrome-lifecycle/closed-at')
# Chrome 关闭后的宽限期：期间忽略普通连接，避免 agent 客户端"重连一下"就把它救活。
# 面板的 /wake 走 lifecycle 直接启动，不受这个限制。
CLOSE_GRACE_SECONDS = 20
KEEPALIVE_SECONDS = 20

_chrome_ready = False
_lock = asyncio.Lock()


def touch_lease():
    try:
        LEASE.parent.mkdir(parents=True, exist_ok=True)
        LEASE.touch()
    except OSError:
        pass


async def port_open(port, timeout=0.4):
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection('127.0.0.1', port), timeout)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
        return True
    except Exception:
        return False


async def ensure_chrome():
    """Chrome 没起就 start，等到 CDP 能连为止。返回是否就绪。"""
    global _chrome_ready
    async with _lock:
        if _chrome_ready and await port_open(UPSTREAM_PORT):
            return True
        if not await port_open(UPSTREAM_PORT, 0.3):
            print('wake: starting chrome-me', flush=True)
            proc = await asyncio.create_subprocess_exec(
                'systemctl', 'start', 'chrome-me',
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            await proc.wait()
            for _ in range(120):  # 最多约 18 秒
                if await port_open(UPSTREAM_PORT, 0.3):
                    break
                await asyncio.sleep(0.15)
            else:
                print('wake: chrome-me did not open the CDP port', file=sys.stderr, flush=True)
                _chrome_ready = False
                return False
        _chrome_ready = True
        return True


async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except (ConnectionResetError, BrokenPipeError, asyncio.CancelledError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def keep_lease():
    while True:
        await asyncio.sleep(KEEPALIVE_SECONDS)
        touch_lease()


async def handle(client_reader, client_writer):
    global _chrome_ready
    touch_lease()
    # 刚被关掉时，普通客户端（多半是 agent 的重连）一律拒绝，让关闭真的生效。
    try:
        if time.time() - CLOSED_AT.stat().st_mtime < CLOSE_GRACE_SECONDS:
            print('wake: within close grace, refusing', flush=True)
            client_writer.close()
            return
    except OSError:
        pass
    keepalive = asyncio.create_task(keep_lease())
    upstream_writer = None
    try:
        if not await ensure_chrome():
            client_writer.close()
            return
        upstream_reader, upstream_writer = await asyncio.open_connection(
            '127.0.0.1', UPSTREAM_PORT)
        await asyncio.gather(
            pipe(client_reader, upstream_writer),
            pipe(upstream_reader, client_writer),
        )
    except Exception as exc:
        # Chrome 可能刚被回收：清缓存，下次连接重新唤起。
        _chrome_ready = False
        print(f'wake: {exc!r}', file=sys.stderr, flush=True)
        try:
            client_writer.close()
        except Exception:
            pass
    finally:
        keepalive.cancel()
        touch_lease()


async def main():
    touch_lease()
    server = await asyncio.start_server(handle, '127.0.0.1', LISTEN_PORT)
    print(f'wake-proxy: 127.0.0.1:{LISTEN_PORT} -> {UPSTREAM_PORT}', flush=True)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
