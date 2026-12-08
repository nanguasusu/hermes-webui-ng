"""Real browser history traversal through the production phone panel handlers.

No Agent, API server, credentials, or live state is used. These tests exercise
Back/Forward, not Android's OS gesture animation (which needs a device check).
"""
import os
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
BOOT = (ROOT / "static/boot.js").read_text(encoding="utf-8")
SESSIONS = (ROOT / "static/sessions.js").read_text(encoding="utf-8")
PANELS = (ROOT / "static/panels.js").read_text(encoding="utf-8")
INDEX = (ROOT / "static/index.html").read_text(encoding="utf-8")


def _function(source, name):
    start = source.index(f"function {name}(")
    return source[start:source.index("\n}", start) + 2]


@pytest.fixture(scope="module")
def browser():
    playwright = pytest.importorskip("playwright.sync_api").sync_playwright().start()
    browser = playwright.chromium.launch(
        headless=True, channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
        args=["--no-sandbox", "--disable-dev-shm-usage"]
    )
    yield browser
    browser.close()
    playwright.stop()


def _navigation_script():
    setup = """
    const $=id=>document.getElementById(id);
    const S={session:{session_id:'a'},busy:true};
    window.loaded=[];
    window.routeEvents=0;
    window.documentIdentity={};
    function loadSession(sid){loaded.push(sid);}
    let _currentPanel='chat', _settingsDirty=false, _previewCurrentPath='', _workspacePanelMode='closed';
    const MAIN_VIEW_PANELS=['settings','tasks'];
    function _beforePanelSwitch(next){
        if(_currentPanel==='settings'&&_settingsDirty){
            window.settingsGuardTarget=next;
            return false;
        }
        return true;
    }
    function switchPanel(next){
        if(!_beforePanelSwitch(next))return;
        _currentPanel=next;
        if(typeof _syncMobileMainPanel==='function')_syncMobileMainPanel(next);
    }
    function _workspacePanelEls(){return {layout:document.querySelector('.layout'),panel:document.querySelector('.rightpanel')};}
    function syncWorkspacePanelUI(){}
    function _setWorkspacePanelDismissed(){}
    function _markWorkspacePanelClosedByUser(){}
    function renderBreadcrumb(){}
    function renderFileBreadcrumb(){}
    function toggleSidebar(){}
    function expandSidebar(){}
    function _syncMobileSidebarPanelFromMainView(){}
    function _releaseFocusFromClosedPanel(panel, target){if(target)target.focus();}
    function _sessionUrlForSid(sid){return '/session/'+sid+'?keep=1#draft';}
    function _sessionIdFromLocation(){return location.pathname.split('/').pop();}
    """
    # Register the existing route listener BEFORE boot, as in index.html.
    route_start = SESSIONS.index("  window.addEventListener('popstate', ")
    route_end = SESSIONS.index("\n  });", route_start) + len("\n  });")
    setup += SESSIONS[route_start:route_end]
    setup += "window.addEventListener('popstate',()=>{routeEvents++;});\n"
    # Keep the harness runnable against the unfixed source to demonstrate the
    # missing history layer as a behavioral failure, not a source lookup error.
    history_key = ("const _MOBILE_HISTORY_KEY=" if "const _MOBILE_HISTORY_KEY=" in BOOT
                   else "const _MOBILE_SIDEBAR_HISTORY_KEY=")
    if history_key in BOOT:
        history_start = BOOT.index(history_key)
        history_end = BOOT.index("function _setPanelInert(", history_start)
        setup += BOOT[history_start:history_end]
    for name in (
        "_isPhoneWidthViewport", "_isCompactWorkspaceViewport", "_isDesktopWidth",
        "_setPanelInert", "toggleMobileSidebar", "closeMobileSidebar",
        "dismissMobileSidebar", "_openMobileSidebarFromGesture", "mobileSwitchPanel",
        "_setWorkspacePanelMode", "openWorkspacePanel", "closeWorkspacePanel",
        "_hasWorkspacePreviewVisible", "_workspacePanelInvokerForBand",
        "handleWorkspaceClose",
    ):
        setup += _function(BOOT, name) + "\n"
    if "function _applyMobileWorkspaceRoute(" in BOOT:
        for name in ("_applyMobileWorkspaceRoute", "_syncMobileWorkspaceHistory"):
            setup += _function(BOOT, name) + "\n"
    setup += _function(PANELS, "_openProfileSwitchSessionBrowser") + "\n"
    setup += _function(SESSIONS, "_setActiveSessionUrl")
    return setup


