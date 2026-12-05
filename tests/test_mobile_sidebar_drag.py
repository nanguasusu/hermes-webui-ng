"""Phone drawer tracking with real Chromium touch input and production CSS."""
from pathlib import Path

import pytest

from tests.test_mobile_sidebar_back import browser, page  # noqa: F401


ROOT = Path(__file__).resolve().parents[1]
BOOT = (ROOT / "static/boot.js").read_text(encoding="utf-8")
SESSIONS = (ROOT / "static/sessions.js").read_text(encoding="utf-8")


@pytest.fixture
def drag(page):
    page.evaluate("""() => {
      document.body.innerHTML=`<div class="layout">
        <main class="messages" id="messages" style="height:700px;flex:none;width:100%">
          <div id="chatText" style="height:400px;padding:70px 24px">Conversation</div>
          <pre id="code" style="width:300px;overflow-x:auto;flex-shrink:0"><code>${'wide code '.repeat(100)}</code></pre>
          <div style="height:2000px;flex-shrink:0">More messages</div>
        </main>
        <aside class="sidebar"><div style="height:80px">History</div>
          <div class="session-list"><div class="session-item" id="dragRow">
          <button class="session-title session-open-control">Conversation A</button></div>
          <div style="height:2000px">Older conversations</div></div>
          <input id="search"></aside>
        <div class="mobile-overlay" id="mobileOverlay"></div>
        <button id="btnHamburger">Menu</button>
        <div id="composerWrap" style="position:fixed;bottom:0"><textarea id="msg">unsent draft</textarea></div>
      </div>`;
    }""")
    page.add_style_tag(path=str(ROOT / "static/style.css"))
    start = BOOT.index("const _PWA_SIDEBAR_SWIPE_EDGE")
    end = BOOT.index("\n_installPwaSidebarSwipeGesture();", start)
    page.add_script_tag(content=BOOT[start:end] + "\n_installPwaSidebarSwipeGesture();")
    page.evaluate("_setPanelInert(document.querySelector('.sidebar'),false)")
    cdp = page.context.new_cdp_session(page)
    cdp.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
    yield page, cdp
    cdp.detach()


def _touch(cdp, kind, x=0, y=250):
    cdp.send("Input.dispatchTouchEvent", {
        "type": kind,
        "touchPoints": [] if kind in {"touchEnd", "touchCancel"} else [
            {"x": x, "y": y, "id": 1}
        ],
    })


def _x(page):
    return page.locator(".sidebar").evaluate(
        "el=>new DOMMatrix(getComputedStyle(el).transform).m41")


def _open(page):
    page.evaluate("_openMobileSidebarFromGesture()")
    page.wait_for_timeout(300)


def test_drawer_follows_finger_before_release_and_only_then_adds_history(drag):
    page, cdp = drag
    width = page.locator(".sidebar").evaluate("el=>el.getBoundingClientRect().width")
    before = page.evaluate("history.length")
    # Start in the middle of chat, outside the old edge-only trigger strip.
    _touch(cdp, "touchStart", 110)
    _touch(cdp, "touchMove", 160)
    assert _x(page) == pytest.approx(-width + 50, abs=2)
    _touch(cdp, "touchMove", 280)
    assert _x(page) == pytest.approx(-width + 170, abs=2)
    opacity = page.locator("#mobileOverlay").evaluate("el=>+getComputedStyle(el).opacity")
    assert opacity == pytest.approx(170 / width, abs=0.02)
    assert page.evaluate("history.length") == before
    _touch(cdp, "touchEnd")
    page.wait_for_function("document.querySelector('.sidebar').classList.contains('mobile-open')")
    assert page.evaluate("history.length") == before + 1
    assert page.locator("#msg").input_value() == "unsent draft"
    page.evaluate("history.back()")
    page.wait_for_function("!document.querySelector('.sidebar').classList.contains('mobile-open')")


def test_short_slow_drag_returns_closed_without_history(drag):
    page, cdp = drag
    before = page.evaluate("history.length")
    _touch(cdp, "touchStart", 110)
    _touch(cdp, "touchMove", 160)
    page.wait_for_timeout(150)  # A paused release is not a fling.
    _touch(cdp, "touchEnd")
    page.wait_for_timeout(300)
    assert not page.locator(".sidebar").evaluate("el=>el.classList.contains('mobile-open')")
    assert page.evaluate("history.length") == before
    assert page.locator(".sidebar").evaluate("el=>getComputedStyle(el).visibility") == "hidden"


def test_left_drag_on_session_row_closes_without_row_release_or_action(drag):
    page, cdp = drag
    _open(page)
    page.evaluate("""() => {
      window.cancelledRow=0;window.rowReleases=0;
      const row=document.getElementById('dragRow');
      row.addEventListener('hermes:sidebar-drag',()=>cancelledRow++);
      row.addEventListener('touchend',()=>rowReleases++);
    }""")
    box = page.locator("#dragRow .session-title").bounding_box()
    y = box["y"] + box["height"] / 2
    x = min(box["x"] + box["width"] - 5, 260)
    _touch(cdp, "touchStart", x, y)
    _touch(cdp, "touchMove", x - 60, y)
    assert _x(page) == pytest.approx(-60, abs=2)
    _touch(cdp, "touchMove", max(1, x - 190), y)
    _touch(cdp, "touchEnd")
    page.wait_for_function("!_mobileSidebarHistoryClosing")
    assert not page.locator(".sidebar").evaluate("el=>el.classList.contains('mobile-open')")
    assert page.evaluate("cancelledRow") == 1
    assert page.evaluate("rowReleases") == 0
    assert page.evaluate("loaded") == []


