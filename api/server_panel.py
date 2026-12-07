"""Host metrics and Selkies readiness for the WebUI server panel."""

from __future__ import annotations

import json
import os
import shutil
import socket
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_PROC_STAT = Path("/proc/stat")
_PROC_MEMINFO = Path("/proc/meminfo")
_PROC_CPUINFO = Path("/proc/cpuinfo")
_PROC_UPTIME = Path("/proc/uptime")
_OS_RELEASE = Path("/etc/os-release")
_DESKTOP_PORT = int(os.environ.get("HERMES_SELKIES_PORT", "16083"))
_SERVER_LABEL = os.environ.get("HERMES_SERVER_LABEL", "首尔 VPS")

_CACHE_TTL = 4.0
_cache: dict[str, Any] = {"at": 0.0, "payload": None}

# PC → 本机 的延迟直接取 Komari 探针：家里那台机每 60s 打一次 TCP。
_KOMARI_RPC_URL = os.environ.get("HERMES_KOMARI_RPC_URL", "http://127.0.0.1:25774/api/rpc2")
_PROBE_TASK_MATCH = os.environ.get("HERMES_PROBE_TASK_MATCH", "首尔")
_PROBE_TTL = 30.0
_probe_cache: dict[str, Any] = {"at": 0.0, "payload": None}
_probe_lock = threading.Lock()

_cpu_prev: tuple[int, int] | None = None
_cpu_prev_at = 0.0
_cpu_last_value = 0.0
_cpu_lock = threading.Lock()
_CPU_MIN_INTERVAL = 1.0



def _cpu_ticks() -> tuple[int, int]:
    """(idle, total) ticks from the aggregate cpu line."""
    with _PROC_STAT.open("r", encoding="utf-8") as handle:
        parts = handle.readline().split()
    if not parts or parts[0] != "cpu":
        raise RuntimeError("proc_stat_unavailable")
    values = [int(v) for v in parts[1:]]
    if len(values) < 4:
        raise RuntimeError("proc_stat_unavailable")
    idle = values[3] + (values[4] if len(values) > 4 else 0)
    return idle, sum(values)


def cpu_percent(interval: float = 0.15) -> float:
    """CPU busy share since the previous sample.

    探针面板每 10s 刷一次，/proc/stat 的累计 ticks 做差分本来就够准，不必在
    请求里 sleep 采样——那 150ms 会直接计进前端的请求耗时里。
    只有进程内第一次调用（没有基线）才睡一个 interval。
    """
    global _cpu_prev, _cpu_prev_at, _cpu_last_value
    with _cpu_lock:
        prev = _cpu_prev
        if prev is None:
            try:
                i1, t1 = _cpu_ticks()
                time.sleep(interval)
            except (OSError, RuntimeError, ValueError):
                return 0.0
            prev = (i1, t1)
            # 必须落回全局基线，否则下次进来仍是 prev is None，永远只走这个分支
            # 并直接 return 缓存值（表现为面板 CPU 恒为 0%）。
            _cpu_prev = prev
            # 基线时间留空，让本次调用直接算掉这 150ms 的窗口，不必等下一轮。
            _cpu_prev_at = 0.0
        # 两个请求挨得太近时差分窗口内样本太少，抖动被放大；
        # 直接沿用上一次的窗口结果，等下一个 10s 周期再更新。
        if _cpu_prev_at and time.time() - _cpu_prev_at < _CPU_MIN_INTERVAL:
            return _cpu_last_value
        try:
            i2, t2 = _cpu_ticks()
        except (OSError, RuntimeError, ValueError):
            return 0.0
        _cpu_prev = (i2, t2)
        _cpu_prev_at = time.time()
    delta = t2 - prev[1]
    if delta <= 0:
        return 0.0
    busy = 1.0 - (i2 - prev[0]) / delta
    _cpu_last_value = round(max(0.0, min(100.0, busy * 100)), 1)
    return _cpu_last_value


def memory() -> dict[str, float]:
    info: dict[str, int] = {}
    try:
        for line in _PROC_MEMINFO.read_text(encoding="utf-8").splitlines():
            key, _, rest = line.partition(":")
            if rest.strip():
                info[key] = int(rest.split()[0])
    except (OSError, ValueError):
        return {"total_gb": 0.0, "used_gb": 0.0, "percent": 0.0}
    total_kb = info.get("MemTotal", 0)
    avail_kb = info.get("MemAvailable", info.get("MemFree", 0))
    used_kb = max(0, total_kb - avail_kb)
    if total_kb <= 0:
        return {"total_gb": 0.0, "used_gb": 0.0, "percent": 0.0}
    return {
        "total_gb": round(total_kb / 1048576, 1),
        "used_gb": round(used_kb / 1048576, 1),
        "percent": round(used_kb / total_kb * 100, 1),
    }