@pytest.fixture
def page(browser):
    context = browser.new_context(viewport={"width": 390, "height": 844})
    context.route("**/*", lambda route: route.fulfill(
        content_type="text/html", body="""<!doctype html><html><body>
        <div class="layout"><button id="btnHamburger">Menu</button>
        <aside class="sidebar"><input id="search"></aside>
        <textarea id="msg">unsent draft</textarea><div id="mobileOverlay"></div></div>
        </body></html>"""))
    page = context.new_page()
    page.goto("https://hermes.test/session/a?keep=1#draft")
    page.evaluate("history.replaceState({session_id:'a',other:42},'')")
    chrome = INDEX[INDEX.index('<header class="app-titlebar"'):INDEX.index('<div class="layout">')]
    page.set_content(f"""<div class="test-toolbar">{chrome}</div>
        <div class="layout"><aside class="sidebar"><input id="search"></aside>
        <main class="main"><textarea id="msg">unsent draft</textarea></main>
        <aside class="rightpanel workspace-panel-collapsed"><div id="previewArea"></div><div id="fileTree"></div></aside>
        <div id="mobileOverlay"></div></div>""")
    page.add_script_tag(content=_navigation_script())
    page.add_script_tag(path=str(ROOT / "static/server-panel.js"))
    page.add_script_tag(path=str(ROOT / "static/browser-panel.js"))
    yield page
    context.close()


def _settled(page):
    page.wait_for_function("""typeof _mobileHistoryClosing === 'undefined'
        ? !_mobileSidebarHistoryClosing : !_mobileHistoryClosing""")


@pytest.mark.parametrize("opener", [
    "toggleMobileSidebar()", "_openMobileSidebarFromGesture()",
    "_openProfileSwitchSessionBrowser()",
])
def test_back_closes_drawer_without_leaving_or_reloading_chat(page, opener):
    page.evaluate("window.originalDocument=documentIdentity")
    before = page.url
    history_length = page.evaluate("history.length")
    page.evaluate(opener)
    assert page.evaluate("history.length") == history_length + 1
    assert page.url.endswith("#sidebar")
    page.evaluate("history.back()")
    page.wait_for_function("!document.querySelector('.sidebar').classList.contains('mobile-open')")
    assert page.url == before
    assert page.locator("#msg").input_value() == "unsent draft"
    assert page.evaluate("documentIdentity===originalDocument && S.busy")
    assert page.evaluate("loaded") == []
    assert page.evaluate("routeEvents") == 0
    assert page.evaluate("history.state") == {"session_id": "a", "other": 42}


def test_manual_close_and_repeated_open_leave_no_extra_back_steps(page):
    # An earlier chat provides an observable predecessor after all drawer closes.
    page.evaluate("history.pushState({session_id:'a',other:42},'', '/session/b')")
    for _ in range(3):
        page.evaluate("toggleMobileSidebar(); dismissMobileSidebar()")
        _settled(page)
        assert page.url.endswith("/session/b")
    page.evaluate("S.busy=false; history.back()")
    page.wait_for_url("**/session/a?keep=1#draft")


@pytest.mark.parametrize("close_first", [False, True])
@pytest.mark.parametrize("busy", [False, True])
def test_selecting_session_during_close_keeps_url_and_back_order(page, close_first, busy):
    page.evaluate("busy=>S.busy=busy", busy)
    page.evaluate("toggleMobileSidebar()")
    page.evaluate("""closeFirst=>{
        if(closeFirst)closeMobileSidebar();
        S.session={session_id:'b'};
        _setActiveSessionUrl('b');
    }""", close_first)
    _settled(page)
    page.wait_for_url("**/session/b?keep=1#draft")
    page.evaluate("S.busy=false; history.back()")
    page.wait_for_url("**/session/a?keep=1#draft")
    assert page.evaluate("loaded") == ["a"]


def test_reopen_before_close_settles_still_has_one_return_layer(page):
    page.evaluate("toggleMobileSidebar(); dismissMobileSidebar(); toggleMobileSidebar()")
    _settled(page)
    assert page.locator(".sidebar").evaluate("el=>el.classList.contains('mobile-open')")
    page.evaluate("history.back()")
    page.wait_for_function("!document.querySelector('.sidebar').classList.contains('mobile-open')")
    assert page.evaluate("routeEvents") == 0


def test_forward_restores_drawer_and_back_closes_it(page):
    page.evaluate("toggleMobileSidebar(); history.back()")
    page.wait_for_function("!document.querySelector('.sidebar').classList.contains('mobile-open')")
    page.evaluate("history.forward()")
    page.wait_for_function("document.querySelector('.sidebar').classList.contains('mobile-open')")
    page.evaluate("history.back()")
    page.wait_for_function("!document.querySelector('.sidebar').classList.contains('mobile-open')")
    assert page.evaluate("loaded") == []


