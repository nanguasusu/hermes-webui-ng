#!/usr/bin/env python3
"""Real WebUI and Chromium test with deterministic, local SSE and history fixtures."""
from __future__ import annotations

import itertools
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urljoin, urlsplit

from browser_conversation_lifecycle import (
    _expand_settled_worklog,
    _free_port,
    _terminate_process,
    _wait_for_health,
)


ROOT = Path(__file__).resolve().parents[1]
CARD = ".hermes-ui-html-card"
SKELETON = ".hermes-ui-html-slot.is-pending"
USER = {"role": "user", "content": "Show the browser fixture."}
FENCE = "```"
FIXTURE_PASSWORD = "local-browser-test-password"
INTERACTIVE = """<section id="controls"><button id="increment" type="button" data-action="increment"><span>Increment</span></button></section>
<output id="count">0</output><p id="entities">&lt;value&gt;</p>
<svg viewBox="0 0 50 20" width="50"><rect width="50" height="20"/></svg>
<canvas id="canvas-proof" width="40" height="20"></canvas>
<script>
const ctx = document.getElementById('canvas-proof').getContext('2d');
ctx.fillStyle = '#ff0000';
ctx.fillRect(0, 0, 20, 20);
const gradient = ctx.createLinearGradient(20, 0, 40, 0);
gradient.addColorStop(0, '#0000ff');
gradient.addColorStop(1, '#ffffff');
ctx.fillStyle = gradient;
ctx.fillRect(20,0,20,20);
ctx.canvas.dataset.hasTextMetrics = ctx.measureText('Hermes').width > 0;
document.getElementById('controls').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (button.dataset.action !== 'increment' || button.dataset.digit !== undefined) return;
  const count = document.getElementById('count');
  count.textContent = Number(count.textContent) + 1;
});
</script>
"""
PREFIX = f"**Summary**\n\n{FENCE}ui-html\n{INTERACTIVE}"
ORDINARY = f"""
After the widget.

<script>window.ordinaryRawRan = true;</script>

{FENCE}javascript
const highlight = true;
{FENCE}

{FENCE}mermaid
flowchart TD
  A --> B
{FENCE}

{FENCE}html
<script>window.ordinaryCodeRan = true;</script>
{FENCE}
"""


def fixture_server(directory: Path) -> None:
    sys.path.insert(0, str(ROOT))
    import server

    class FixtureHandler(server.Handler):
        def do_POST(self):  # noqa: N802
            if urlsplit(self.path).path == "/api/gui-fixture/publish":
                from api.generative_ui import publish
                from api.helpers import j, read_body
                from api.models import get_session

                sid = read_body(self)["session_id"]
                artifact_id, _ = publish(sid, "workspace:map.html", ["coast.topojson", "map.js"])
                session = get_session(sid)
                session.messages[-1]["content"] = f"{FENCE}ui-html\nartifact: {artifact_id}\n{FENCE}"
                session.save()
                return j(self, {"artifact_id": artifact_id})
            return super().do_POST()

        def do_GET(self):  # noqa: N802
            parsed = urlsplit(self.path)
            if parsed.path == "/api/gui-fixture/probe":
                (directory / "unexpected-request").touch()
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            stream = parse_qs(parsed.query).get("stream_id", [""])[0]
            fixture_streams = {
                "gui-compact", "gui-transparent", "gui-final-only",
                "gui-scroll-settle-desktop", "gui-scroll-settle-mobile",
            }
            if parsed.path != "/api/chat/stream" or stream not in fixture_streams:
                return super().do_GET()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            try:
                for index in itertools.count():
                    event_file = directory / f"{stream}-{index}.json"
                    deadline = time.monotonic() + 30
                    while not event_file.exists() and time.monotonic() < deadline:
                        time.sleep(0.02)
                    if not event_file.exists():
                        return
                    event, data = json.loads(event_file.read_text())
                    self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
                    self.wfile.flush()
                    if event == "done":
                        return
            except (BrokenPipeError, ConnectionResetError):
                return

    server.Handler = FixtureHandler
    server.main()


def import_session(page, messages: list[dict]) -> str:
    return page.evaluate(
        """async messages => {
          const response = await fetch('/api/session/import', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({title: 'Generative UI fixture', messages}),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(JSON.stringify(result));
          await loadSession(result.session.session_id);
          return result.session.session_id;
        }""",
        messages,
    )


