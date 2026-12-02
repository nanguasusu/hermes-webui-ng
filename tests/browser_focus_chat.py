"""Desktop and mobile proof for the opt-in Chat layout, using disposable state."""
from __future__ import annotations

import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.sync_api import expect, sync_playwright

from browser_conversation_lifecycle import _free_port, _terminate_process, _wait_for_health
from browser_generative_ui import CARD, FENCE, INTERACTIVE, deliver, import_session, run_stream

ROOT = Path(__file__).resolve().parents[1]
MESSAGE = (
    "The draft lays out a measured improvement for day-to-day chat. "
    "It groups related details and keeps the reading column easy to scan.\n\n"
)
CHAT = [
    {"role": "user", "content": "Can you help me plan a small weekend project?"},
    {"role": "assistant", "content": "# A simple plan\n\n" + MESSAGE * 24},
    {"role": "user", "content": "Show me a tiny interactive example."},
    {"role": "assistant", "content": "Here is an interactive example.\n\n" + FENCE + "ui-html\n" + INTERACTIVE + FENCE},
]


def _switch_to_appearance(page):
    page.evaluate("async () => { await switchPanel('settings'); switchSettingsSection('appearance'); }")
    page.wait_for_function("() => typeof document.querySelector('#settingsChatLayout').onchange === 'function'")
    return page.locator("#settingsChatLayout")


def _layout(page, value):
    select = _switch_to_appearance(page)
    with page.expect_response(lambda response: response.url.endswith("/api/settings") and response.request.method == "POST") as response:
        select.select_option(value)
    assert response.value.json()["chat_layout"] == value
    page.evaluate("async () => await switchPanel('chat')")
    expect(page.locator("html")).to_have_attribute("data-chat-layout", value)


def _assert_aligned(page):
    geometry = page.evaluate("""() => {
      const col = document.querySelector('#msgInner');
      const style = getComputedStyle(col);
      const text = col.getBoundingClientRect();
      const box = document.querySelector('.composer-box').getBoundingClientRect();
      return {textLeft:text.left + parseFloat(style.paddingLeft),
        textRight:text.right - parseFloat(style.paddingRight), boxLeft:box.left,
        boxRight:box.right, boxWidth:box.width, docWidth:document.documentElement.scrollWidth,
        viewport:innerWidth};
    }""")
    assert abs(geometry["textLeft"] - geometry["boxLeft"]) <= 17, geometry
    assert abs(geometry["textRight"] - geometry["boxRight"]) <= 17, geometry
    assert geometry["boxWidth"] <= 761 and geometry["docWidth"] <= geometry["viewport"] + 1, geometry


def _assert_reply_alignment(page):
    # Older avatar extensions set the body inset with !important after style.css.
    legacy_style = page.add_style_tag(content=":root .msg-body { padding-left: 40px !important; }")
    try:
        edges = page.locator(".assistant-turn").last.evaluate("""turn => {
          const left = selector => turn.querySelector(selector).getBoundingClientRect().left;
          const footer = turn.querySelector('.msg-foot');
          return {
            avatar: left('.msg-role .role-icon'),
            prose: left('.assistant-segment > .msg-body > p'),
            footer: footer.getBoundingClientRect().left + parseFloat(getComputedStyle(footer).paddingLeft),
          };
        }""")
        assert abs(edges["avatar"] - edges["prose"]) <= 1, edges
        assert abs(edges["avatar"] - edges["footer"]) <= 1, edges
    finally:
        legacy_style.evaluate("style => style.remove()")


def _snapshot(page, name):
    if target := os.environ.get("HERMES_FOCUS_PROOF_DIR"):
        Path(target).mkdir(exist_ok=True, parents=True)
        page.screenshot(path=str(Path(target) / f"{name}.png"), animations="disabled")


def _set_scroll(page, position):
    page.locator("#messages").evaluate(
        "(el, position) => { el.scrollTop = position === 'bottom' ? el.scrollHeight : position; }", position,
    )


def _fresh_chat_geometry(page):
    return page.evaluate("""() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const pane = rect('#mainChat');
      const heading = rect('#emptyState h2');
      const editor = rect('.composer-box');
      return {
        headingTop: heading.top - pane.top,
        gap: editor.top - heading.bottom,
        editorBottom: editor.bottom - pane.top,
        paneHeight: pane.height,
        fits: editor.left >= pane.left && editor.right <= pane.right,
        scrollFade: getComputedStyle(document.querySelector('#mainChat .messages-shell'),'::after').display,
      };
    }""")


