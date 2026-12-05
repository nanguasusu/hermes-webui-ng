"""Server status panel for the WebUI titlebar.

Exposes a tiny, safe payload for the titlebar "server" popover: host identity,
CPU/RAM/disk usage, noVNC readiness, and a redirect endpoint that opens the
remote desktop without retyping the VNC password.

Deliberately small: no process lists, no command lines, no env vars. The VNC
password is never serialized into JSON — the browser hits
``/api/server-panel/vnc`` and gets a 302 to the full noVNC URL instead.
"""

from __future__ import annotations

import os
import shutil
import socket
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_PROC_STAT = Path("/proc/stat")
_PROC_MEMINFO = Path("/proc/meminfo")
_PROC_CPUINFO = Path("/proc/cpuinfo")
_PROC_UPTIME = Path("/proc/uptime")
_OS_RELEASE = Path("/etc/os-release")
_VNC_PASS_FILE = Path(os.environ.get("HERMES_VNC_PASS_FILE", "/root/.vnc/pass.txt"))

_VNC_PUBLIC = os.environ.get(
    "HERMES_VNC_PUBLIC", "https://vnc.nnann.cc/vnc.html"
)
_SERVER_LABEL = os.environ.get("HERMES_SERVER_LABEL", "首尔 VPS")

_CACHE_TTL = 4.0
_cache: dict[str, Any] = {"at": 0.0, "payload": None}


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
    try:
        i1, t1 = _cpu_ticks()
        time.sleep(interval)
        i2, t2 = _cpu_ticks()
    except (OSError, RuntimeError, ValueError):
        return 0.0
    delta = t2 - t1
    if delta <= 0:
        return 0.0
    busy = 1.0 - (i2 - i1) / delta
    return round(max(0.0, min(100.0, busy * 100)), 1)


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
    """noVNC is ready when websockify (6080) and x11vnc (5900) are listening."""
    websockify = _port_open(6080)
    x11vnc = _port_open(5900)
    return {"ready": websockify and x11vnc, "websockify": websockify, "x11vnc": x11vnc}


def vnc_redirect_url() -> str | None:
    """Full noVNC URL including the password, for a server-side 302 only."""
    password = ""
    try:
        password = _VNC_PASS_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        password = ""
    sep = "&" if "?" in _VNC_PUBLIC else "?"
    query = "autoconnect=true&resize=scale"
    if password:
        query += f"&password={password}"
    return f"{_VNC_PUBLIC}{sep}{query}"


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
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }
    _cache["payload"] = payload
    _cache["at"] = now
    return payload
