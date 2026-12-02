import base64
import os
import socket
import subprocess
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path

import pytest


playwright = pytest.importorskip("playwright.sync_api")

REPO = Path(__file__).resolve().parent.parent
ANDROID_UA = (
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
)
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
)


def _free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_for_health(url):
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except (OSError, urllib.error.URLError):
            time.sleep(0.25)
    raise AssertionError("render server did not become healthy")


def _start_render_server(tmp_path):
    port = _free_port()
    state_dir = tmp_path / "state"
    state_dir.mkdir()
    # A stub Agent dir with run_agent.py keeps startup's Agent bootstrap from
    # re-execing into an interpreter that lacks WebUI deps on developer boxes.
    agent_dir = state_dir / "no-agent"
    agent_dir.mkdir()
    (agent_dir / "run_agent.py").write_text("")
    env = os.environ.copy()
    for key in list(env):
        if key.endswith("_API_KEY"):
            env.pop(key, None)
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    env.update({
        "HERMES_WEBUI_PORT": str(port),
        "HERMES_WEBUI_HOST": "127.0.0.1",
        "HERMES_WEBUI_STATE_DIR": str(state_dir),
        "HERMES_HOME": str(state_dir),
        "HERMES_BASE_HOME": str(state_dir),
        # conftest points HERMES_CONFIG_PATH / HERMES_WEBUI_DEFAULT_WORKSPACE at the
        # shared test server's state, and os.environ.copy() above inherits them. Earlier
        # tests in a full run write a configured provider into that shared config.yaml,
        # so this server's /api/onboarding/status auto-completes onboarding and persists
        # onboarding_completed=true into settings.json. Every later browser context then
        # skips the status fetch the test waits for, and the run times out. Keep this
        # server on its own (absent) config and workspace so it is order-independent.
        "HERMES_CONFIG_PATH": str(state_dir / "config.yaml"),
        "HERMES_WEBUI_DEFAULT_WORKSPACE": str(workspace),
        "HERMES_WEBUI_SKIP_ONBOARDING": "1",
        "HERMES_WEBUI_AGENT_DIR": str(agent_dir),
        "BROWSER": "echo",
    })
    proc = subprocess.Popen(
        [sys.executable, str(REPO / "server.py")],
        cwd=REPO,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **({"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}),
    )
    return proc, port


def _open(page, port):
    page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
    page.wait_for_selector("#btnAttach", timeout=10000)
    page.wait_for_function(
        "document.getElementById('onboardingOverlay')?.style.display !== 'flex'"
    )


def _mobile_context(browser, width=390, height=844):
    return browser.new_context(
        viewport={"width": width, "height": height},
        device_scale_factor=3,
        is_mobile=True,
        has_touch=True,
        user_agent=ANDROID_UA,
    )


def test_mobile_inline_attach_panel_opens_routes_and_previews(tmp_path):
    proc, port = _start_render_server(tmp_path)
    try:
        _wait_for_health(f"http://127.0.0.1:{port}/health")
        with playwright.sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
            context = _mobile_context(browser)
            page = context.new_page()
            page.add_init_script("localStorage.setItem('hermes-lang', 'zh');")
            _open(page, port)
            # applyLocaleToDOM() runs after the settings fetch; poll rather
            # than wait_for_function (its expression eval is CSP-blocked).
            for _ in range(50):
                if page.evaluate("document.documentElement.lang") == "zh":
                    break
                page.wait_for_timeout(100)

            attach = page.locator("#btnAttach")
            panel = page.locator("#attachPanel")
            popup = page.locator("#attachChoicePopup")

            # Closed by default: the inline panel is collapsed, not an overlay.
            playwright.expect(panel).to_be_hidden()
            playwright.expect(popup).to_be_hidden()
            playwright.expect(attach).to_have_attribute("aria-controls", "attachPanel")
            playwright.expect(attach).to_have_attribute("aria-expanded", "false")
            # The control is a plus (two strokes), not a paperclip, and it is
            # rendered as a circle (square box, radius >= half the side).
            assert attach.locator("svg path").count() == 2
            # On phones it sits in the right slot, immediately left of Send:
            # one node total, 44px circle, small gap, same vertical centre.
            slot = page.evaluate("""() => {
              const a = document.getElementById('btnAttach');
              const s = document.getElementById('btnSend');
              const ar = a.getBoundingClientRect(), sr = s.getBoundingClientRect();
              return {parent: a.parentElement.className, next: a.nextElementSibling && a.nextElementSibling.id,
                      gap: sr.x - ar.right, centre: Math.abs((ar.y + ar.height / 2) - (sr.y + sr.height / 2))};
            }""")
            assert "composer-right" in slot["parent"]
            assert slot["next"] == "btnSend"
            assert 0 <= slot["gap"] <= 12
            assert slot["centre"] <= 1
            assert page.locator("#btnAttach").count() == 1
            assert page.locator(".composer-left #btnAttach").count() == 0
            size = attach.bounding_box()
            radius = float(attach.evaluate(
                "el => parseFloat(getComputedStyle(el).borderRadius)"
            ))
            assert size and abs(size["width"] - size["height"]) <= 1
            assert radius * 2 >= size["width"] - 1

            attach.click()
            playwright.expect(panel).to_be_visible()
            assert panel.evaluate("el => el.classList.contains('open')") is True
            assert panel.evaluate("el => el.hasAttribute('inert')") is False
            playwright.expect(attach).to_have_attribute("aria-expanded", "true")
            labels = [t.strip() for t in panel.locator(".attach-panel-label").all_inner_texts()]
            assert labels == ["拍摄照片", "相册", "选择文件"]
            assert panel.locator("[data-attach-choice]").count() == 3
            # Plus rotates 45° into a cross while open.
            assert attach.locator("svg").evaluate("el => getComputedStyle(el).transform") != "none"

            # The open panel takes layout space: the transcript still ends above it,
            # and the panel stays inside the viewport (nothing is covered).
            geom = page.evaluate("""() => {
              const messages = document.getElementById('messages').getBoundingClientRect();
              const p = document.getElementById('attachPanel').getBoundingClientRect();
              return {messagesBottom: messages.bottom, panelTop: p.top, panelBottom: p.bottom, vh: innerHeight};
            }""")
            assert geom["messagesBottom"] <= geom["panelTop"] + 1
            assert geom["panelTop"] >= 0 and geom["panelBottom"] <= geom["vh"]
            page.screenshot(path=str(tmp_path / "mobile-attach-panel.png"))

            # Toggling the same button collapses it again.
            attach.click()
            playwright.expect(panel).to_be_hidden()
            playwright.expect(attach).to_have_attribute("aria-expanded", "false")
            assert panel.evaluate("el => el.hasAttribute('inert')") is True

            # Camera entry: capture="environment".
            attach.click()
            with page.expect_file_chooser() as chooser:
                panel.locator('[data-attach-choice="camera"]').click()
            camera = chooser.value.element
            assert camera.get_attribute("accept") == "image/*"
            assert camera.get_attribute("capture") == "environment"
            chooser.value.set_files({"name": "photo.png", "mimeType": "image/png", "buffer": PNG})
            playwright.expect(panel).to_be_hidden()
            thumb = page.locator("#attachTray .attach-chip--image img.attach-thumb")
            playwright.expect(thumb).to_have_count(1)
            # Thumbnail sits above the textarea and can be removed on its own.
            assert page.evaluate("""() => {
              const tray = document.getElementById('attachTray').getBoundingClientRect();
              const msg = document.getElementById('msg').getBoundingClientRect();
              return tray.bottom <= msg.top;
            }""")
            page.locator("#attachTray .attach-chip--image button").click()
            playwright.expect(page.locator("#attachTray .attach-chip--image")).to_have_count(0)

            # Gallery entry: multi-select, image/*, no capture.
            attach.click()
            with page.expect_file_chooser() as chooser:
                panel.locator('[data-attach-choice="gallery"]').click()
            gallery = chooser.value.element
            assert gallery.get_attribute("accept") == "image/*"
            assert gallery.get_attribute("multiple") is not None
            assert gallery.get_attribute("capture") is None
            chooser.value.set_files([
                {"name": "a.png", "mimeType": "image/png", "buffer": PNG},
                {"name": "b.png", "mimeType": "image/png", "buffer": PNG},
            ])
            playwright.expect(page.locator("#attachTray .attach-chip--image")).to_have_count(2)

            # Files entry keeps the generic attachment picker.
            attach.click()
            with page.expect_file_chooser() as chooser:
                panel.locator('[data-attach-choice="files"]').click()
            assert chooser.value.element.get_attribute("id") == "fileInput"
            chooser.value.set_files([])

            # Narrow legacy phone width: the three entries still fit with no
            # horizontal overflow.
            page.set_viewport_size({"width": 320, "height": 640})
            attach.click()
            playwright.expect(panel).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            page.screenshot(path=str(tmp_path / "mobile-attach-panel-320.png"))
            context.close()
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_desktop_keeps_compact_popup_and_pwa_standalone_keeps_panel(tmp_path):
    proc, port = _start_render_server(tmp_path)
    try:
        _wait_for_health(f"http://127.0.0.1:{port}/health")
        with playwright.sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])

            # Desktop: compact popup anchored above the button, panel stays closed.
            context = browser.new_context(viewport={"width": 1280, "height": 800})
            page = context.new_page()
            _open(page, port)
            attach = page.locator("#btnAttach")
            panel = page.locator("#attachPanel")
            popup = page.locator("#attachChoicePopup")
            playwright.expect(attach).to_have_attribute("aria-controls", "attachChoicePopup")
            # Wide layouts keep the attach control in the left footer group.
            assert "composer-left" in attach.evaluate("el => el.parentElement.className")
            attach.click()
            playwright.expect(popup).to_be_visible()
            playwright.expect(panel).to_be_hidden()
            playwright.expect(attach).to_have_attribute("aria-expanded", "true")
            assert popup.locator("[data-attach-choice]").count() == 3
            box = popup.bounding_box()
            footer = page.locator(".composer-footer").bounding_box()
            # The compact popup is anchored to the footer row: it must clear it
            # upward without covering the footer controls.
            assert box and footer and box["y"] + box["height"] <= footer["y"] + 2
            page.keyboard.press("Escape")
            playwright.expect(popup).to_be_hidden()
            playwright.expect(attach).to_have_attribute("aria-expanded", "false")
            attach.click()
            with page.expect_file_chooser() as chooser:
                popup.locator('[data-attach-choice="gallery"]').click()
            assert chooser.value.element.get_attribute("id") == "galleryFileInput"
            chooser.value.set_files([])
            page.screenshot(path=str(tmp_path / "desktop-attach-popup.png"))
            context.close()

            # PWA standalone: same inline panel, composer still clears the bottom
            # safe area (env() resolves to 0 in the emulator, so assert the
            # computed padding keeps its 12px floor rather than collapsing).
            context = _mobile_context(browser, width=412, height=915)
            page = context.new_page()
            cdp = context.new_cdp_session(page)
            cdp.send("Emulation.setEmulatedMedia", {
                "features": [{"name": "display-mode", "value": "standalone"}],
            })
            _open(page, port)
            panel = page.locator("#attachPanel")
            page.locator("#btnAttach").click()
            playwright.expect(panel).to_be_visible()
            assert panel.locator("[data-attach-choice]").count() == 3
            padding = page.evaluate(
                "parseFloat(getComputedStyle(document.getElementById('composerWrap')).paddingBottom)"
            )
            assert padding >= 12
            title_pad = page.evaluate(
                "getComputedStyle(document.documentElement).getPropertyValue('--app-titlebar-safe-top').trim()"
            )
            assert title_pad.endswith("px")
            context.close()
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
