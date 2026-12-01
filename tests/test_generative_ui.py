"""Generative UI protocol and manifest contract for the shipped extension."""
import base64
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import shutil
import subprocess
from urllib.parse import urlsplit

import pytest

from api.extensions import get_extension_config, serve_extension_static


ROOT = Path(__file__).resolve().parents[1]
EXTENSIONS = ROOT / "extensions"


def test_extension_manifest_loads_all_assets(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_WEBUI_STATE_DIR", str(tmp_path))
    monkeypatch.setenv("HERMES_WEBUI_EXTENSION_DIR", str(EXTENSIONS))
    monkeypatch.setenv("HERMES_WEBUI_EXTENSION_MANIFEST", "generative-ui/manifest.json")
    monkeypatch.delenv("HERMES_WEBUI_EXTENSION_SCRIPT_URLS", raising=False)
    monkeypatch.delenv("HERMES_WEBUI_EXTENSION_STYLESHEET_URLS", raising=False)
    config = get_extension_config()
    assert config["script_urls"] == [
        "/extensions/generative-ui/protocol.js",
        "/extensions/generative-ui/renderer.js",
    ]
    assert config["stylesheet_urls"] == ["/extensions/generative-ui/renderer.css"]


def test_sandbox_pins_trusted_scripts_and_leaves_other_assets_under_standard_policy(monkeypatch):
    monkeypatch.setenv("HERMES_WEBUI_EXTENSION_DIR", str(EXTENSIONS))

    class Response:
        def __init__(self):
            self.wfile = BytesIO()
            self.headers = {}

        def send_response(self, status):
            self.status = status

        def send_header(self, key, value):
            self.headers[key] = value

        def end_headers(self):
            pass

    response = Response()
    serve_extension_static(response, urlsplit("/extensions/generative-ui/sandbox.html?runtime=quickjs-1"))
    assert response.status == 200
    body = response.wfile.getvalue()
    assert len(body) == int(response.headers["Content-Length"])
    policy = response.headers["Content-Security-Policy"]
    assert "'wasm-unsafe-eval'" in policy
    assert "sandbox allow-scripts" in policy
    assert "connect-src 'none'" in policy
    assert "frame-ancestors 'self'" in policy
    assert "X-Frame-Options" not in response.headers
    assert b"<!-- HERMES_TRUSTED_RUNTIME -->" not in body
    for name in ("quickjs.vendor.js", "sandbox-dom.js", "sandbox-runtime.js"):
        script = (EXTENSIONS / "generative-ui" / name).read_bytes()
        digest = base64.b64encode(sha256(script).digest()).decode()
        assert f"'sha256-{digest}'" in policy
        assert b"<script>" + script + b"</script>" in body

    response = Response()
    serve_extension_static(response, urlsplit("/extensions/generative-ui/renderer.js"))
    assert response.status == 200
    assert response.headers["X-Frame-Options"] == "DENY"
    assert "'wasm-unsafe-eval'" not in response.headers.get("Content-Security-Policy", "")


def test_fences_from_raw_markdown():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node is required for JavaScript fence tests")
    protocol_path = EXTENSIONS / "generative-ui" / "protocol.js"
    subprocess.run(
        [
            node, "-e", r"""
              const assert = require('node:assert/strict');
              global.window = {};
              require(process.argv[1]);
              const {blocks, inspect} = window.HermesUiHtmlProtocol;
              const fence = String.fromCharCode(96).repeat(3);
              const opener = fence + 'ui-html';
              const source = '<p>&lt;label&gt;</p>\r\n<script>console.log("$&")</script>\r\n';
              const partial = opener + '\r\n' + source;
              assert.equal(inspect(opener, false).pending, null);
              assert.equal(inspect(opener + '\n', false).pending, '');
              assert.deepEqual(inspect(partial, false), {closed: [], pending: source});
              assert.deepEqual(inspect(partial + fence, false), {closed: [], pending: source + fence});
              assert.deepEqual(inspect(partial + fence + '\n' + partial, false), {closed: [source], pending: source});
              assert.equal(inspect(partial, true).pending, null);
              assert.equal(inspect(fence + '`markdown\n' + partial, false).pending, null);
              assert.deepEqual(blocks(partial, false), []);
              assert.deepEqual(blocks(partial + fence, false), []);
              assert.deepEqual(blocks(partial + fence + ' extra\n', true), []);
              assert.deepEqual(blocks(partial + fence, true), [source]);
              assert.deepEqual(blocks(partial + fence + '\n', false), [source]);
              assert.deepEqual(blocks(partial + fence + '\n' + partial + fence, true), [source, source]);
              assert.deepEqual(blocks('> ' + opener + '\n> <b>sample</b>\n> ' + fence, true), []);
              assert.deepEqual(blocks(fence + '`markdown\n' + partial + fence + '\n' + fence + '`', true), []);
              assert.deepEqual(blocks('~~~html\n' + partial + fence + '\n~~~\n', true), []);
              assert.deepEqual(blocks(fence + 'html\n<script>invalid()</script>\n' + fence, true), []);
              assert.deepEqual(blocks(fence + 'ui-html extra\n' + source + fence, true), []);
            """,
            str(protocol_path),
        ],
        check=True,
        timeout=15,
    )
