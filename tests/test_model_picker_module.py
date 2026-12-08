"""Keep the shared model picker available before its app and share consumers."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"


def test_model_picker_has_one_owner():
    picker = (STATIC / "model-picker.js").read_text(encoding="utf-8")
    ui = (STATIC / "ui.js").read_text(encoding="utf-8")
    for boundary in (
        "function _modelProviderForSend(",
        "async function populateModelDropdown(",
        "function renderModelDropdown(",
        "function mountSettingsModelPicker(",
    ):
        assert boundary in picker
        assert boundary not in ui


def test_model_picker_present_before_classic_script_consumers_and_versioned():
    app = (STATIC / "index.html").read_text(encoding="utf-8")
    asset = '<script src="static/model-picker.js?v=__WEBUI_VERSION__" defer></script>'
    assert app.count(asset) == 1
    assert app.index('src="static/ui.js?v=') < app.index(asset)
    for name in ("sessions.js", "messages.js", "panels.js", "onboarding.js", "boot.js"):
        assert app.index(asset) < app.index(f'src="static/{name}?v=')
    share = (STATIC / "share.html").read_text(encoding="utf-8")
    assert share.index('src="/static/ui.js"') < share.index('src="/static/model-picker.js"')
    assert share.index('src="/static/model-picker.js"') < share.index('src="/static/share.js"')
    sw = (STATIC / "sw.js").read_text(encoding="utf-8")
    assert "'./static/model-picker.js' + VQ" in sw.split("const SHELL_ASSETS", 1)[1].split("];", 1)[0]
    routes = (ROOT / "api" / "routes.py").read_text(encoding="utf-8")
    assert '"model-picker.js"' in routes.split("_SHELL_ASSET_FILES:", 1)[1].split("def _shell_asset_stamp", 1)[0]
