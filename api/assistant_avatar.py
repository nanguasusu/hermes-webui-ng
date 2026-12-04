"""Store one WebUI-wide assistant avatar beside the WebUI settings file."""

import base64
import binascii
import os
import tempfile
from pathlib import Path

from api import config
from api.helpers import (
    _is_complete_gif,
    _is_complete_jpeg,
    _is_complete_png,
    _is_complete_webp,
    bad,
    j,
    t,
)

_MAX_BYTES = 2 * 1024 * 1024
_RASTER_FORMATS = {
    b"\x89PNG": ("image/png", _is_complete_png),
    b"\xff\xd8\xff": ("image/jpeg", _is_complete_jpeg),
    b"GIF8": ("image/gif", _is_complete_gif),
    b"RIFF": ("image/webp", _is_complete_webp),
}


def _avatar_path() -> Path:
    return config.SETTINGS_FILE.with_name("assistant-avatar")


def _raster_format(raw: bytes):
    return next((raster for magic, raster in _RASTER_FORMATS.items() if raw.startswith(magic)), None)


def assistant_avatar_version() -> str | None:
    try:
        return str(_avatar_path().stat().st_mtime_ns)
    except FileNotFoundError:
        return None


def get_assistant_avatar(handler):
    try:
        raw = _avatar_path().read_bytes()
    except FileNotFoundError:
        return bad(handler, "No assistant avatar has been uploaded", status=404)
    raster = _raster_format(raw)
    if raster is None:
        return bad(handler, "Invalid stored assistant avatar", status=500)
    return t(handler, raw, content_type=raster[0])


def set_assistant_avatar(handler, body):
    image = body.get("image", "")
    path = _avatar_path()
    if image is None:
        path.unlink(missing_ok=True)
        return j(handler, {"assistant_avatar_version": None})

    if not isinstance(image, str) or len(image) > 4 * ((_MAX_BYTES + 2) // 3):
        return bad(handler, "Use a PNG, JPEG, GIF, or WebP image up to 2 MB")
    try:
        raw = base64.b64decode(image, validate=True)
    except (binascii.Error, ValueError):
        return bad(handler, "Invalid avatar encoding")
    raster = _raster_format(raw)
    if len(raw) > _MAX_BYTES or raster is None or not raster[1](raw):
        return bad(handler, "Use a PNG, JPEG, GIF, or WebP image up to 2 MB")

    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(dir=path.parent, prefix=".assistant-avatar-")
    temporary = Path(temporary_name)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(raw)
        version = str(temporary.stat().st_mtime_ns)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return j(handler, {"assistant_avatar_version": version})
