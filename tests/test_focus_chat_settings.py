"""Focus chat preferences share the appearance settings store."""
import json
from urllib.request import Request, urlopen

from api import config


def test_focus_chat_layout_and_visibility_are_independent(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "SETTINGS_FILE", tmp_path / "settings.json")
    assert config.load_settings()["chat_layout"] == "standard"
    assert not config.load_settings()["show_focus_composer_saved_prompts"]

    config.save_settings({"hide_composer_saved_prompts": True, "font_size": "large"})
    config.save_settings({"chat_layout": "focus", "show_focus_composer_saved_prompts": True})
    focus = config.load_settings()
    assert focus["chat_layout"] == "focus"
    assert focus["show_focus_composer_saved_prompts"]
    assert focus["hide_composer_saved_prompts"]
    assert focus["font_size"] == "large"

    config.save_settings({"chat_layout": ["focus"], "show_focus_composer_mic": False})
    assert config.load_settings()["chat_layout"] == "focus"
    config.save_settings({"chat_layout": "standard"})
    standard = config.load_settings()
    assert standard["chat_layout"] == "standard"
    assert standard["hide_composer_saved_prompts"]
    assert standard["show_focus_composer_saved_prompts"]


def test_shell_uses_current_saved_layout_and_welcome_preferences(base_url):
    def save(prefs):
        request = Request(base_url + "/api/settings", data=json.dumps(prefs).encode(),
                          headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    def shell(path):
        with urlopen(base_url + path, timeout=5) as response:
            assert response.headers["Cache-Control"] == "no-store"
            return response.read().decode()

    focus = {
        "chat_layout": "focus",
        "hide_empty_state_suggestions": True,
        "hide_empty_state_panel": False,
        "show_focus_composer_saved_prompts": False,
    }
    with urlopen(base_url + "/api/settings", timeout=5) as response:
        settings = json.load(response)
    original = {key: settings[key] for key in focus}
    try:
        save(focus)
        for path in ("/", "/index.html", "/sessions", "/session/example"):
            html = shell(path)
            assert '<html lang="en" data-chat-layout="focus">' in html
            assert 'class="empty-state no-suggestions" id="emptyState"' in html
            assert 'class="icon-btn has-tooltip composer-control-hidden" id="btnSavedPrompts"' in html

        save({"chat_layout": "standard", "hide_empty_state_suggestions": False, "hide_empty_state_panel": True})
        html = shell("/")
        assert '<html lang="en" data-chat-layout="standard">' in html
        assert 'class="empty-state no-welcome" id="emptyState"' in html
    finally:
        save(original)
