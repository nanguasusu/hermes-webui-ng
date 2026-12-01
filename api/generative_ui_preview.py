"""Run visual diagnostics in a separate, credential-free Chromium process."""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
from tempfile import NamedTemporaryFile
from threading import BoundedSemaphore
from time import time

from api.config import STATE_DIR, REPO_ROOT
from api.extensions import native_preview_document, native_preview_origins
from api.generative_ui import layout_for

_slots = BoundedSemaphore(2)
_DEFAULT_LAYOUT = {
    "width": 760, "theme": "light",
    "appearance": {"background": "#fff", "foreground": "#24292f",
                   "muted": "#606870", "border": "#d0d7de", "accent": "#0969da",
                   "fontFamily": "system-ui,sans-serif", "fontSize": "14px", "lineHeight": "1.5"},
}


def capture(sid: str, payload: dict, width: int | None = None) -> tuple[Path, dict]:
    python = os.environ.get("HERMES_WEBUI_GENERATIVE_UI_DIAGNOSTIC_PYTHON")
    chromium = os.environ.get("HERMES_WEBUI_GENERATIVE_UI_CHROMIUM") or shutil.which("chromium")
    if not python or not chromium:
        raise RuntimeError("The WebUI preview browser has not been configured.")
    configured_runner = os.environ.get("HERMES_WEBUI_GENERATIVE_UI_DIAGNOSTIC_RUNNER")
    runner = configured_runner or str(REPO_ROOT / "extensions/generative-ui/diagnostic_runner.py")
    measured = layout_for(sid)
    layout = dict(measured or _DEFAULT_LAYOUT)
    if width is not None:
        layout["width"] = width
    width_source = "requested" if width is not None else "measured_chat" if measured else "fallback"
    shell, policy = native_preview_document(REPO_ROOT / "extensions/generative-ui/native.html")
    config = json.dumps({
        "shell": shell.decode("utf-8"), "policy": policy, "layout": layout, "payload": payload,
        "origins": native_preview_origins(),
    }, ensure_ascii=False).encode()
    args = [python, "-I", runner, chromium]
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        args = ["runuser", "-u", "nobody", "--", *args]
    if not _slots.acquire(timeout=3):
        raise RuntimeError("The WebUI preview browser is busy.")
    try:
        with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              cwd="/tmp", env={"PATH": "/usr/sbin:/usr/bin:/bin", "LANG": "C.UTF-8"},
                              start_new_session=True) as process:
            try:
                output, _ = process.communicate(config, timeout=30)
            except subprocess.TimeoutExpired as exc:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
                raise RuntimeError("WebUI preview rendering timed out.") from exc
        if process.returncode:
            raise RuntimeError("The WebUI preview browser could not render this artifact.")
        result = json.loads(output)
        if "error" in result:
            raise RuntimeError(result["error"])
    finally:
        _slots.release()

    directory = STATE_DIR / "generative-ui" / "screenshots"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    cutoff = time() - 86400
    for candidate in directory.glob("visual-*.png"):
        try:
            if candidate.stat().st_mtime < cutoff:
                candidate.unlink()
        except FileNotFoundError:
            pass
    with NamedTemporaryFile(prefix="visual-", suffix=".png", dir=directory, delete=False) as file:
        file.write(base64.b64decode(result.pop("png")))
        screenshot = Path(file.name)
    return screenshot, result | {"width": layout["width"], "theme": layout["theme"], "width_source": width_source}
