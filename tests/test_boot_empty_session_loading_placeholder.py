"""Boot restore must never leave the "Loading conversation..." placeholder behind.

`loadSession()` injects that placeholder into #msgInner when it switches to a
different session id, then renders the settled transcript — but it clears
`_loadingSessionId` a few lines AFTER that render. renderMessages() keeps the
placeholder while a load is in flight, so a session that legitimately has zero
messages (a fresh chat restored on cold start, the common case on a phone whose
PWA always reopens the last session) skipped its only render and kept the
placeholder on screen forever, with the empty state rendered above it.

The settle render now passes `{transcriptInstalled:true}` to opt out of that
guard. These tests load the real page scripts against a stub API so the bug
would come back as a visible failure, not just a source change.
"""
from __future__ import annotations

import functools
import http.server
import json
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SID = "s1"
PLACEHOLDER = "Loading conversation"

SETTINGS = {
    "auto_scroll_follow": False, "language": "zh", "theme": "light", "skin": "graphite",
    "font_size": "default", "bot_name": "Hermes", "onboarding_completed": True,
    "virtualize_transcript": True, "chat_layout": "focus",
}
MESSAGES = [
    {"role": "user", "content": "hello there", "timestamp": 1764700000},
    {"role": "assistant", "content": "hi, I am here", "timestamp": 1764700010},
]


def _session(messages):
    return {"session": {
        "session_id": SID, "title": "Boot restore", "workspace": "/tmp/boot-restore",
        "model": "", "message_count": len(messages), "messages": messages,
        "tool_calls": [], "updated_at": 1764700000, "last_message_at": 1764700000,
    }}


def _make_handler(messages_ref):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _json(self, obj):
            body = json.dumps(obj).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            self._json({})

        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/api/settings":
                return self._json(SETTINGS)
            if path == "/api/sessions":
                return self._json({"sessions": [{
                    "session_id": SID, "title": "Boot restore", "workspace": "/tmp/boot-restore",
                    "model": "", "message_count": len(messages_ref[0]),
                    "updated_at": 1764700000, "last_message_at": 1764700000}]})
            if path == "/api/session":
                return self._json(_session(messages_ref[0]))
            if path.startswith("/api/"):
                return self._json({})
            if path in ("/", "/index.html"):
                self.path = "/static/index.html"
            return super().do_GET()

    return Handler


@pytest.fixture
def stub_server():
    messages_ref = [[]]
    handler = functools.partial(_make_handler(messages_ref), directory=str(ROOT))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{srv.server_address[1]}/", messages_ref
    finally:
        srv.shutdown()
        srv.server_close()


def _boot_with_session(playwright, base_url, messages):
    browser = playwright.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
    try:
        ctx = browser.new_context(viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True, device_scale_factor=2)
        ctx.add_init_script(
            "try{localStorage.setItem('hermes-webui-session','" + SID + "');}catch(e){}")
        page = ctx.new_page()
        page.goto(base_url, wait_until="load")
        page.wait_for_timeout(3500)
        state = page.evaluate(
            """() => ({
              msgInnerText: (((document.getElementById('msgInner')||{}).innerText)||'').trim(),
              emptyDisplay: getComputedStyle(document.getElementById('emptyState')).display,
            })""")
        return state
    finally:
        browser.close()


def test_boot_restore_of_empty_session_drops_the_loading_placeholder(stub_server):
    sync_api = pytest.importorskip("playwright.sync_api")
    base_url, messages_ref = stub_server
    messages_ref[0] = []
    with sync_api.sync_playwright() as p:
        state = _boot_with_session(p, base_url, [])
    assert PLACEHOLDER not in state["msgInnerText"], (
        "a zero-message session restored at boot kept the 'Loading conversation' "
        f"placeholder on screen: {state['msgInnerText']!r}"
    )
    assert state["emptyDisplay"] != "none", (
        "a zero-message session should show the welcome/empty state"
    )


def test_boot_restore_of_populated_session_still_renders(stub_server):
    """Control: the placeholder opt-out must not disturb a normal transcript."""
    sync_api = pytest.importorskip("playwright.sync_api")
    base_url, messages_ref = stub_server
    messages_ref[0] = MESSAGES
    with sync_api.sync_playwright() as p:
        state = _boot_with_session(p, base_url, MESSAGES)
    assert PLACEHOLDER not in state["msgInnerText"]
    assert "hello there" in state["msgInnerText"]
    assert "hi, I am here" in state["msgInnerText"]
    assert state["emptyDisplay"] == "none", "a populated transcript hides the empty state"


def test_settle_render_opts_out_of_the_loading_placeholder_guard():
    """Source contract: without the opt-out the browser test above regresses."""
    ui = (ROOT / "static" / "ui.js").read_text(encoding="utf-8")
    sessions = (ROOT / "static" / "sessions.js").read_text(encoding="utf-8")
    assert "!(options&&options.transcriptInstalled)" in ui, (
        "renderMessages() must honor the transcriptInstalled opt-out, otherwise the "
        "settle render is swallowed and the placeholder sticks forever"
    )
    assert "_renderSettledTranscript=()=>renderMessages(Object.assign(" in sessions, (
        "loadSession() must render its settled transcript with transcriptInstalled:true"
    )
    assert "syncTopbar();_renderSettledTranscript();" in sessions, (
        "both loadSession() settle branches (live reattach + idle install) must use "
        "the transcriptInstalled render"
    )
