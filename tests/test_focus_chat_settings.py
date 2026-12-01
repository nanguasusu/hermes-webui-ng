"""Focus chat preferences share the appearance settings store."""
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
