"""Load the actual noVNC browser module with stalled hardware codec APIs."""
import os
from pathlib import Path
import runpy
from urllib.parse import urlparse

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("mode", ["support-pending", "flush-pending", "reject", "supported", "unsupported"])
def test_optional_codec_probe_cannot_block_module_loading(mode):
    pw = pytest.importorskip("playwright.sync_api")
    novnc = Path(os.environ.get("NOVNC_ROOT", "/usr/share/novnc")).resolve()
    target = novnc / "core/util/browser.js"
    if not target.exists():
        pytest.skip("Set NOVNC_ROOT to a noVNC 1.6 source directory")
    patch = runpy.run_path(str(ROOT / "scripts/novnc-mobile/patch-codec-probe.py"))
    source = patch["patch_source"](target.read_text())
    with pw.sync_playwright() as p:
        browser = p.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
                                    args=["--no-sandbox", "--disable-dev-shm-usage"])
        page = browser.new_page()

        def route(request):
            path = urlparse(request.request.url).path
            if path == "/":
                request.fulfill(content_type="text/html", body="<body>Isolated codec probe</body>")
                return
            file = (novnc / path.lstrip("/")).resolve()
            assert file.is_relative_to(novnc)
            request.fulfill(content_type="text/javascript", body=source if file == target else file.read_text())

        page.route("**/*", route)
        page.add_init_script("""
          window.closedDecoders=0;window.closedFrames=0;
          window.EncodedVideoChunk=class {};
          window.VideoDecoder=class {
            constructor(options){this.options=options;this.state='unconfigured';}
            static isConfigSupported(){SUPPORT}
            configure(){this.state='configured';}
            decode(){if(MODE==='supported')this.options.output({close(){closedFrames++;}});}
            flush(){return MODE==='flush-pending'?new Promise(()=>{}):Promise.resolve();}
            close(){this.state='closed';closedDecoders++;}
          };
        """.replace("SUPPORT", {
            "support-pending": "return new Promise(()=>{});",
            "reject": "return Promise.reject(new Error('fixture codec error'));",
            "unsupported": "return Promise.resolve({supported:false});",
        }.get(mode, "return Promise.resolve({supported:true});")).replace("MODE", repr(mode)))
        page.goto("https://novnc.test/")
        result = page.evaluate("""async()=>Promise.race([
          import('/core/util/browser.js').then(m=>({loaded:true,supported:m.supportsWebCodecsH264Decode})),
          new Promise(resolve=>setTimeout(()=>resolve({loaded:false}),3500))
        ])""")
        assert result == {"loaded": True, "supported": mode == "supported"}
        assert page.evaluate("closedDecoders") == (1 if mode in {"flush-pending", "supported"} else 0)
        assert page.evaluate("closedFrames") == (1 if mode == "supported" else 0)
        browser.close()
