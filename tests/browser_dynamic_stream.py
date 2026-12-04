#!/usr/bin/env python3
"""Verify Dynamic Stream in an isolated WebUI with deterministic chat SSE."""
import os
import re
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser_conversation_lifecycle import _start_webui_server, _terminate_process
from browser_reconnect_scene_redraw import INIT, fixture, session_route

ROOT = Path(__file__).resolve().parents[1]


def exercise(browser, base, workspace, width, reduced_motion):
    with browser.new_context(viewport={"width": width, "height": 844}, reduced_motion=reduced_motion) as context:
        context.add_init_script(INIT)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        stream_id = "run-fixture"
        session = dict(
            session_id="fixture", title="Dynamic Stream", workspace=workspace, model="",
            messages=[], message_count=0, tool_calls=[], active_stream_id=stream_id,
            pending_user_message="Check the steps", pending_started_at=1,
            runtime_journal_snapshot=fixture(0),
        )
        page.route("**/api/session?*", session_route(session, "fixture", workspace))
        page.route("**/api/chat/stream/status?*", lambda route: route.fulfill(json={"active": True}))
        page.goto(base, wait_until="load")
        page.wait_for_function("() => typeof loadSession==='function' && S._bootReady")
        page.evaluate("async () => {await switchPanel('settings'); switchSettingsSection('appearance');}")
        mode = page.locator('[data-chat-activity-mode="dynamic_stream"]')
        mode.click()
        expect(mode).to_have_attribute("aria-pressed", "true")
        expect(page.locator("#settingsAppearanceAutosaveStatus")).to_have_class(re.compile("is-saved"))
        page.reload(wait_until="load")
        page.wait_for_function("() => S._bootReady")
        assert page.evaluate("chatActivityMode()") == "dynamic_stream"
        page.evaluate("async () => {await switchPanel('chat'); await loadSession('fixture');}")
        page.wait_for_function("() => fixtureSources.some(s=>s.url.includes('api/chat/stream?')&&s.readyState===1)")
        page.evaluate("""() => {
            const source=fixtureSources.findLast(s=>s.url.includes('api/chat/stream?')&&s.readyState===1);
            window.emitStep=(type,data)=>source.emit(type,data);
        }""")

        slot = page.locator("#liveAssistantTurn .dynamic-run-step")
        current = slot.locator("[data-current-step]")
        composer = page.locator("#composerBox")
        page.evaluate("""() => emitStep('tool',{
            name:'terminal',tid:'first',args:{command:'printf first'},preview:'First step'
        })""")
        expect(current).to_contain_text("First step")
        expect(page.locator("#liveAssistantTurn .transparent-event-row").first).to_be_hidden()
        composer_y = composer.bounding_box()["y"]
        slot_y = slot.bounding_box()["y"]
        assert slot_y < composer_y
        page.evaluate("""() => emitStep('tool',{
            name:'read_file',tid:'second',args:{path:'second.txt'},preview:'Second step'
        })""")
        expect(current).to_contain_text("Second step")
        assert slot.bounding_box()["y"] == slot_y
        page.evaluate("() => emitStep('tool_complete',{name:'read_file',tid:'second',preview:'Second result'})")
        expect(current).to_contain_text("First step")
        page.evaluate("() => emitStep('tool_complete',{name:'terminal',tid:'first',preview:'First result'})")
        # Settled tools with the run still open used to blank the row; it must
        # now announce the model is working until the reply arrives.
        expect(current).to_contain_text("Thinking")
        assert composer.bounding_box()["y"] == composer_y
        assert slot.bounding_box()["y"] == slot_y

        # The answer must stream into the live turn. It used to stay hidden
        # until settle, which made Dynamic Stream look like a one-shot reply.
        page.evaluate("() => emitStep('token',{text:'The steps are '})")
        live_seg = page.locator('#liveAssistantTurn .transparent-event-row[data-event-type="prose"]').first
        expect(live_seg).to_be_visible()
        expect(live_seg).to_contain_text("The steps")
        # ...and the step line yields to it instead of sitting above the prose
        expect(page.locator("#liveAssistantTurn .dynamic-run-step-label")).to_have_count(0)
        expect(slot).to_be_hidden()

        reply = "The steps are complete."
        messages = [{"role": "user", "content": "Check the steps"},
                    {"role": "assistant", "content": reply, "_anchor_stream_id": stream_id}]
        settled = dict(session, active_stream_id=None, pending_user_message=None, messages=messages,
                       message_count=len(messages))
        page.evaluate("""session => {
            emitStep('token',{text:session.messages[1].content});
            emitStep('done',{status:'completed',session});
        }""", settled)
        turn = page.locator(".assistant-turn").filter(has_text=reply).last
        expect(turn.locator(".msg-body").last).to_have_text(reply)
        expect(turn).to_have_attribute("data-transparent-turn-collapsed", "1")
        expect(page.locator(".dynamic-run-step-label:visible")).to_have_count(0)
        row = turn.locator('[data-event-type="tool"]').first
        expect(row).to_be_hidden()
        toggle = turn.locator(".msg-role.assistant")
        toggle.click()
        expect(row).to_be_visible()
        page.evaluate("renderMessages({preserveScroll:true})")
        expect(row).to_be_visible()
        toggle.press("Enter")
        expect(row).to_be_hidden()
        assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="webui-dynamic-stream-") as temp:
        state = Path(temp)
        env = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "TMPDIR") if k in os.environ}
        env.update(HOME=temp, HERMES_HOME=temp, HERMES_BASE_HOME=temp,
                   HERMES_WEBUI_STATE_DIR=str(state / "webui"),
                   HERMES_CONFIG_PATH=str(state / "config.yaml"),
                   HERMES_WEBUI_HOST="127.0.0.1", HERMES_WEBUI_SKIP_ONBOARDING="1",
                   HERMES_WEBUI_AGENT_DIR=str(state / "no-agent"))
        proc, log, _, base = _start_webui_server(ROOT, env, state)
        try:
            with sync_playwright() as pw:
                with pw.chromium.launch(headless=True) as browser:
                    exercise(browser, base, temp, 1280, "no-preference")
                    exercise(browser, base, temp, 390, "reduce")
        finally:
            _terminate_process(proc)
            log.close()
    print("Dynamic Stream passed at 1280px and 390px.")


if __name__ == "__main__":
    main()
