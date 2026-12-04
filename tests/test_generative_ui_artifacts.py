"""Immutable publication and conversation ownership of preview artifacts."""
from base64 import b64decode
from types import SimpleNamespace

import pytest

from api import generative_ui as ui


@pytest.fixture
def history(monkeypatch, tmp_path):
    ws = tmp_path / "workspace"
    (ws / "maps").mkdir(parents=True)
    (ws / "maps" / "map.html").write_text('<script src="./drawing.js"></script>')
    (ws / "maps" / "drawing.js").write_text("window.drawn = true;")
    (ws / "maps" / "coast.topojson").write_text('{"type":"Topology","arcs":[]}')
    sessions = {"first": SimpleNamespace(workspace=ws), "second": SimpleNamespace(workspace=ws)}
    monkeypatch.setattr(ui, "get_session_for_file_ops", sessions.__getitem__)
    monkeypatch.setattr(ui, "STATE_DIR", tmp_path / "state")
    return ws


def test_publish_is_immutable_and_scoped(history):
    identifier, payload = ui.publish("first", "workspace:maps/map.html", ["drawing.js", "coast.topojson"])
    again, _ = ui.publish("first", "workspace:maps/map.html", ["coast.topojson", "drawing.js", "drawing.js"])
    assert again == identifier
    assert b64decode(payload["files"]["coast.topojson"]["base64"]) == b'{"type":"Topology","arcs":[]}'
    (history / "maps" / "coast.topojson").write_text('{"type":"Topology","arcs":[[]]}')
    update, _ = ui.publish("first", "workspace:maps/map.html", ["drawing.js", "coast.topojson"])
    assert update != identifier
    assert ui.load("first", identifier) == payload
    with pytest.raises(FileNotFoundError):
        ui.load("second", identifier)


def test_attachment_html_is_scoped_to_its_conversation(history, monkeypatch, tmp_path):
    import api.upload

    inbox = tmp_path / "inbox"
    (inbox / "first").mkdir(parents=True)
    (inbox / "second").mkdir()
    (inbox / "first" / "attachment.html").write_text("<p>Attached visual</p>")
    monkeypatch.setattr(api.upload, "_session_attachment_dir", lambda sid: inbox / sid)
    _, document = ui.publish("first", "attachment:attachment.html", [])
    assert document["source"] == "<p>Attached visual</p>"
    with pytest.raises(FileNotFoundError):
        ui.publish("second", "attachment:attachment.html", [])


@pytest.mark.parametrize("source", ["workspace:/etc/passwd", "workspace:../map.html", "file:///tmp/map.html", "workspace:maps/.config.html"])
def test_publish_rejects_non_workspace_paths(history, source):
    with pytest.raises(ValueError):
        ui.publish("first", source, [])


def test_publish_rejects_symlink_escapes_and_oversized_resources(history, monkeypatch, tmp_path):
    outside = tmp_path / "coast.topojson"
    outside.write_bytes(b"fixture")
    (history / "maps" / "outside.topojson").symlink_to(outside)
    with pytest.raises(ValueError):
        ui.publish("first", "workspace:maps/map.html", ["outside.topojson"])
    monkeypatch.setattr(ui, "BUNDLE_LIMIT", 45)
    with pytest.raises(ValueError, match="byte limit"):
        ui.publish("first", "workspace:maps/map.html", ["coast.topojson"])


def test_layout_uses_latest_browser_measurement(history):
    layout = {"width": 410, "theme": "dark", "appearance": {
        "background": "#111", "foreground": "#fff", "muted": "#ccc",
        "border": "#444", "accent": "blue", "fontFamily": "sans-serif", "fontSize": "14px", "lineHeight": "1.5",
    }}
    ui.save_layout("first", layout)
    assert ui.layout_for("first") == layout
    assert ui.layout_for("second") is None
    with pytest.raises(ValueError):
        ui.save_layout("first", layout | {"width": 90000})


def test_component_diagnostics_reports_image_errors_and_measured_width(history, monkeypatch, tmp_path):
    import os
    import sys

    from api import generative_ui_preview as preview

    chromium = os.getenv("GENERATIVE_UI_CHROMIUM")
    if not chromium:
        pytest.skip("Set GENERATIVE_UI_CHROMIUM to exercise native browser diagnostics.")
    monkeypatch.setenv("HERMES_WEBUI_GENERATIVE_UI_DIAGNOSTIC_PYTHON", sys.executable)
    monkeypatch.setenv("HERMES_WEBUI_GENERATIVE_UI_CHROMIUM", chromium)
    monkeypatch.setattr(preview, "STATE_DIR", tmp_path / "state")
    ui.save_layout("first", preview._DEFAULT_LAYOUT | {"width": 391, "theme": "dark"})
    (history / "maps" / "map.html").write_text("""
      <p>Map</p><script>
      fetch('./coast.topojson').then(r => r.json()).then(data => console.warn(data.type));
      setTimeout(() => { throw new Error('test console exception'); }, 50);
      </script>
    """)
    _, bundle = ui.publish("first", "workspace:maps/map.html", ["coast.topojson"])
    picture, details = preview.capture("first", bundle)
    assert picture.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"
    assert (details["width"], details["theme"], details["width_source"]) == (391, "dark", "measured_chat")
    assert any(row["message"] == "Topology" for row in details["console"])
    assert any("test console exception" in row["message"] for row in details["console"])