def disk() -> dict[str, float]:
    try:
        usage = shutil.disk_usage("/")
    except OSError:
        return {"total_gb": 0.0, "used_gb": 0.0, "percent": 0.0}
    if usage.total <= 0:
        return {"total_gb": 0.0, "used_gb": 0.0, "percent": 0.0}
    return {
        "total_gb": round(usage.total / 2**30, 1),
        "used_gb": round(usage.used / 2**30, 1),
        "percent": round(usage.used / usage.total * 100, 1),
    }


def _cpu_model() -> str:
    try:
        for line in _PROC_CPUINFO.read_text(encoding="utf-8").splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return ""


def _os_name() -> str:
    try:
        for line in _OS_RELEASE.read_text(encoding="utf-8").splitlines():
            if line.startswith("PRETTY_NAME="):
                return line.split("=", 1)[1].strip().strip('"')
    except OSError:
        pass
    return ""


def _uptime_hours() -> float:
    try:
        return round(float(_PROC_UPTIME.read_text(encoding="utf-8").split()[0]) / 3600, 1)
    except (OSError, ValueError, IndexError):
        return 0.0


def host() -> dict[str, Any]:
    return {
        "name": _SERVER_LABEL,
        "hostname": socket.gethostname(),
        "cpu_model": _cpu_model(),
        "os": _os_name(),
        "cores": os.cpu_count() or 1,
        "uptime_hours": _uptime_hours(),
    }


def _port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.6) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def vnc_status() -> dict[str, Any]:
    return {"ready": _port_open(_DESKTOP_PORT), "port": _DESKTOP_PORT}


def _komari_rpc(method: str, params: dict[str, Any] | None = None, timeout: float = 2.0) -> Any:
    body = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
    ).encode("utf-8")
    request = urllib.request.Request(
        _KOMARI_RPC_URL, data=body, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if payload.get("error"):
        raise RuntimeError("komari_rpc_error")
    return payload.get("result")


def probe() -> dict[str, Any] | None:
    """Personal-machine → this host RTT, read from the Komari probe.

    只认「单客户端 + 名字命中 _PROBE_TASK_MATCH」的入向任务：那是家里那台机
    每 60s 打过来的一次 TCP 握手，也就是主人实际体感的那条链路。
    拿不到就回 None，前端自己回落，面板不能因为探针挂了而整块变灰。
    """
    now = time.time()
    with _probe_lock:
        cached = _probe_cache.get("payload")
        if cached is not None and now - float(_probe_cache.get("at") or 0.0) < _PROBE_TTL:
            return cached
        try:
            tasks = _komari_rpc("public:getPublicPingTasks") or []
            stats = (_komari_rpc("public:getPingMetricStats", {"hours": 1}) or {}).get("stats") or []
        except (OSError, ValueError, RuntimeError):
            _probe_cache.update({"at": now, "payload": None})
            return None

        candidates = [
            task
            for task in tasks
            if _PROBE_TASK_MATCH in str(task.get("name") or "") and (task.get("clients") or [])
        ]
        # 单客户端的优先（PC 打本机），多客户端的是四网任务。
        candidates.sort(key=lambda task: (len(task.get("clients") or []), int(task.get("id") or 0)))

        result: dict[str, Any] | None = None
        for task in candidates:
            task_id = str(task.get("id"))
            clients = {str(c) for c in (task.get("clients") or [])}
            for entry in stats:
                if str(entry.get("task_id")) != task_id:
                    continue
                entity = str(entry.get("entity_id") or "")
                if entity and entity not in clients:
                    continue
                latest = entry.get("latest")
                if latest is None:
                    continue
                result = {
                    "latency_ms": round(float(latest), 1),
                    "avg_ms": round(float(entry.get("avg") or latest), 1),
                    "loss": round(float(entry.get("loss") or 0.0), 2),
                    "task": task.get("name"),
                    "entity_id": entity,
                    "samples": int(entry.get("total") or 0),
                    "window_hours": 1,
                }
                break
            if result:
                break

        if result:
            try:
                nodes = _komari_rpc("common:getNodes") or {}
                node = nodes.get(result["entity_id"]) or {}
                if node.get("name"):
                    result["source"] = node["name"]
            except (OSError, ValueError, RuntimeError, AttributeError):
                pass

        _probe_cache.update({"at": now, "payload": result})
        return result



def build_server_panel_payload(ttl: float = _CACHE_TTL) -> dict[str, Any]:
    now = time.time()
    cached = _cache.get("payload")
    if cached is not None and now - float(_cache.get("at") or 0.0) < ttl:
        return cached
    payload = {
        "online": True,
        "host": host(),
        "cpu": {"percent": cpu_percent()},
        "mem": memory(),
        "disk": disk(),
        "vnc": vnc_status(),
        "probe": probe(),
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }
    _cache["payload"] = payload
    _cache["at"] = now
    return payload