def deliver(state: Path, stream: str, index: int, name: str, data: dict) -> None:
    target = state / f"{stream}-{index}.json"
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps((name, data)))
    temporary.replace(target)


def run_stream(page, state: Path, mode: str, stream: str) -> None:
    from playwright.sync_api import expect

    motion = "no-preference" if mode == "transparent_stream" else "reduce"
    page.emulate_media(reduced_motion=motion)
    sid = import_session(page, [USER])
    page.evaluate(
        """([sid, stream, mode]) => {
          window._chatActivityDisplayMode = mode;
          window._transparentStream = mode === 'transparent_stream';
          S.busy = true;
          S.activeStreamId = stream;
          attachLiveStream(sid, stream);
        }""",
        [sid, stream, mode],
    )
    deliver(state, stream, 0, "token", {"text": f"**Summary**\n\n{FENCE}ui-html\n"})
    only_final = mode == "hide_all_activity"
    skeleton = page.locator(SKELETON)
    if not only_final:
        expect(skeleton).to_have_count(1)
        expect(skeleton).to_be_visible()
        animation = skeleton.evaluate("slot => getComputedStyle(slot, '::before').animationName")
        assert animation == ("none" if motion == "reduce" else "hermes-ui-html-shimmer")
        skeleton.evaluate("slot => { window.initialSkeleton = slot; }")
    else:
        expect(skeleton).to_have_count(0)
    expect(page.locator(CARD)).to_have_count(0)
    deliver(state, stream, 1, "token", {"text": INTERACTIVE})
    if not only_final:
        expect(page.locator("#liveAssistantTurn")).to_contain_text('id="count"')
        assert 'id="count"' not in page.locator("#liveAssistantTurn").inner_text()
        assert skeleton.evaluate("slot => slot === window.initialSkeleton")
    deliver(state, stream, 2, "token", {"text": FENCE})
    page.wait_for_timeout(200)
    expect(page.locator(CARD)).to_have_count(0)
    expect(skeleton).to_have_count(0 if only_final else 1)
    held_template = []
    if mode == "compact_worklog":
        page.route("**/extensions/generative-ui/native.html*", lambda route: held_template.append(route))
    deliver(state, stream, 3, "token", {"text": "\n"})
    if mode == "compact_worklog":
        expect(page.locator(CARD)).to_have_count(1)
        expect(skeleton).to_be_visible()
        expect(page.locator(f"{CARD} iframe")).to_be_hidden()
        with page.expect_response("**/extensions/generative-ui/native.html*") as sandbox_response:
            held_template[0].continue_()
        headers = sandbox_response.value.headers
        assert "'unsafe-inline'" in headers["content-security-policy"]
        assert "connect-src blob:;" in headers["content-security-policy"]
        assert "content-security-policy-report-only" not in headers
        page.unroute("**/extensions/generative-ui/native.html*")
    if not only_final:
        first = page.frame_locator(f"{CARD} iframe")
        expect(first.locator("#count")).to_have_text("0")
        expect(skeleton).to_have_count(0)
        expect(first.locator("#entities")).to_have_text("<value>")
        first.locator("#increment").click()
        expect(first.locator("#count")).to_have_text("1")
        frame_id = page.locator(f"{CARD} iframe").get_attribute("id")
        page.evaluate("id => { window.originalGuiFrame = document.getElementById(id); }", frame_id)

    second_block = f"\n{FENCE}ui-html\n<div id=\"second\">Second</div>\n{FENCE}"
    deliver(state, stream, 4, "token", {"text": ORDINARY + second_block})
    if not only_final:
        expect(skeleton).to_have_count(1)
        assert 'id="second"' not in page.locator("#liveAssistantTurn").inner_text()
    expect(page.locator(CARD)).to_have_count(0 if only_final else 1)
    final = PREFIX + FENCE + "\n" + ORDINARY + second_block
    payload = page.evaluate(
        """content => ({...S.session, messages: [S.messages.find(m => m.role==='user'),
          {role: 'assistant', content}], message_count: 2, active_stream_id: null,
          pending_user_message: null})""",
        final,
    )
    deliver(state, stream, 5, "done", {"session": payload, "stream_id": stream})
    page.wait_for_function("() => !S.busy && !document.getElementById('liveAssistantTurn')")
    expect(page.locator(CARD)).to_have_count(2)
    page.wait_for_function("""() => [...document.querySelectorAll('.hermes-ui-html-card iframe')]
      .some(frame => new URL(frame.src).pathname.endsWith('/generative-ui/native.html')
        && parseFloat(frame.style.height) < 60)""")
    expect(skeleton).to_have_count(0)
    if only_final:
        frame_id = page.locator(f"{CARD} iframe").first.get_attribute("id")
        page.evaluate("id => { window.originalGuiFrame = document.getElementById(id); }", frame_id)
        page.locator(".hermes-ui-html-slot").first.scroll_into_view_if_needed()
        page.frame_locator(f"#{frame_id}").locator("#increment").click()
    assert page.evaluate("id => document.getElementById(id) === window.originalGuiFrame", frame_id)
    expect(page.frame_locator(f"#{frame_id}").locator("#count")).to_have_text("1")
    canvas = page.frame_locator(f"#{frame_id}").locator("#canvas-proof")
    expect(canvas).to_have_attribute("data-has-text-metrics", "true")
    solid, transition = canvas.evaluate("""canvas => {
      const ctx = canvas.getContext('2d');
      return [5, 30].map(x => Array.from(ctx.getImageData(x, 5, 1, 1).data));
    }""")
    assert solid == [255, 0, 0, 255]
    assert 115 <= transition[0] <= 150 and transition[2:] == [255, 255]
    expect(page.locator("#msgInner strong").get_by_text("Summary")).to_be_visible()
    expect(page.locator("#msgInner code.language-javascript")).to_have_attribute("data-highlighted", "1")
    expect(page.locator("#msgInner .mermaid-rendered svg").first).to_be_visible(timeout=20000)
    expect(page.locator("#msgInner pre code.language-html")).to_contain_text("ordinaryCodeRan")
    assert page.evaluate("window.ordinaryCodeRan === undefined && window.ordinaryRawRan === undefined")

    page.evaluate("() => { clearVisibleMessageRowCache(); renderMessages({preserveScroll:true}); }")
    expect(page.locator(CARD)).to_have_count(2)
    assert page.evaluate("id => document.getElementById(id) === window.originalGuiFrame", frame_id)
    expect(page.frame_locator(f"#{frame_id}").locator("#count")).to_have_text("1")


