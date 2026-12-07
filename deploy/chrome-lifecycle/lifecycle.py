#!/usr/bin/env python3
"""Chrome 生命周期守护：租约端点 + 空闲回收。

/run/chrome-lifecycle/control.sock 提供：
  POST /wake   → 唤醒 Chrome 并续租（等 CDP 就绪后返回）
  POST /hold   → 续租（面板打开期间每 30 秒一次）
  GET  /status → 模式、是否运行、客户端数、租约年龄

回收判据（仅 on-demand 模式）：无客户端连接 且 租约过期 且 二次确认仍成立 → stop。
"""
import asyncio
import json
import os
import subprocess
import time
from pathlib import Path

CONF = Path('/etc/chrome-lifecycle.conf')
RUNTIME = Path('/run/chrome-lifecycle')
SOCK = RUNTIME / 'control.sock'
LEASE = RUNTIME / 'lease'
UPSTREAM_PORT = 9335
CHECK_INTERVAL = 30
DEFAULTS = {'MODE': 'on-demand', 'IDLE_MINUTES': '10'}


def load_conf():
    conf = dict(DEFAULTS)
    try:
        for line in CONF.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                key, value = line.split('=', 1)
                conf[key.strip()] = value.strip()
    except OSError:
        pass
    return conf


def idle_minutes(conf):
    """0 表示不做空闲回收（纯手动模式）。"""
    try:
        return max(0, int(conf.get('IDLE_MINUTES', '0')))
    except ValueError:
        return 0


def lease_age():
    try:
        return time.time() - LEASE.stat().st_mtime
    except OSError:
        return float('inf')


def touch_lease():
    try:
        RUNTIME.mkdir(parents=True, exist_ok=True)
        LEASE.touch()
    except OSError:
        pass


def active_clients():
    """9334 上的已建立连接数 = 真实客户端（代理监听在那里，客户端在它这一侧）。"""
    try:
        out = subprocess.run(
            ['ss', '-Htn', 'state', 'established', '( sport = :9334 )'],
            capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return 0
    return len([line for line in out.splitlines() if line.strip()])


def chrome_running():
    return subprocess.run(['systemctl', 'is-active', '--quiet', 'chrome-me'],
                          timeout=10).returncode == 0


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
    if await port_open(UPSTREAM_PORT):
        return True
    proc = await asyncio.create_subprocess_exec(
        'systemctl', 'start', 'chrome-me',
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    await proc.wait()
    for _ in range(120):
        if await port_open(UPSTREAM_PORT, 0.3):
            return True
        await asyncio.sleep(0.15)
    return False


async def stop_chrome():
    proc = await asyncio.create_subprocess_exec(
        'systemctl', 'stop', 'chrome-me',
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    await proc.wait()


async def reply(writer, status, payload):
    body = json.dumps(payload).encode()
    reason = b'OK' if status == 200 else b'Service Unavailable'
    writer.write(
        b'HTTP/1.1 %d %s\r\nContent-Type: application/json\r\n'
        b'Content-Length: %d\r\nCache-Control: no-store\r\n\r\n' % (status, reason, len(body)) + body)
    await writer.drain()


async def handle(reader, writer):
    try:
        header = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
    except Exception:
        writer.close()
        return
    try:
        line = header.split(b'\r\n', 1)[0].decode('latin1')
        parts = line.split(' ')
        method = parts[0] if parts else ''
        path = parts[1].split('?', 1)[0] if len(parts) > 1 else '/'

        if path == '/wake' and method == 'POST':
            touch_lease()
            ok = await ensure_chrome()
            touch_lease()
            await reply(writer, 200 if ok else 503, {'ok': ok})
        elif path == '/hold' and method == 'POST':
            touch_lease()
            await reply(writer, 200, {'ok': True})
        elif path == '/status' and method == 'GET':
            conf = load_conf()
            age = lease_age()
            await reply(writer, 200, {
                'mode': conf['MODE'],
                'idle_minutes': idle_minutes(conf),
                'running': chrome_running(),
                'clients': active_clients(),
                'lease_age_seconds': None if age == float('inf') else round(age, 1),
            })
        else:
            await reply(writer, 404, {'error': '未找到'})
    except Exception as exc:
        print(f'lifecycle: {exc!r}', flush=True)
        try:
            await reply(writer, 503, {'error': '内部错误'})
        except Exception:
            pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def reaper():
    while True:
        await asyncio.sleep(CHECK_INTERVAL)
        try:
            conf = load_conf()
            if conf['MODE'] != 'manual':
                continue
            minutes = idle_minutes(conf)
            if minutes <= 0:
                continue  # 纯手动：是否关闭由人决定
            if not chrome_running():
                continue
            if active_clients():
                touch_lease()
                continue
            if lease_age() < minutes * 60:
                continue
            # 二次确认，避免刚好有人打开面板时被关。
            await asyncio.sleep(5)
            if active_clients() or lease_age() < minutes * 60:
                continue
            print('reaper: idle, stopping chrome-me', flush=True)
            await stop_chrome()
        except Exception as exc:
            print(f'reaper: {exc!r}', flush=True)


async def main():
    RUNTIME.mkdir(parents=True, exist_ok=True)
    if SOCK.exists():
        SOCK.unlink()
    server = await asyncio.start_unix_server(handle, path=str(SOCK))
    os.chmod(SOCK, 0o666)  # nginx(www-data) 需要连进来
    reaper_task = asyncio.create_task(reaper())
    print(f'lifecycle: {SOCK} + reaper every {CHECK_INTERVAL}s', flush=True)
    async with server:
        await server.serve_forever()
    reaper_task.cancel()


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
