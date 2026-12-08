"""Integration boundaries for the extracted transcript code decorators."""

from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"


def test_code_blocks_load_after_ui_in_app_and_public_share():
    app = (STATIC / "index.html").read_text()
    asset = '<script src="static/code-blocks.js?v=__WEBUI_VERSION__" defer></script>'
    assert app.index('src="static/ui.js?v=') < app.index(asset) < app.index('src="static/messages.js?v=')
    share = (STATIC / "share.html").read_text()
    assert share.index('src="/static/ui.js"') < share.index('src="/static/code-blocks.js"') < share.index('src="/static/share.js"')
    sw = (STATIC / "sw.js").read_text()
    assert "'./static/code-blocks.js' + VQ" in sw.split("const SHELL_ASSETS", 1)[1].split("];", 1)[0]
    routes = (ROOT / "api" / "routes.py").read_text()
    assert '"code-blocks.js"' in routes.split("_SHELL_ASSET_FILES:", 1)[1].split("def _shell_asset_stamp", 1)[0]


def test_share_can_use_code_highlighting_without_i18n_or_private_globals():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node is required for the module scope test")
    result = subprocess.run(
        [node, "-"], text=True, capture_output=True, timeout=15, cwd=ROOT, input=r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({$: () => null, esc: String, _copyText: async () => {}});
vm.runInContext('window = globalThis;', context);
vm.runInContext(fs.readFileSync('static/code-blocks.js', 'utf8'), context);
assert.equal(typeof context.t, 'undefined'); // The public share has no i18n.js.
assert.equal(typeof context.initTreeViews, 'function');
assert.equal(typeof context.addCopyButtons, 'function');
assert.equal(typeof context._buildTreeDOM, 'undefined');
assert.equal(typeof context._loadJsyamlThen, 'undefined');
let highlighted = 0;
const block = {dataset:{}};
const share = {querySelectorAll(selector){
  assert.equal(selector, 'pre code:not([data-highlighted])');
  return block.dataset.highlighted ? [] : [block];
}};
context.highlightCode(share); // Prism is optional and may load later.
assert.equal(block.dataset.highlighted, undefined);
context.Prism = {highlightElement(code){assert.equal(code, block);highlighted++;}};
context.highlightCode(share);
context.highlightCode(share);
assert.equal(highlighted, 1);
assert.equal(block.dataset.highlighted, '1');
""",
    )
    assert result.returncode == 0, f"{result.stdout}\n{result.stderr}"