@pytest.mark.parametrize("was_open", [False, True])
def test_cancel_restores_starting_state_and_cleans_paint(drag, was_open):
    page, cdp = drag
    if was_open:
        _open(page)
    before = page.evaluate("history.length")
    _touch(cdp, "touchStart", 250 if was_open else 110)
    _touch(cdp, "touchMove", 180)
    _touch(cdp, "touchCancel")
    assert page.locator(".sidebar").evaluate("el=>el.classList.contains('mobile-open')") == was_open
    assert page.locator(".mobile-dragging").count() == 0
    assert page.evaluate("history.length") == before


def test_vertical_scroll_keeps_drawer_closed(drag):
    page, cdp = drag
    _touch(cdp, "touchStart", 45, 350)
    for y in [320, 280, 230, 180]:
        _touch(cdp, "touchMove", 45, y)
    _touch(cdp, "touchEnd")
    page.wait_for_function("document.getElementById('messages').scrollTop>0")
    assert page.locator(".mobile-dragging,.mobile-open").count() == 0


def test_horizontal_code_scroll_is_not_a_drawer_drag(drag):
    page, cdp = drag
    box = page.locator("#code").bounding_box()
    y = box["y"] + box["height"] / 2
    _touch(cdp, "touchStart", 60, y)
    _touch(cdp, "touchMove", 210, y)
    _touch(cdp, "touchEnd")
    assert page.locator(".mobile-dragging,.mobile-open").count() == 0


def test_phone_rows_disable_swipe_actions_but_tablets_keep_them(page):
    # Execute the production admission predicate in its local closure context.
    start = SESSIONS.index("    const _isSessionSwipeTarget=()=>{")
    end = SESSIONS.index("\n    };", start) + len("\n    };")
    predicate = SESSIONS[start:end]
    page.add_script_tag(content="""
      const _gesturePointerType='touch',readOnly=false,_renamingSid=null,_sessionSelectMode=false;
    """ + predicate + "\nwindow.canSwipeRow=_isSessionSwipeTarget;")
    assert page.evaluate("canSwipeRow()") is False
    action_start = SESSIONS.index("    const _handleSessionSwipe=(signedDx,signedDy)=>{")
    action_end = SESSIONS.index("    const _commitSessionSwipe=", action_start)
    page.add_script_tag(content="let _gestureState='dragging';\n"
                            + SESSIONS[action_start:action_end]
                            + "\nwindow.trySwipeRow=_handleSessionSwipe;")
    assert page.evaluate("trySwipeRow(-250,0)") is False
    assert page.evaluate("trySwipeRow(250,0)") is False
    page.set_viewport_size({"width": 800, "height": 900})
    assert page.evaluate("canSwipeRow()") is True


@pytest.mark.parametrize("was_open", [False, True])
def test_short_fast_flick_commits_in_both_directions(drag, was_open):
    page, _ = drag
    if was_open:
        _open(page)
    # Controlled timestamps exercise the release velocity without depending on
    # how quickly the browser automation host delivers touch packets.
    page.evaluate("""wasOpen=>{
      const target=wasOpen?document.querySelector('.sidebar'):document.getElementById('chatText');
      const event=(x,t)=>({target,touches:[{clientX:x,clientY:250}],timeStamp:t,
        cancelable:true,preventDefault(){},stopPropagation(){}});
      _onPwaSidebarSwipeStart(event(180,100));
      _onPwaSidebarSwipeMove(event(wasOpen?150:210,120));
      _onPwaSidebarSwipeEnd({...event(0,130),touches:[]});
    }""", was_open)
    page.wait_for_function("!_mobileSidebarHistoryClosing")
    assert page.locator(".sidebar").evaluate("el=>el.classList.contains('mobile-open')") != was_open


def test_short_close_drag_returns_open_and_desktop_resize_cancels_paint(drag):
    page, cdp = drag
    _open(page)
    _touch(cdp, "touchStart", 250)
    _touch(cdp, "touchMove", 210)
    page.wait_for_timeout(150)
    _touch(cdp, "touchEnd")
    assert page.locator(".sidebar").evaluate("el=>el.classList.contains('mobile-open')")
    _touch(cdp, "touchStart", 250)
    _touch(cdp, "touchMove", 210)
    page.set_viewport_size({"width": 1280, "height": 800})
    page.wait_for_function("!document.querySelector('.sidebar').classList.contains('mobile-dragging')")
    assert page.locator(".sidebar").evaluate("el=>el.style.getPropertyValue('--sidebar-drag-x')") == ""
