"""Read one visual preview from stdin and return pixels and diagnostics as JSON."""
import base64
import json
import os
import sys
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import TimeoutError as BrowserTimeout, sync_playwright


_ORIGIN = "http://hermes-preview.invalid"
_HARNESS = """<!doctype html><meta charset="utf-8"><style>
html,body{margin:0} iframe{display:block;width:100%;height:280px;border:0}
</style><body></body>"""
_START = """data => {
  const iframe = document.createElement('iframe');
  iframe.sandbox = 'allow-scripts';
  iframe.src = '/component';
  document.body.style.background = data.appearance.background;
  iframe.style.colorScheme = data.theme;
  window.preview = {ready:false, console:[]};
  const channel = new MessageChannel();
  iframe.addEventListener('load', () => {
    iframe.contentWindow.postMessage({type:'connect-preview'}, '*', [channel.port2]);
  }, {once:true});
  channel.port1.onmessage = ({data:message}) => {
    if (message.type === 'connected') channel.port1.postMessage({type:'render', ...data});
    else if (message.type === 'resize' && Number.isFinite(message.height) && message.height >= 0) {
      iframe.style.height = Math.min(720, Math.max(1, message.height)) + 'px';
    } else if (message.type === 'ready') window.preview.ready = true;
    else if (message.type === 'unavailable') window.preview.error = true;
    else if (message.type === 'diagnostic' && window.preview.console.length < 40) {
      window.preview.console.push({level:message.level, message:message.message, line:message.line});
    }
  };
  document.body.append(iframe);
}"""


def _render(config: dict, chromium: str) -> dict:
    width = config["layout"]["width"]

    def route_request(route):
        url = route.request.url
        if url == _ORIGIN + "/":
            route.fulfill(content_type="text/html; charset=utf-8", body=_HARNESS)
        elif url == _ORIGIN + "/component":
            route.fulfill(content_type="text/html; charset=utf-8", body=config["shell"],
                          headers={"Content-Security-Policy": config["policy"]})
        else:
            target = urlsplit(url)
            origin = f"{target.scheme}://{target.netloc}"
            if route.request.method in ("GET", "HEAD") and origin in config["origins"]:
                # Do not let a response redirect the diagnostics browser elsewhere.
                try:
                    response = route.fetch(max_redirects=0, timeout=3000)
                except BrowserTimeout:
                    route.abort()
                    return
                if 300 <= response.status < 400:
                    route.abort()
                else:
                    route.fulfill(response=response)
            else:
                route.abort()

    with tempfile.TemporaryDirectory(prefix="hermes-visual-browser-") as directory:
        os.environ.update(HOME=directory, XDG_CACHE_HOME=directory, XDG_CONFIG_HOME=directory)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=chromium, args=["--disable-dev-shm-usage"])
            context = browser.new_context(viewport={"width": width, "height": 740},
                                          color_scheme=config["layout"]["theme"], service_workers="block")
            context.route("**/*", route_request)
            page = context.new_page()
            page.goto(_ORIGIN + "/", wait_until="domcontentloaded", timeout=6000)
            page.evaluate(_START, config["payload"] | config["layout"])
            page.wait_for_function("() => preview.ready || preview.error", timeout=9000)
            if page.evaluate("preview.error || false"):
                return {"error": "The artifact did not initialize in the preview."}
            frame = page.frame_locator("iframe")
            frame.locator("body").evaluate("() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 700))])")
            page.wait_for_timeout(350)
            screenshot = page.locator("iframe").screenshot(timeout=5000, animations="disabled")
            return {"png": base64.b64encode(screenshot).decode("ascii"),
                    "console": page.evaluate("preview.console")}


if __name__ == "__main__":
    try:
        print(json.dumps(_render(json.load(sys.stdin), sys.argv[1]), ensure_ascii=False))
    except BrowserTimeout:
        print(json.dumps({"error": "Browser preview timed out while loading this artifact."}))