def test_desktop_sidebar_does_not_add_history(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    before = page.evaluate("history.length")
    page.evaluate("_setPanelInert(document.querySelector('.sidebar'),true)")
    assert page.evaluate("history.length") == before


@pytest.mark.parametrize(("button", "route", "expanded"), [
    ("#btnServerPanel", "server",  "#serverPopover"),
    ("#btnBrowserPanel", "browser", "#browserPanel"),
])
def test_toolbar_back_retains_the_chat_and_browser_viewer(page, button, route, expanded):
    before = page.url
    page.locator(button).click(force=True)
    page.wait_for_url(f"**#{route}")
    if route == "browser":
        page.evaluate("window.originalViewer=document.querySelector('.browser-panel-frame')")
    page.evaluate("history.back()")
    page.wait_for_url(before)
    assert page.locator(expanded).evaluate("panel=>panel.hidden || panel.inert")
    if route == "browser":
        assert page.evaluate("originalViewer===document.querySelector('.browser-panel-frame')")
    assert page.locator("#msg").input_value() == "unsent draft"
    assert page.evaluate("loaded") == []
    page.evaluate("history.forward()")
    page.wait_for_url(f"**#{route}")
    assert not page.locator(expanded).evaluate("panel=>panel.hidden || panel.inert")
    if route == "browser":
        assert page.evaluate("originalViewer===document.querySelector('.browser-panel-frame')")


def test_workspace_back_reveals_file_list_then_chat(page):
    before = page.url
    page.evaluate("openWorkspacePanel()")
    page.wait_for_url("**#workspace")
    page.evaluate("""() => {
        _previewCurrentPath='readme.md';
        document.querySelector('#previewArea').classList.add('visible');
        document.querySelector('#fileTree').style.display='none';
        _syncMobileWorkspaceHistory();
    }""")
    page.wait_for_url("**#workspace/preview")
    page.evaluate("history.back()")
    page.wait_for_url("**#workspace")
    assert page.locator("#previewArea").evaluate("panel=>!panel.classList.contains('visible')")
    assert page.locator("#fileTree").evaluate("tree=>tree.style.display!== 'none'")
    page.evaluate("history.forward()")
    page.wait_for_url("**#workspace/preview")
    assert page.locator("#previewArea").evaluate("panel=>panel.classList.contains('visible')")
    page.evaluate("history.back()")
    page.wait_for_url("**#workspace")
    page.evaluate("history.back()")
    page.wait_for_url(before)
    assert page.locator(".rightpanel").evaluate("panel=>panel.inert")
    assert page.evaluate("loaded") == []


def test_settings_replaces_sidebar_entry_and_preserves_unsaved_guard(page):
    before = page.url
    history_length = page.evaluate("history.length")
    page.evaluate("toggleMobileSidebar(); mobileSwitchPanel('settings')")
    page.wait_for_url("**#settings")
    assert page.evaluate("history.length") == history_length + 1
    assert page.locator(".sidebar").evaluate("sidebar=>!sidebar.classList.contains('mobile-open')")
    page.evaluate("_settingsDirty=true; history.back()")
    page.wait_for_function("window.settingsGuardTarget==='chat'")
    assert page.url.endswith("#settings")
    assert page.evaluate("_currentPanel") == "settings"
    page.evaluate("_settingsDirty=false; switchPanel('chat')")
    page.wait_for_url(before)
    assert page.evaluate("_currentPanel") == "chat"
    assert page.evaluate("loaded") == []


def test_settings_discard_returns_to_existing_panel_entry(page):
    before = page.url
    page.evaluate("switchPanel('tasks'); switchPanel('settings'); _settingsDirty=true")
    page.wait_for_url("**#settings")
    page.evaluate("history.back()")
    page.wait_for_function("window.settingsGuardTarget==='tasks'")
    assert page.url.endswith("#settings")
    page.evaluate("_settingsDirty=false; switchPanel('tasks')")
    page.wait_for_url("**#panel/tasks")
    page.evaluate("history.back()")
    page.wait_for_url(before)
    assert page.evaluate("_currentPanel") == "chat"


def test_choosing_chat_consumes_the_panel_and_drawer_entries(page):
    before = page.url
    page.evaluate("switchPanel('tasks'); toggleMobileSidebar()")
    page.wait_for_url("**#sidebar")
    page.evaluate("switchPanel('chat')")
    page.wait_for_url(before)
    assert page.evaluate("_currentPanel") == "chat"
    assert page.locator(".sidebar").evaluate("sidebar=>!sidebar.classList.contains('mobile-open')")


def test_switching_conversation_does_not_carry_panel_fragment(page):
    page.evaluate("""() => {
        openWorkspacePanel();
        S.session={session_id:'b'};
        _setActiveSessionUrl('b');
    }""")
    _settled(page)
    page.wait_for_url("**/session/b?keep=1#draft")
    assert page.evaluate("loaded") == []
    page.evaluate("S.busy=false; history.back()")
    page.wait_for_url("**/session/a?keep=1#draft")
    assert page.evaluate("loaded") == ["a"]
