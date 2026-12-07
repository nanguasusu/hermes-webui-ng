"""Server disclosure receives real pointer input through the focus titlebar.

Uses shipped markup, styles and panel JS with synthetic metrics; no live API
or Hermes state is accessed.
"""
from pathlib import Path
import os

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("width,height,layout", [(390, 844, "focus"), (768, 844, "focus"),
    (1280, 844, "focus"), (390, 844, "classic"), (1280, 844, "classic"),
    (320, 568, "focus"), (390, 420, "focus"), (390, 260, "focus")])
def test_server_panel_pointer_disclosure(width, height, layout):
    pw = pytest.importorskip("playwright.sync_api")
    html = (ROOT / "static/index.html").read_text()
    chrome = html[html.index('<header class="app-titlebar"'):html.index('<div class="layout">')]
    with pw.sync_playwright() as p:
        browser = p.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
                                    args=["--no-sandbox", "--disable-dev-shm-usage"])
        context = browser.new_context(viewport={"width": width, "height": height},
                                      has_touch=width <= 900)
        page = context.new_page()
        page.route("**/*", lambda route: route.fulfill(json={
            "online": True, "host": {"name": "Test host", "cpu_model": "AMD EPYC 9754 128-Core Processor"},
            "mem": {"used_gb": 1.4, "total_gb": 3.6, "percent": 39},
            "disk": {"used_gb": 21.4, "total_gb": 58.4, "percent": 37},
            "vnc": {"ready": True, "port": 16083}}))
        page.goto("https://hermes.test/")
        page.set_content(f'<html data-chat-layout="{layout}"><body>{chrome}'
                         '<main class="main" id="mainChat"></main></body></html>')
        for name in ("style.css", "server-panel.css"):
            page.add_style_tag(path=str(ROOT / "static" / name))
        page.add_script_tag(path=str(ROOT / "static/server-panel.js"))
        button = page.locator("#btnServerPanel")
        popover = page.locator("#serverPopover")
        # Coordinate input deliberately avoids force-clicking through CSS.
        box = button.bounding_box()
        assert box
        if width <= 900:
            page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        else:
            page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        pw.expect(popover).to_be_visible()
        pw.expect(button).to_have_attribute("aria-expanded", "true")
        pw.expect(page.locator("#serverHostName")).to_have_text("Test host")
        page.wait_for_timeout(180)  # Wait for the entry animation before bounds checks.
        bounds = popover.bounding_box()
        assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= width
        assert bounds["y"] + bounds["height"] <= height
        if width <= 640:
            assert bounds["height"] <= 285
            assert bounds["width"] <= 300
            pw.expect(page.locator("#serverMemPct")).to_have_text("39%")
            pw.expect(page.locator("#serverDiskPct")).to_have_text("37%")
            cells = page.locator(".server-metric:not(.server-metric--plain)").all()
            assert len({round(cell.bounding_box()["y"]) for cell in cells}) == 1
        page.locator("#serverMoreBtn").click()
        pw.expect(page.locator("#serverMore")).to_be_visible()
        pw.expect(page.locator("#serverMoreCpu")).to_have_text("AMD EPYC 9754 128-Core Processor")
        pw.expect(page.locator("#serverMoreVncPorts")).to_have_text("16083 ✓")
        assert popover.evaluate("el=>el.getBoundingClientRect().bottom <= innerHeight")
        pw.expect(page.locator("#serverVncBtn")).to_have_count(0)
        page.keyboard.press("Escape")
        pw.expect(popover).to_be_hidden()
        button.click()
        pw.expect(popover).to_be_visible()
        button.click()
        pw.expect(popover).to_be_hidden()
        button.click()
        page.mouse.click(2, height - 2)
        pw.expect(popover).to_be_hidden()
        pw.expect(button).to_have_attribute("aria-expanded", "false")
        browser.close()
