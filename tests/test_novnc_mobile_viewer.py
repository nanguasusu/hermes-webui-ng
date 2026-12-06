"""Isolated viewer failures; no credentials or live VNC services are used."""
import os
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("touch,width,original,mobile", [
    (True, 390, False, True), (True, 980, False, True),
    (False, 1280, False, False), (True, 390, True, False),
])
def test_old_entry_routes_phone_without_link_marker(touch, width, original, mobile):
    pw = pytest.importorskip("playwright.sync_api")
    router = (ROOT / "scripts/novnc-mobile/route-mobile.js").read_text()
    with pw.sync_playwright() as p:
        browser = p.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
                                    args=["--no-sandbox", "--disable-dev-shm-usage"])
        context = browser.new_context(viewport={"width": width, "height": 844}, has_touch=touch)
        page = context.new_page()
        page.route("**/*", lambda route: route.fulfill(content_type="text/html", body=(
            '<script>' + router + '</script><h1>original</h1>'
            if '/vnc.html' in route.request.url else '<h1>mobile</h1>')))
        page.goto("https://novnc.test/vnc.html?autoconnect=true" +
                  ("&hermes_original=1" if original else "") + "#password=fixture%26secret")
        pw.expect(page.locator("h1")).to_have_text("mobile" if mobile else "original")
        if mobile:
            assert page.evaluate("new URLSearchParams(location.search).get('password')") == "fixture&secret"
        browser.close()


@pytest.mark.parametrize("failure", ["module", "stall", "security", "password"])
def test_viewer_reports_failures_and_recovers(failure):
    pw = pytest.importorskip("playwright.sync_api")
    html = (ROOT / "scripts/novnc-mobile/hermes-mobile.html").read_text()
    # Only the RFB dependency and transport are fake. Production viewer code
    # owns all visible status, timeout, cleanup, password and retry behavior.
    module = """
    export default class RFB extends EventTarget {
      constructor() {
        super();
        setTimeout(()=>{
          if (window.testMode === 'security') this.dispatchEvent(new CustomEvent(
            'securityfailure', {detail:{reason:'fixture rejection'}}));
          if (window.testMode === 'password') this.dispatchEvent(new Event('credentialsrequired'));
          if (window.testMode === 'success') this.dispatchEvent(new Event('connect'));
        }, 10);
      }
      sendCredentials() {this.dispatchEvent(new Event('connect'));}
      disconnect() {window.disconnections++;}
    }
    """
    with pw.sync_playwright() as p:
        browser = p.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
                                    args=["--no-sandbox", "--disable-dev-shm-usage"])
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.add_init_script("""
          window.disconnections=0;window.closedSockets=0;
          const nativeTimeout=window.setTimeout;
          window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===20000?150:ms,...args);
          window.WebSocket=class extends EventTarget {
            constructor(){super();setTimeout(()=>this.dispatchEvent(new Event('open')),1);}
            close(){window.closedSockets++;}
          };
        """ + f"window.testMode={failure!r};")

        def route(request):
            if request.request.url.split("?")[0].endswith("/hermes-rfb-1.6-codecfix-20261206.js"):
                if failure == "module":
                    request.abort()
                else:
                    request.fulfill(content_type="text/javascript", body=module)
            else:
                request.fulfill(content_type="text/html", body=html)

        page.route("**/*", route)
        page.goto("https://novnc.test/hermes-mobile.html?password=fixture-secret")
        assert "password" not in page.evaluate("location.search")
        assert "fixture-secret" not in page.locator("body").inner_text()
        status = page.locator("#status")
        if failure == "module":
            pw.expect(status).to_contain_text("连接组件发生错误")
        elif failure == "stall":
            pw.expect(status).to_contain_text("连接超时")
            assert page.evaluate("closedSockets") >= 1
            assert page.evaluate("disconnections") >= 1
        elif failure == "security":
            pw.expect(status).to_contain_text("VNC 认证失败：fixture rejection")
        else:
            pw.expect(page.locator("#credentials")).to_be_visible()
            page.locator("#password").fill("fixture-password")
            page.locator("#credentials button").click()
            pw.expect(status).to_contain_text("已连接")
            assert page.locator("#password").input_value() == ""
        if failure != "module":
            page.evaluate("window.testMode='success'")
            page.locator("#retry").click()
            pw.expect(status).to_contain_text("已连接")
            pw.expect(page.locator("#notice")).to_be_hidden()
        browser.close()
