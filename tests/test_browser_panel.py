"""Isolated browser-panel interactions with a substituted viewer document."""

import os
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("width, height, mode, reduced_motion", [
    (1440, 900, "classic", "no-preference"),
    (1024, 768, "focus", "no-preference"),
    (390, 844, "focus", "no-preference"),
    (320, 568, "classic", "reduce"),
])
def test_browser_panel(width, height, mode, reduced_motion):
    playwright = pytest.importorskip("playwright.sync_api")
    html = (ROOT / "static/index.html").read_text()
    chrome = html[html.index('<header class="app-titlebar"'):html.index('<div class="layout">')]
    with playwright.sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
                                     args=["--no-sandbox", "--disable-dev-shm-usage"])
        mobile = width <= 900
        page = browser.new_page(viewport={"width": width, "height": height}, has_touch=mobile,
                                reduced_motion=reduced_motion)
        page.route("https://hermes.test/**", lambda route: route.fulfill(
            content_type="text/html", body=(
                '<h1>Viewer fixture</h1><video id="videoStream"></video><script>'
                'Object.defineProperties(document.querySelector("video"), {'
                'videoWidth: {value: 1440}, videoHeight: {value: 900}});'
                '</script>')))
        mobile_mode = False

        def mode_route(route):
            nonlocal mobile_mode
            if route.request.method == "POST":
                mobile_mode = not mobile_mode
            bounds = ({"left": 454, "top": 27, "width": 532, "height": 865}
                      if mobile_mode else {"left": 0, "top": 27, "width": 1440, "height": 873})
            route.fulfill(json={"available": True, "mobile": mobile_mode, "crop": bounds})

        page.route("https://hermes.test/browser-view/mobile-mode", mode_route)
        page.goto("https://hermes.test/")
        page.set_content(
            f'<html data-chat-layout="{mode}"><body>{chrome}<div class="layout">'
            '<nav class="rail"></nav><div class="sidebar"></div>'
            '<main class="main"><textarea id="draft"></textarea></main></div></body></html>'
        )
        for stylesheet in ("style.css", "server-panel.css", "browser-panel.css"):
            page.add_style_tag(path=str(ROOT / "static" / stylesheet))
        page.add_script_tag(path=str(ROOT / "static/server-panel.js"))
        page.add_script_tag(path=str(ROOT / "static/browser-panel.js"))

        launch = page.locator("#btnBrowserPanel")
        panel = page.locator("#browserPanel")
        draft = page.locator("#draft")
        frame = page.locator(".browser-panel-frame")
        panel.evaluate("""panel => {
            window.drawerTransitions = [];
            panel.addEventListener("transitionend", event => {
                if (event.target === panel) window.drawerTransitions.push(event.propertyName);
            });
        }""")
        motion_property = "transform" if mobile else "flex-basis"
        settled = "() => !document.querySelector('#browserPanel').getAnimations().length"
        draft.fill("Unsent draft")
        playwright.expect(frame).to_have_count(0)
        if mobile:
            launch.tap()
        else:
            launch.click()
        playwright.expect(frame).to_have_attribute("src", "/browser-view/")
        playwright.expect(frame.content_frame.get_by_role("heading")).to_have_text("Viewer fixture")
        frame_body = frame.content_frame.locator("body")
        playwright.expect(frame_body).to_have_css("background-color", "rgb(250, 247, 240)")
        page.evaluate("document.documentElement.classList.add('dark')")
        playwright.expect(frame_body).to_have_css("background-color", "rgb(20, 20, 37)")
        page.evaluate("document.documentElement.classList.remove('dark')")
        playwright.expect(frame_body).to_have_css("background-color", "rgb(250, 247, 240)")
        page.wait_for_function(settled)
        assert page.evaluate("window.drawerTransitions") == (
            [motion_property] if reduced_motion == "no-preference" else [])
        mode = page.get_by_role("button", name="手机版")
        original_frame = frame.element_handle()
        playwright.expect(mode).to_have_attribute("aria-pressed", "false")
        stage = page.locator("#browserPanelStage")
        playwright.expect(stage).to_have_class("browser-panel-stage is-cropped")
        playwright.expect(frame).to_have_css("clip-path", "inset(27px 0px 0px)")
        if mobile:
            mode.tap()
        else:
            mode.click()
        playwright.expect(mode).to_have_attribute("aria-pressed", "true")
        playwright.expect(frame).to_have_css("width", "1440px")
        playwright.expect(frame).to_have_css("clip-path", "inset(27px 454px 8px)")
        mode.click()
        playwright.expect(mode).to_have_attribute("aria-pressed", "false")
        playwright.expect(frame).to_have_css("clip-path", "inset(27px 0px 0px)")
        assert frame.evaluate("(current, original) => current === original", original_frame)
        box = panel.bounding_box()
        assert box["x"] + box["width"] == width
        if mobile:
            assert box == {"x": 0, "y": 0, "width": width, "height": height}
        else:
            assert box["x"] > 0
            divider = page.locator("#browserPanelResize").bounding_box()
            x = divider["x"] + divider["width"] / 2
            y = divider["y"] + 50
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x - 64, y, steps=4)
            page.mouse.up()
            resized = panel.bounding_box()
            assert resized["width"] > box["width"]
            assert resized["x"] + resized["width"] == width
            fullscreen = page.locator("#browserPanelFullscreen")
            fullscreen.click()
            playwright.expect(fullscreen).to_have_attribute("aria-pressed", "true")
            assert panel.bounding_box()["width"] == width
            fullscreen.click()
            playwright.expect(fullscreen).to_have_attribute("aria-pressed", "false")
            assert panel.bounding_box()["width"] == resized["width"]
            fullscreen.click()
            playwright.expect(fullscreen).to_have_attribute("aria-pressed", "true")
        original = frame.element_handle()
        collapse = page.locator("#browserPanelCollapse")
        page.evaluate("window.drawerTransitions.length = 0")
        if mobile:
            collapse.tap()
        else:
            collapse.click()
        playwright.expect(panel).to_be_hidden()
        playwright.expect(frame).to_have_count(1)
        playwright.expect(launch).to_be_focused()
        playwright.expect(launch).to_have_attribute("aria-expanded", "false")
        assert page.evaluate("window.drawerTransitions") == (
            [motion_property] if reduced_motion == "no-preference" else [])
        if mobile:
            launch.tap()
        else:
            launch.click()
        playwright.expect(panel).to_be_visible()
        assert frame.evaluate("(current, original) => current === original", original)
        playwright.expect(frame.content_frame.get_by_role("heading")).to_have_text("Viewer fixture")
        page.locator("#browserPanelClose").click()
        playwright.expect(frame).to_have_count(0)
        playwright.expect(panel).to_be_hidden()
        playwright.expect(draft).to_have_value("Unsent draft")
        playwright.expect(launch).to_be_focused()
        browser.close()
