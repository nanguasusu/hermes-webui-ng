"""Avatar uploads keep settings lean and serve only validated raster images."""

import base64
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

AVATAR_PATH = "/api/settings/assistant-avatar"
GIF = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")


def _upload(base_url, image):
    request = Request(
        base_url + AVATAR_PATH,
        data=json.dumps({"image": image}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=5) as response:
        return json.load(response)["assistant_avatar_version"]


def test_avatar_upload_settings_metadata_and_reset(base_url):
    try:
        version = _upload(base_url, base64.b64encode(GIF).decode())
        assert version.isdigit()
        with urlopen(base_url + "/api/settings", timeout=5) as response:
            assert json.load(response)["assistant_avatar_version"] == version
        with urlopen(base_url + AVATAR_PATH + "?v=" + version, timeout=5) as response:
            assert response.headers["Content-Type"] == "image/gif"
            assert response.headers["X-Content-Type-Options"] == "nosniff"
            assert response.headers["Cache-Control"] == "no-store"
            assert response.read() == GIF

        for rejected in (base64.b64encode(b"<svg/>").decode(), "%%%%",
                         base64.b64encode(GIF + b"<script>").decode(),
                         "A" * (3 * 1024 * 1024)):
            with pytest.raises(HTTPError) as error:
                _upload(base_url, rejected)
            assert error.value.code == 400
        with urlopen(base_url + "/api/settings", timeout=5) as response:
            assert json.load(response)["assistant_avatar_version"] == version
    finally:
        assert _upload(base_url, None) is None

    with pytest.raises(HTTPError) as error:
        urlopen(base_url + AVATAR_PATH, timeout=5)
    assert error.value.code == 404
    with urlopen(base_url + "/api/settings", timeout=5) as response:
        assert json.load(response)["assistant_avatar_version"] is None
