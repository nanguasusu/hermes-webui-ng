"""Non-WebUI session visibility is opt-in in the server and browser."""

import json
from pathlib import Path

import pytest

from api import config


ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("stored", [None, {"onboarding_completed": False}, {"theme": "light"}])
def test_sidebar_filters_default_off(monkeypatch, tmp_path, stored):
    settings_file = tmp_path / "settings.json"
    monkeypatch.setattr(config, "SETTINGS_FILE", settings_file)
    if stored is not None:
        settings_file.write_text(json.dumps(stored), encoding="utf-8")
    settings = config.load_settings()
    assert settings["show_cli_sessions"] is False
    assert settings["show_sidebar_project_filters"] is False


def test_sidebar_opt_ins_survive_other_settings_saves(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "SETTINGS_FILE", tmp_path / "settings.json")
    config.save_settings({"show_cli_sessions": True, "show_sidebar_project_filters": True})
    config.save_settings({"theme": "light"})
    settings = config.load_settings()
    assert settings["show_cli_sessions"] is True
    assert settings["show_sidebar_project_filters"] is True

    config.save_settings({"show_cli_sessions": False})
    settings = config.load_settings()
    assert settings["show_cli_sessions"] is False
    assert settings["show_sidebar_project_filters"] is True


def test_boot_and_preferences_default_to_webui_only():
    boot = (ROOT / "static/boot.js").read_text(encoding="utf-8")
    panels = (ROOT / "static/panels.js").read_text(encoding="utf-8")
    assert "window._showCliSessions=s.show_cli_sessions===true" in boot
    assert "window._showCliSessions=false;" in boot
    assert "showCliCb.checked=settings.show_cli_sessions===true" in panels