def _assert_fresh_chat_centered(page):
    geometry = _fresh_chat_geometry(page)
    assert 0 < geometry["gap"] < 42, geometry
    assert geometry["scrollFade"] == "none", geometry
    center = (geometry["headingTop"] + geometry["editorBottom"]) / 2
    assert abs(center - geometry["paneHeight"] / 2) < 70 and geometry["fits"], geometry


def run_first_paint(page, base):
    settings_url = base + "/api/settings"
    response = page.request.post(settings_url, data={
        "chat_layout": "focus",
        "hide_empty_state_suggestions": True,
        "hide_empty_state_panel": False,
        "show_focus_composer_saved_prompts": False,
    })
    assert response.ok
    settings = page.request.get(settings_url).json()
    held = []
    waiting = False
    settings_unavailable = False

    def finish_settings(route):
        if settings_unavailable:
            route.fulfill(status=503, json={"error":"delayed settings unavailable"})
        else:
            route.fulfill(json=settings)

    def handle_settings(route):
        if route.request.method != "GET":
            route.continue_()
        elif waiting:
            held.append(route)
        else:
            finish_settings(route)

    def assert_focus_shell():
        expect(page.locator("html")).to_have_attribute("data-chat-layout", "focus")
        expect(page.locator(".app-titlebar-inner")).to_be_hidden()
        if settings_unavailable:
            expect(page.locator("#btnHamburger")).to_be_visible()
        else:
            expect(page.locator(".app-titlebar")).to_be_hidden()
        expect(page.locator("#emptyState .suggestion-grid")).to_be_hidden()
        expect(page.locator("#btnSavedPrompts")).to_be_hidden()
        _assert_fresh_chat_centered(page)

    page.route("**/api/settings", handle_settings)
    for settings_unavailable in (False, True):
        held.clear()
        waiting = True
        if settings_unavailable:
            page.set_viewport_size({"width":390, "height":844})
            page.reload(wait_until="domcontentloaded")
        else:
            page.goto(base, wait_until="domcontentloaded")
        assert_focus_shell()
        assert held, "the settings request should still be held at first paint"
        before = _fresh_chat_geometry(page)
        _snapshot(page, "new-chat-before-settings")
        waiting = False
        for route in held:
            finish_settings(route)
        page.wait_for_function("() => typeof S !== 'undefined' && S._bootReady")
        assert_focus_shell()
        after = _fresh_chat_geometry(page)
        assert abs(before["editorBottom"] - after["editorBottom"]) <= 4, (before, after)
        if not settings_unavailable:
            assert page.locator("#composerMobileConfigBtn").get_attribute("aria-label") == page.evaluate("t('focus_composer_more')")


def _assert_composer_focus_style(page):
    styles = page.evaluate("""() => {
      const root = document.documentElement;
      const originalSkin = root.dataset.skin;
      const editor = document.querySelector('#msg');
      const wrap = document.querySelector('#composerWrap');
      const box = wrap.querySelector('.composer-box');
      const previousTransition = box.style.transition;
      box.style.transition = 'none';
      const frameStyle = () => {
        const {borderColor, boxShadow, outlineStyle} = getComputedStyle(box);
        return [borderColor, boxShadow, outlineStyle];
      };
      const samples = {};
      for (const skin of ['default','graphite','codex','terracotta','github','geist-contrast']) {
        root.dataset.skin = skin;
        editor.blur();
        const idle = frameStyle();
        editor.focus();
        samples[skin] = {idle, focused:frameStyle()};
      }
      root.dataset.skin = 'default';
      editor.blur();
      const idle = frameStyle();
      wrap.classList.add('drag-over');
      samples.dragHighlight = frameStyle().some((value, i) => value !== idle[i]);
      wrap.classList.remove('drag-over');
      root.dataset.skin = originalSkin;
      box.style.transition = previousTransition;
      return samples;
    }""")
    assert styles.pop("dragHighlight"), styles
    for skin, sample in styles.items():
        assert sample["idle"] == sample["focused"], (skin, sample)