def run_history_and_isolation(page, state: Path, port: int) -> None:
    from playwright.sync_api import expect

    isolation = f"""
<div id="probe">Pending</div>
<button id="grow" onclick="window.ordinaryCodeRan=true">Grow</button>
<a id="link" href="http://127.0.0.1:{port}/api/gui-fixture/probe">Link</a>
<img id="image" src="http://localhost:{port}/api/gui-fixture/probe">
<form id="no-form" action="http://127.0.0.1:{port}/api/gui-fixture/probe"><span>Form contents</span></form>
<link rel="prefetch" href="http://127.0.0.1:{port}/api/gui-fixture/probe">
<style>
@import url('http://127.0.0.1:{port}/api/gui-fixture/probe');
#probe {{ background-image:url('http://127.0.0.1:{port}/api/gui-fixture/probe'); }}
</style>
<script>
const probe = document.getElementById('probe');
</script>
<script>
try {{ parent.document.body; }} catch (error) {{ probe.dataset.boundary = error.name; }}
fetch('http://127.0.0.1:{port}/api/gui-fixture/probe').catch(() => probe.dataset.network = 'blocked');
probe.dataset.native = typeof Worker === 'function' && typeof document.body.closest === 'function';
document.getElementById('grow').onclick = () => {{ probe.style.height = '5000px'; }};
</script>
"""
    quoted = f"> {FENCE}ui-html\n> <b id=\"quoted\">Quoted example</b>\n> {FENCE}"
    history = f"Historical preview\n\n{quoted}\n\n{FENCE}ui-html\n{isolation}{FENCE}\n\nChat below the chart."
    sid = import_session(page, [
        {"role": "user", "content": f"{FENCE}ui-html\n<p>User code</p>\n{FENCE}"},
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "test-tool", "type": "function",
             "function": {"name": "read_file", "arguments": '{"path":"README.md"}'}},
        ]},
        {"role": "tool", "tool_call_id": "test-tool", "content": "Tool output fixture"},
        {"role": "assistant", "content": history},
    ])
    card = page.locator(CARD)
    expect(card).to_have_count(1)
    expect(page.locator("#msgInner blockquote code.language-ui-html")).to_contain_text("Quoted example")
    _expand_settled_worklog(page)
    expect(page.locator("#msgInner .tool-card").first).to_be_attached()
    preview = page.frame_locator(f"{CARD} iframe")
    expect(preview.locator("#probe")).to_have_attribute("data-boundary", "SecurityError")
    expect(preview.locator("#probe")).to_have_attribute("data-native", "true")
    expect(preview.locator("#probe")).to_have_attribute("data-network", "blocked")
    assert preview.locator("body").evaluate("""() => {
      try { return Boolean(parent.document.body) } catch (error) { return error.name === 'SecurityError' }
    }""")
    assert card.evaluate("el => el.childElementCount === 1 && el.firstElementChild.tagName === 'IFRAME'")
    expect(card).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    expect(card).to_have_css("border-top-width", "0px")
    expect(preview.locator("body")).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    expect(preview.locator("body")).to_have_css("padding-left", "0px")
    assert not (state / "unexpected-request").exists()
    assert len(page.context.pages) == 1

    page.set_viewport_size({"width": 390, "height": 844})
    frame = page.locator(f"{CARD} iframe")
    expect(frame).to_have_attribute("sandbox", "allow-scripts")
    initial_height = frame.evaluate("el => el.style.height")
    page.evaluate(r"""() => {
      const id = document.querySelector('.hermes-ui-html-card').id;
      window.postMessage({id, type:'resize', height:620}, '*');
      const forged = document.createElement('iframe');
      forged.setAttribute('sandbox', 'allow-scripts');
      forged.srcdoc = `<script>parent.postMessage({id:'${id}', type:'resize', height:640}, '*')<\/script>`;
      document.body.append(forged);
      forged.addEventListener('load', () => forged.remove());
    }""")
    page.wait_for_timeout(200)
    assert frame.evaluate("el => el.style.height") == initial_height
    box = page.locator(CARD).bounding_box()
    assert box and box["x"] >= 0 and box["x"] + box["width"] <= 390
    preview.locator("#grow").click()
    page.wait_for_function("""() => {
      const frame = document.querySelector('.hermes-ui-html-card iframe');
      const slot = document.querySelector('.hermes-ui-html-slot');
      return frame.offsetHeight > 5000 && slot.offsetHeight === frame.offsetHeight;
    }""")
    assert preview.locator("html").evaluate("el => el.scrollHeight <= el.clientHeight + 1")
    page.evaluate("""() => {
      const pane = document.querySelector('#messages');
      const card = document.querySelector('.hermes-ui-html-card');
      pane.scrollTop += card.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20;
    }""")
    pane = page.locator("#messages")
    scroll_before = pane.evaluate("el => el.scrollTop")
    point = pane.bounding_box()
    page.mouse.move(point["x"] + point["width"] / 2, point["y"] + 200)
    page.mouse.wheel(0, 420)
    page.wait_for_function("before => document.querySelector('#messages').scrollTop > before + 50", arg=scroll_before)
    assert preview.locator("html").evaluate("() => window.scrollY") == 0
    preview.locator("#no-form span").scroll_into_view_if_needed()
    expect(preview.locator("#no-form span")).to_be_in_viewport()
    assert preview.locator("html").evaluate("() => window.scrollY") == 0
    page.get_by_text("Chat below the chart.", exact=True).scroll_into_view_if_needed()
    expect(page.get_by_text("Chat below the chart.", exact=True)).to_be_in_viewport()

    page.set_viewport_size({"width": 1280, "height": 900})
    page.wait_for_function("""() => {
      const frame = document.querySelector('.hermes-ui-html-card iframe');
      return frame.offsetWidth > 500 && frame.offsetHeight > 5000;
    }""")
    assert preview.locator("html").evaluate("el => el.scrollHeight <= el.clientHeight + 1")

    # A component sized from the frame's own viewport must not make it grow
    # perpetually as the viewport catches up to the latest report.
    preview.locator("#probe").evaluate("el => { el.style.height = 'calc(100vh + 24px)'; }")
    page.wait_for_function("() => document.querySelector('.hermes-ui-html-card iframe').offsetHeight > 5100")
    heights = frame.evaluate("""async el => {
      const samples = [];
      for (let i = 0; i < 12; i++) {
        await new Promise(requestAnimationFrame);
        samples.push(el.offsetHeight);
      }
      return samples;
    }""")
    assert len(set(heights[-5:])) == 1, heights

    preview.locator("#probe").evaluate("el => el.style.removeProperty('height')")
    page.wait_for_function("""() => {
      const frame = document.querySelector('.hermes-ui-html-card iframe');
      const slot = document.querySelector('.hermes-ui-html-slot');
      return frame.offsetHeight < 250 && slot.offsetHeight === frame.offsetHeight;
    }""")
    for theme, skin, font_size in [("dark", "graphite", "large"), ("light", "terracotta", "small")]:
        page.evaluate("""([theme, skin, fontSize]) => {
          const root = document.documentElement;
          root.classList.toggle('dark', theme === 'dark');
          root.dataset.skin = skin;
          root.dataset.fontSize = fontSize;
        }""", [theme, skin, font_size])
        expect(preview.locator("html")).to_have_attribute("data-theme", theme)
        expected = page.locator(".hermes-ui-html-slot").evaluate("""slot => {
          const style = getComputedStyle(slot.closest('.msg-body'));
          return {
            color: style.color,
            'font-family': style.fontFamily,
            'font-size': style.fontSize,
            'line-height': style.lineHeight,
            '--ui-background': style.getPropertyValue('--bg').trim(),
          };
        }""")
        for name, value in expected.items():
            expect(preview.locator("body")).to_have_css(name, value)
        expect(frame).to_have_css("color-scheme", theme)

    other = import_session(page, [USER, {"role": "assistant", "content": "Plain text."}])
    assert other != sid
    expect(page.locator(CARD)).to_have_count(0)
    page.evaluate("sid => loadSession(sid)", sid)
    expect(page.frame_locator(f"{CARD} iframe").locator("#probe")).to_be_visible()
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("() => S.session && document.documentElement.dataset.hermesUiHtml")
    expect(page.frame_locator(f"{CARD} iframe").locator("#probe")).to_be_visible()
    preview.locator("#probe").evaluate("el => { el.style.height = '100000px'; }")
    expect(card).to_have_count(0)
    expect(page.locator("#msgInner code.language-ui-html").last).to_be_visible()



