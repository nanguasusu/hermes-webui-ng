"""Conversation-scoped, immutable files for inline visual previews."""
from __future__ import annotations

import base64
from collections import OrderedDict
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
from tempfile import NamedTemporaryFile
from threading import Lock

from api.config import STATE_DIR
from api.models import get_session_for_file_ops, is_safe_session_id
from api.workspace import open_anchored_fd, safe_resolve_ws

ARTIFACT_ID = re.compile(r"[a-f0-9]{64}")
ENTRY_LIMIT = 1024 * 1024
BUNDLE_LIMIT = 8 * 1024 * 1024
ASSET_LIMIT = 32
_TYPES = {
    ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
    ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json",
    ".geojson": "application/geo+json", ".topojson": "application/json",
    ".wasm": "application/wasm", ".svg": "image/svg+xml",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
    ".woff": "font/woff", ".woff2": "font/woff2",
}
_PALETTE = ("background", "foreground", "muted", "border", "accent")
_TYPE_FIELDS = ("fontFamily", "fontSize", "lineHeight")
_layouts: OrderedDict[str, dict] = OrderedDict()
_layout_lock = Lock()


def _relative(value: str) -> PurePosixPath:
    if (not isinstance(value, str) or not value or len(value) > 400
            or any(c in value for c in ("\\", "\0", ":", "?", "#"))
            or any(part in ("", ".", "..") or part.startswith(".") for part in value.split("/"))):
        raise ValueError("Use a workspace-relative file path, without hidden or parent components.")
    return PurePosixPath(value)


def _read(root: Path, rel: PurePosixPath, limit: int) -> bytes:
    target = safe_resolve_ws(root, str(rel))
    _relative(target.relative_to(root.resolve()).as_posix())
    if not target.is_file():
        raise FileNotFoundError(target)
    with os.fdopen(open_anchored_fd(root, target, want_dir=False), "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("A preview resource must be a regular file.")
        if info.st_size > limit:
            raise ValueError("Preview file or bundle exceeds its byte limit.")
        content = file.read(limit + 1)
    if len(content) > limit:
        raise ValueError("Preview file or bundle exceeds its byte limit.")
    return content


def _directory(sid: str) -> Path:
    if not is_safe_session_id(sid):
        raise KeyError(sid)
    return STATE_DIR / "generative-ui" / sid


def publish(sid: str, source: str, assets: list[str]) -> tuple[str, dict]:
    """Freeze exactly the named entry and resources. Asset names are entry-relative."""
    directory = _directory(sid)
    session = get_session_for_file_ops(sid)
    scope, _, value = source.partition(":")
    if scope == "workspace":
        root = Path(session.workspace)
    elif scope == "attachment":
        from api.upload import _session_attachment_dir

        root = _session_attachment_dir(sid)
    else:
        raise ValueError("Source must start with workspace: or attachment:.")

    entry = _relative(value)
    if entry.suffix.lower() not in {".html", ".htm"}:
        raise ValueError("The preview entry must be an HTML file.")
    if len(assets) > ASSET_LIMIT:
        raise ValueError(f"Register at most {ASSET_LIMIT} preview resources.")
    html = _read(root, entry, ENTRY_LIMIT)
    payload = {"source": html.decode("utf-8-sig"), "files": {}}
    remaining = BUNDLE_LIMIT - len(html)
    for name in sorted(set(assets)):
        relative = _relative(name)
        kind = _TYPES.get(relative.suffix.lower())
        if kind is None:
            raise ValueError(f"Unsupported visual resource type: {relative.suffix}")
        data = _read(root, entry.parent / relative, remaining)
        remaining -= len(data)
        payload["files"][name] = {"type": kind, "base64": base64.b64encode(data).decode("ascii")}

    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
    artifact_id = sha256(encoded).hexdigest()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = directory / f"{artifact_id}.json"
    if not target.exists():
        with NamedTemporaryFile(dir=directory, delete=False) as file:
            staging = Path(file.name)
            try:
                file.write(encoded)
                file.close()
                staging.replace(target)
            finally:
                staging.unlink(missing_ok=True)
    return artifact_id, payload


def load(sid: str, artifact_id: str) -> dict:
    if not ARTIFACT_ID.fullmatch(artifact_id):
        raise KeyError(artifact_id)
    get_session_for_file_ops(sid)
    return json.loads((_directory(sid) / f"{artifact_id}.json").read_bytes())


def save_layout(sid: str, value: dict) -> None:
    get_session_for_file_ops(sid)
    width = value.get("width")
    theme = value.get("theme")
    styles = value.get("appearance")
    if type(width) is not int or not 200 <= width <= 2400 or theme not in ("light", "dark") or not isinstance(styles, dict):
        raise ValueError("Invalid visual layout.")
    if any(not isinstance(styles.get(key), str) or len(styles[key]) > 200 for key in (*_PALETTE, *_TYPE_FIELDS)):
        raise ValueError("Invalid visual appearance.")
    layout = {"width": width, "theme": theme, "appearance": {key: styles[key] for key in (*_PALETTE, *_TYPE_FIELDS)}}
    with _layout_lock:
        _layouts.pop(sid, None)
        _layouts[sid] = layout
        if len(_layouts) > 256:
            _layouts.popitem(last=False)


def layout_for(sid: str) -> dict | None:
    with _layout_lock:
        return _layouts.get(sid)