def run_fresh_chat(page, base, state):
    page.goto(base, wait_until="domcontentloaded")
    page.wait_for_function("() => typeof S !== 'undefined' && S._bootReady")
    page.evaluate("""async () => {
      const saved = await api('/api/settings', {method:'POST',
        body: JSON.stringify({hide_empty_state_suggestions:true, theme:'light', skin:'terracotta'})});
      window._hideEmptyStateSuggestions = saved.hide_empty_state_suggestions;
      applyEmptyStateSuggestionPref();
      document.documentElement.classList.remove('dark');
      document.documentElement.dataset.skin = saved.skin;
    }""")
    _layout(page, "focus")
    heading = page.locator("#emptyState h2")
    expect(heading).to_be_visible()
    heading.dblclick()
    assert page.evaluate("window.getSelection().toString()") == ""
    expect(heading).to_have_css("cursor", "default")
    expect(heading).to_have_css("caret-color", "rgba(0, 0, 0, 0)")
    _snapshot(page, "new-chat-desktop")
    _assert_fresh_chat_centered(page)
    _assert_composer_focus_style(page)

    page.set_viewport_size({"width":390, "height":844})
    _assert_fresh_chat_centered(page)
    _snapshot(page, "new-chat-phone")
    page.evaluate("document.documentElement.classList.add('dark')")
    _snapshot(page, "new-chat-phone-dark")
    _assert_composer_focus_style(page)

    page.set_viewport_size({"width":390, "height":405})
    short = _fresh_chat_geometry(page)
    assert 0 <= short["paneHeight"] - short["editorBottom"] < 25 and short["fits"], short
    page.set_viewport_size({"width":1440, "height":850})
    page.evaluate("window._hideEmptyStatePanel = true; applyEmptyStatePanelPref();")
    expect(page.locator("#emptyState")).to_be_hidden()
    hidden = _fresh_chat_geometry(page)
    assert 0 <= hidden["paneHeight"] - hidden["editorBottom"] < 25, hidden
    page.evaluate("window._hideEmptyStatePanel = false; applyEmptyStatePanelPref();")
    _assert_fresh_chat_centered(page)

    opening = "Testing a first message"
    answer = "A reply in the conversation."
    stream = "gui-final-only"

    def start(route):
        body = route.request.post_data_json
        assert body["message"] == opening
        sid = body["session_id"]
        deliver(state, stream, 0, "token", {"text": answer})
        deliver(state, stream, 1, "done", {"session": {
            "session_id": sid, "title": opening,
            "messages": [{"role":"user", "content":opening}, {"role":"assistant", "content":answer}],
        }})
        route.fulfill(json={"stream_id": stream, "session_id": sid})

    page.route("**/api/chat/start", start)
    editor = page.locator("#msg")
    original_editor = editor.element_handle()
    editor.fill(opening)
    editor.press("ControlOrMeta+a")
    assert editor.evaluate("el => el.selectionStart === 0 && el.selectionEnd === el.value.length")
    _assert_fresh_chat_centered(page)
    page.locator("#btnSend").click()
    expect(page.get_by_text(answer, exact=True)).to_be_visible()
    expect(page.locator("#emptyState")).to_be_hidden()
    docked = _fresh_chat_geometry(page)
    assert 0 <= docked["paneHeight"] - docked["editorBottom"] < 25 and docked["fits"], docked
    assert original_editor.evaluate("el => el === document.getElementById('msg')")
    _snapshot(page, "new-chat-after-send")
    page.locator("#btnNewChat").click()
    expect(page.locator("#emptyState h2")).to_be_visible()
    _assert_fresh_chat_centered(page)


def run_scroll_settle(page, base, state, device):
    opening = {"role": "user", "content": "Show a tall interactive preview."}
    answer = f'{FENCE}ui-html\n<div style="height:2400px">Tall scroll fixture</div>\n{FENCE}\n'
    stream = f"gui-scroll-settle-{device}"
    page.goto(base, wait_until="domcontentloaded")
    page.wait_for_function("() => S._bootReady && document.documentElement.dataset.hermesUiHtml")
    sid = import_session(page, [opening])
    page.evaluate("""([sid, stream]) => {
      S.busy = true;
      S.activeStreamId = stream;
      attachLiveStream(sid, stream);
    }""", [sid, stream])
    deliver(state, stream, 0, "token", {"text": answer})
    frame = page.locator(f"{CARD} iframe")
    pane = page.locator("#messages")
    expect(frame).to_be_visible()
    assert frame.bounding_box()["height"] >= 2400
    page.wait_for_function("""() => {
      const el = document.getElementById('messages');
      return el.scrollHeight - el.clientHeight > 1600 && _messageBottomDistance() <= 1;
    }""")
    box = pane.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.evaluate("""() => {
      const el = document.getElementById('messages');
      window.settleScrollSamples = [];
      el.addEventListener('scroll', () => {
        if (!S.busy) settleScrollSamples.push(_messageBottomDistance());
      });
    }""")
    deliver(state, stream, 1, "done", {"session": {
        "session_id": sid, "title": opening["content"],
        "messages": [opening, {"role": "assistant", "content": answer}],
    }})
    page.wait_for_function("() => !S.busy && !S.activeStreamId && _messageBottomDistance() <= 1")
    assert page.evaluate("([x, y]) => document.elementFromPoint(x, y) instanceof HTMLIFrameElement", [x, y])
    page.mouse.wheel(0, -180)
    page.wait_for_timeout(2150)  # Includes the last possible bottom-settle retry.
    observed = page.evaluate("() => ({gap: _messageBottomDistance(), samples: settleScrollSamples})")
    assert observed["gap"] > 100, observed
    samples = observed["samples"]
    first_away = next(i for i, gap in enumerate(samples) if gap > 100)
    assert min(samples[first_away:]) > 100, observed
    page.locator("#scrollToBottomBtn").click()
    page.wait_for_function("() => _messageBottomDistance() <= 1")
    print(f"Post-SSE scroll stays above the bottom ({device}): {observed}")