def run_artifact(page, state: Path) -> None:
    from playwright.sync_api import expect

    page.set_viewport_size({"width": 390, "height": 844})
    workspace = state / "workspace"
    workspace.joinpath("map.html").write_text("""
      <button id="points">Pending</button><script src="./map.js"></script>
    """)
    workspace.joinpath("map.js").write_text("""
      const button = document.getElementById('points');
      fetch('./coast.topojson').then(r => r.json()).then(data => {
        button.textContent = data.points.length + ' points';
        button.dataset.clicks = localStorage.getItem('clicks') ?? '0';
        button.onclick = () => {
          button.dataset.clicks = Number(button.dataset.clicks) + 1;
          localStorage.setItem('clicks', button.dataset.clicks);
        };
      });
    """)
    workspace.joinpath("coast.topojson").write_text(json.dumps({"points": list(range(40000))}))
    sid = import_session(page, [USER, {"role": "assistant", "content": "Preparing map."}])
    artifact_id = page.evaluate("""async session_id => (await api('/api/gui-fixture/publish',
      {method:'POST', body:JSON.stringify({session_id})})).artifact_id""", sid)
    source = f"{FENCE}ui-html\nartifact: {artifact_id}\n{FENCE}"
    page.evaluate("""content => {
        S.messages.at(-1).content = content;
        renderMessages();
      }""", source)
    preview = page.frame_locator(f"{CARD} iframe")
    button = preview.locator("#points")
    expect(button).to_have_text("40000 points")
    assert len(source) < 100
    expect(button).to_have_attribute("data-clicks", "0")
    button.click()
    expect(button).to_have_attribute("data-clicks", "1")
    workspace.joinpath("coast.topojson").write_text('{"points":[]}')
    page.evaluate("() => renderMessages()")
    expect(button).to_have_text("40000 points")

    def width():
        return preview.locator("html").evaluate(
            "el => getComputedStyle(el).getPropertyValue('--ui-width').trim()"
        )
    mobile = width()
    page.set_viewport_size({"width": 1200, "height": 900})
    expect(page.locator(CARD)).to_have_count(1)
    page.wait_for_function(
        "before => document.querySelector('.hermes-ui-html-card iframe').clientWidth > before",
        arg=int(mobile.removesuffix("px")),
    )
    assert width() != mobile
    expect(button).to_have_attribute("data-clicks", "1")

    existing = page.evaluate("() => S.messages.map(m => ({role:m.role, content:m.content}))")
    same_artifact = page.evaluate("""([sid, id]) => api('/api/generative-ui/artifact?' +
        new URLSearchParams({session_id:sid,id})).then(x => x.source)""", [sid, artifact_id])
    assert 'src="./map.js"' in same_artifact
    other = import_session(page, existing)
    scoped_url = f"/api/generative-ui/artifact?session_id={other}&id={artifact_id}"
    assert page.request.get(urljoin(page.url, scoped_url)).status == 404
    expect(page.locator("#msgInner code.language-ui-html")).to_be_visible(timeout=22000)
    page.evaluate("sid => loadSession(sid)", sid)
    expect(page.frame_locator(f"{CARD} iframe").locator("#points")).to_have_attribute("data-clicks", "1")


