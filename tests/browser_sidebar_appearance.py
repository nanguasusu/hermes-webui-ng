"""Browser coverage for opt-in conversation controls, scrollbar, and the avatar."""
from __future__ import annotations

import os
from base64 import b64decode
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_conversation_lifecycle import _free_port, _terminate_process, _wait_for_health
from browser_generative_ui import import_session


ROOT = Path(__file__).resolve().parents[1]
GIF = b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")


def _snapshot(page, name):
    if target := os.environ.get("HERMES_SIDEBAR_PROOF_DIR"):
        Path(target).mkdir(exist_ok=True, parents=True)
        page.screenshot(path=str(Path(target) / f"{name}.png"), animations="disabled")


def _settings(page, section):
    page.evaluate("""async section => {
      await switchPanel('settings');
      switchSettingsSection(section);
    }""", section)
    page.wait_for_function("() => typeof document.querySelector('#settingsUploadAssistantAvatar').onclick === 'function'")


def _set_checkbox(page, control, checked, key):
    with page.expect_response(lambda response: urlsplit(response.url).path == "/api/settings"
                              and response.request.method == "POST") as response:
        page.locator(control).set_checked(checked)
    assert response.value.json()[key] is checked


def run(page, base):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("if(window===window.top) localStorage.setItem('hermes-session-source-filter','cli')")

    def sessions(route):
        response = route.fetch()
        assert response.ok
        payload = response.json()
        source = parse_qs(urlsplit(route.request.url).query)["sidebar_source"][0]
        if source == "cli":
            payload["sessions"] = [{
                "session_id": "cli-fixture", "title": "CLI demo session",
                "sidebar_is_cli_session": True, "message_count": 2, "last_message_at": 1764800000,
            }]
        else:
            payload["sessions"] += [{
                "session_id": f"webui-fixture-{i}", "title": f"Browser chat {i}",
                "sidebar_is_cli_session": False, "message_count": 2, "last_message_at": 1764800000 - i,
            } for i in range(32)]
        payload["cli_session_count"] = 1
        route.fulfill(response=response, json=payload)

    page.route("**/api/sessions?*", sessions)
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_text("Browser chat 1", exact=True)).to_be_visible()
    listbox = page.locator("#sessionList")
    expect(listbox.locator(".session-source-tabs,.project-bar")).to_have_count(0)
    page.mouse.move(900, 200)
    expect(listbox).to_have_css("scrollbar-color", "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)")
    listbox.hover(position={"x": 40, "y": 120})
    page.wait_for_function("() => !getComputedStyle(document.querySelector('#sessionList')).scrollbarColor.startsWith('rgba(0, 0, 0, 0)')")
    page.mouse.move(900, 200)
    listbox.evaluate("el => el.scrollTop = 320")
    expect(listbox).to_have_class("session-list session-scrollbar-active")
    expect(listbox).to_have_css("scrollbar-color", "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)")
    listbox.evaluate("el => el.scrollTop = 0")
    _snapshot(page, "sidebar-default")

    _settings(page, "preferences")
    _set_checkbox(page, "#settingsShowCliSessions", True, "show_cli_sessions")
    page.evaluate("switchPanel('chat')")
    tabs = listbox.locator(".session-source-tab")
    expect(tabs).to_have_count(2)
    tabs.nth(1).click()
    expect(page.get_by_text("CLI demo session")).to_be_visible()
    _settings(page, "preferences")
    _set_checkbox(page, "#settingsShowCliSessions", False, "show_cli_sessions")
    page.evaluate("switchPanel('chat')")
    expect(tabs).to_have_count(0)
    expect(page.get_by_text("Browser chat 1", exact=True)).to_be_visible()
    expect(page.get_by_text("CLI demo session")).to_have_count(0)

    _settings(page, "appearance")
    _set_checkbox(page, "#settingsShowSidebarProjectFilters", True, "show_sidebar_project_filters")
    page.evaluate("switchPanel('chat')")
    expect(listbox.locator(".project-create-btn")).to_be_visible()
    listbox.locator(".project-chip.no-project").click()
    page.wait_for_function("() => _activeProject===NO_PROJECT_FILTER")
    _settings(page, "appearance")
    _set_checkbox(page, "#settingsShowSidebarProjectFilters", False, "show_sidebar_project_filters")
    page.wait_for_function("() => _activeProject===null")
    expect(listbox.locator(".project-bar")).to_have_count(0)

    upload = page.locator("#settingsAssistantAvatarFile")
    with page.expect_response("**/api/settings/assistant-avatar") as response:
        upload.set_input_files({"name": "avatar.gif", "mimeType": "image/gif", "buffer": GIF})
    assert response.value.json()["assistant_avatar_version"]
    expect(page.locator("#settingsResetAssistantAvatar")).to_be_enabled()
    page.locator("#settingsAssistantAvatarLabel").evaluate("el => el.scrollIntoView({block:'center'})")
    _snapshot(page, "avatar-settings")
    page.evaluate("switchPanel('chat')")
    sid = import_session(page, [{"role": "user", "content": "Hello"}, {"role": "assistant", "content": "Hello from Hermes."}])
    badge = page.locator("#mainChat .msg-role .role-icon.assistant")
    expect(badge).to_be_visible()
    image = badge.evaluate("el => getComputedStyle(el, '::before').backgroundImage")
    assert "/api/settings/assistant-avatar?v=" in image
    page.reload(wait_until="domcontentloaded")
    page.evaluate("sid => loadSession(sid)", sid)
    expect(badge).to_be_visible()
    assert badge.evaluate("el => getComputedStyle(el, '::before').backgroundImage") == image

    page.set_viewport_size({"width": 390, "height": 844})
    _settings(page, "appearance")
    expect(page.locator("#settingsUploadAssistantAvatar")).to_be_visible()
    page.locator("#settingsAssistantAvatarLabel").evaluate("el => el.scrollIntoView({block:'center'})")
    _snapshot(page, "avatar-settings-phone")
    with page.expect_response("**/api/settings/assistant-avatar") as response:
        page.locator("#settingsResetAssistantAvatar").click()
    assert response.value.json()["assistant_avatar_version"] is None
    expect(page.locator("html")).not_to_have_attribute("data-assistant-avatar", "")
    page.evaluate("switchPanel('chat')")
    expect(badge).to_be_visible()
    assert "/api/settings/assistant-avatar" not in badge.evaluate("el => getComputedStyle(el, '::before').backgroundImage")
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="hermes-sidebar-appearance-") as directory:
        state = Path(directory)
        port = _free_port()
        base = f"http://127.0.0.1:{port}"
        env = {key: os.environ[key] for key in ("PATH", "LANG") if key in os.environ}
        env.update({
            "HOME": directory, "HERMES_HOME": directory, "HERMES_BASE_HOME": directory,
            "HERMES_WEBUI_STATE_DIR": str(state / "webui"), "HERMES_WEBUI_AGENT_DIR": str(state / "agent"),
            "HERMES_WEBUI_HOST": "127.0.0.1", "HERMES_WEBUI_PORT": str(port), "HERMES_WEBUI_SKIP_ONBOARDING": "1",
        })
        (state / "agent").mkdir()
        (state / "agent/run_agent.py").write_text('"""Isolated test stub."""\n')
        with (state / "server.log").open("w+") as log:
            proc = subprocess.Popen([sys.executable, str(ROOT / "tests/browser_generative_ui.py"), "--fixture", directory],
                                    cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                assert _wait_for_health(base, proc=proc)
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
                    run(browser.new_page(viewport={"width": 1500, "height": 850}), base)
                    browser.close()
            except Exception:
                log.seek(0)
                print(log.read()[-2500:], file=sys.stderr)
                raise
            finally:
                _terminate_process(proc)
    print("Sidebar and avatar browser checks passed")


if __name__ == "__main__":
    main()