def run(page, base, state):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base, wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.dataset.hermesUiHtml && !!window.smd")
    sid = import_session(page, CHAT)
    frame = page.frame_locator(f"{CARD} iframe")
    expect(frame.locator("#count")).to_have_text("0")
    page.evaluate("""() => {
      document.documentElement.classList.remove('dark');
      document.documentElement.dataset.skin='terracotta';
    }""")
    _set_scroll(page, "bottom")
    _snapshot(page, "standard-desktop")
    page.locator("#msg").fill("A draft survives layout changes")
    page.wait_for_function("() => document.querySelector('#messages').scrollHeight > document.querySelector('#messages').clientHeight + 400")
    _set_scroll(page, 140)
    page.wait_for_function("""() => {
      const m = document.querySelector('#messages');
      return m.scrollTop > 80 && m.scrollHeight - m.scrollTop - m.clientHeight > 200;
    }""")
    before_scroll = page.locator("#messages").evaluate("el => el.scrollTop")
    _layout(page, "focus")
    after_scroll = page.locator("#messages").evaluate("el => el.scrollTop")
    assert abs(after_scroll - before_scroll) < 70, (before_scroll, after_scroll)
    expect(page.locator(".app-titlebar")).to_be_hidden()
    expect(page.locator("#msg")).to_have_value("A draft survives layout changes")
    for selector in ("#btnSavedPrompts", "#btnMic", "#btnVoiceMode", "#composerWorkspaceChip", "#profileChip"):
        expect(page.locator(selector)).to_be_hidden()
    for selector in ("#btnAttach", "#composerModelChip", "#composerMobileConfigBtn", "#btnSend"):
        expect(page.locator(selector)).to_be_visible()
    _assert_aligned(page)
    _assert_reply_alignment(page)
    _set_scroll(page, 0)
    page.wait_for_function("() => !document.querySelector('.messages-shell').classList.contains('focus-chat-scrolled')")
    _set_scroll(page, "bottom")
    page.wait_for_function("() => document.querySelector('.messages-shell').classList.contains('focus-chat-scrolled')")
    expect(frame.locator("#increment")).to_be_visible()
    frame.locator("#increment").click()
    expect(frame.locator("#count")).to_have_text("1")
    _snapshot(page, "focus-desktop")

    more = page.locator("#composerMobileConfigBtn")
    menu = page.locator("#composerMobileConfigPanel")
    more.focus()
    page.keyboard.press("Enter")
    expect(menu).to_be_visible()
    expect(menu.locator("#focusComposerToolsetsAction")).to_be_visible()
    expect(menu.locator("#composerMobileWorkspaceAction")).to_be_visible()
    expect(menu.locator("#composerMobileModelAction")).to_be_hidden()
    menu.locator("#focusComposerToolsetsAction").click()
    expect(page.locator("#composerToolsetsDropdown")).to_be_visible()
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(more).to_be_focused()
    more.click()
    menu.locator("#focusComposerWorkspacePanelAction").click()
    expect(page.locator(".rightpanel")).to_be_visible()
    page.wait_for_function("() => !document.querySelector('.layout').classList.contains('workspace-panel-collapsed')")
    _assert_aligned(page)
    page.evaluate("closeWorkspacePanel()")

    page.locator(".focus-sidebar-toggle").click()
    expect(page.locator(".layout")).to_have_class(re.compile(r"\bsidebar-collapsed\b"))
    page.locator('.rail [data-panel="chat"]').click()
    page.wait_for_function("() => !document.querySelector('.layout').classList.contains('sidebar-collapsed')")
    for width in (1280, 390):
        page.set_viewport_size({"width":width, "height":844})
        _assert_aligned(page)
        _assert_reply_alignment(page)
    expect(page.locator(".app-titlebar-inner")).to_be_hidden()
    expect(page.locator("#btnHamburger")).to_be_visible()
    expect(page.locator("#btnTitlebarNewChat")).to_be_visible()
    expect(page.locator("#composerModelChip")).to_be_hidden()
    page.locator("#btnHamburger").click()
    page.wait_for_function("() => document.querySelector('.sidebar').classList.contains('mobile-open')")
    page.evaluate("dismissMobileSidebar()")
    more.click()
    expect(menu.locator("#composerMobileModelAction")).to_be_visible()
    menu.locator("#focusComposerWorkspacePanelAction").click()
    page.wait_for_function("() => document.querySelector('.rightpanel').classList.contains('mobile-open')")
    page.evaluate("closeWorkspacePanel()")
    _set_scroll(page, "bottom")
    expect(frame.locator("#count")).to_have_text("1")
    _snapshot(page, "focus-phone")
    page.evaluate("document.documentElement.classList.add('dark')")
    expect(frame.locator("html")).to_have_attribute("data-theme", "dark")
    _assert_aligned(page)
    _snapshot(page, "focus-phone-dark")

    page.set_viewport_size({"width":1440, "height":850})
    _switch_to_appearance(page)
    chip = page.locator('[data-composer-control-key="hide_composer_saved_prompts"]')
    expect(chip).to_have_attribute("aria-checked", "false")
    with page.expect_response(lambda response: response.url.endswith("/api/settings") and response.request.method == "POST") as response:
        chip.click()
    prefs = response.value.json()
    assert prefs["show_focus_composer_saved_prompts"] and not prefs["hide_composer_saved_prompts"]
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("html")).to_have_attribute("data-chat-layout", "focus")
    expect(page.locator("#btnSavedPrompts")).to_be_visible()
    page.evaluate("sid => loadSession(sid)", sid)
    expect(frame.locator("#count")).to_have_text("0")
    run_stream(page, state, "compact_worklog", "gui-compact")
    _layout(page, "standard")
    expect(page.locator(".app-titlebar")).to_be_visible()
    page.evaluate("sid => loadSession(sid)", sid)
    page.set_viewport_size({"width":390, "height":844})
    _set_scroll(page, "bottom")
    _snapshot(page, "standard-phone")
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="hermes-focus-chat-") as directory:
        state = Path(directory)
        port = _free_port()
        base = f"http://127.0.0.1:{port}"
        env = {key: os.environ[key] for key in ("PATH", "LANG") if key in os.environ}
        env.update({
            "HOME":directory, "HERMES_HOME":directory, "HERMES_BASE_HOME":directory,
            "HERMES_WEBUI_STATE_DIR":str(state / "webui"), "HERMES_WEBUI_AGENT_DIR":str(state / "agent"),
            "HERMES_WEBUI_HOST":"127.0.0.1", "HERMES_WEBUI_PORT":str(port),
            "HERMES_WEBUI_SKIP_ONBOARDING":"1", "HERMES_WEBUI_EXTENSION_DIR":str(ROOT / "extensions"),
            "HERMES_WEBUI_EXTENSION_MANIFEST":"generative-ui/manifest.json",
        })
        (state / "agent").mkdir()
        (state / "agent" / "run_agent.py").write_text('"""Isolated test stub."""\n')
        with (state / "server.log").open("w+") as log:
            proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("browser_generative_ui.py")), "--fixture", directory], cwd=ROOT, env=env,
                                    stdout=log, stderr=subprocess.STDOUT)
            try:
                assert _wait_for_health(base, proc=proc)
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
                    page = browser.new_page(viewport={"width":1600, "height":950}, reduced_motion="reduce")
                    run(page, base, state)
                    fresh_page = browser.new_page(viewport={"width":1600, "height":950}, reduced_motion="reduce")
                    run_fresh_chat(fresh_page, base, state)
                    initial_page = browser.new_page(viewport={"width":1440, "height":900}, service_workers="block")
                    run_first_paint(initial_page, base)
                    for device, width in (("desktop", 1440), ("mobile", 390)):
                        scrolling_page = browser.new_page(viewport={"width": width, "height": 844}, service_workers="block")
                        run_scroll_settle(scrolling_page, base, state, device)
                        scrolling_page.close()
                    browser.close()
            except Exception:
                log.seek(0)
                print(log.read()[-3000:], file=sys.stderr)
                raise
            finally:
                _terminate_process(proc)
    print("Focus chat browser checks passed")


if __name__ == "__main__":
    main()