def run_load_failure(page) -> None:
    from playwright.sync_api import expect

    page.route("**/extensions/generative-ui/native.html*", lambda route: route.abort())
    source = f"{PREFIX}{FENCE}"
    import_session(page, [USER, {"role": "assistant", "content": source}])
    code = page.locator("#msgInner code.language-ui-html")
    expect(page.locator(CARD)).to_have_count(1)
    expect(code).to_be_visible(timeout=12000)
    expect(code).to_contain_text("id=\"count\"")
    expect(page.locator(CARD)).to_have_count(0)


def main() -> None:
    from playwright.sync_api import sync_playwright

    with tempfile.TemporaryDirectory(prefix="hermes-generative-ui-") as directory:
        state = Path(directory)
        port = _free_port()
        base = f"http://127.0.0.1:{port}"
        env = {key: os.environ[key] for key in ("PATH", "LANG") if key in os.environ}
        env.update({
            "HOME": str(state), "HERMES_HOME": str(state), "HERMES_BASE_HOME": str(state),
            "HERMES_WEBUI_STATE_DIR": str(state / "webui"),
            "HERMES_WEBUI_AGENT_DIR": str(state / "no-agent"),
            "HERMES_WEBUI_DEFAULT_WORKSPACE": str(state / "workspace"),
            "HERMES_WEBUI_SKIP_ONBOARDING": "1", "HERMES_WEBUI_HOST": "127.0.0.1",
            "HERMES_WEBUI_PORT": str(port),
            "HERMES_WEBUI_PASSWORD": FIXTURE_PASSWORD,
            "HERMES_WEBUI_EXTENSION_DIR": str(ROOT / "extensions"),
            "HERMES_WEBUI_EXTENSION_MANIFEST": "generative-ui/manifest.json",
        })
        (state / "workspace").mkdir()
        (state / "no-agent").mkdir()
        (state / "no-agent" / "run_agent.py").write_text('"""Isolated test stub."""\n')
        with (state / "server.log").open("w+") as log:
            proc = subprocess.Popen(
                [sys.executable, __file__, "--fixture", directory], cwd=ROOT, env=env,
                stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                assert _wait_for_health(base, proc=proc), "Isolated WebUI did not boot"
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(
                        executable_path=os.environ.get("GENERATIVE_UI_CHROMIUM"),
                        args=["--no-sandbox", "--disable-dev-shm-usage"],
                    )
                    page = browser.new_page(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
                    shell = base + "/extensions/generative-ui/native.html"
                    unauthenticated = page.request.get(shell, max_redirects=0)
                    assert unauthenticated.status in (302, 401)
                    login = page.request.post(base + "/api/auth/login", data={"password": FIXTURE_PASSWORD})
                    assert login.ok
                    page.goto(base, wait_until="domcontentloaded")
                    page.wait_for_function("() => document.documentElement.dataset.hermesUiHtml === '1' && !!window.smd")
                    run_stream(page, state, "compact_worklog", "gui-compact")
                    run_stream(page, state, "transparent_stream", "gui-transparent")
                    run_stream(page, state, "hide_all_activity", "gui-final-only")
                    page.evaluate("window._chatActivityDisplayMode = 'compact_worklog'")
                    run_history_and_isolation(page, state, port)
                    run_artifact(page, state)
                    failure_page = browser.new_page()
                    login = failure_page.request.post(base + "/api/auth/login", data={"password": FIXTURE_PASSWORD})
                    assert login.ok
                    failure_page.goto(base, wait_until="domcontentloaded")
                    failure_page.wait_for_function("() => document.documentElement.dataset.hermesUiHtml === '1'")
                    run_load_failure(failure_page)
                    browser.close()
            except Exception:
                log.seek(0)
                print(log.read()[-3000:], file=sys.stderr)
                raise
            finally:
                _terminate_process(proc)
    print("Generative UI browser checks passed")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--fixture":
        fixture_server(Path(sys.argv[2]))
    else:
        main()
