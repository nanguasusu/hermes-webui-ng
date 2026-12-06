"""Optional WebUI tool for publishing and reviewing larger visual artifacts."""
import json
import os

from gateway.session_context import get_session_env
from tools.registry import tool_error, tool_result

def _native_vision_result(screenshot_path, question, annotate, result, lp_fallback_warning):
    """Native multimodal tool-result envelope (adapted to the post-68500d9ff9 core API).

    The old tools/browser_tool_vision module was deleted upstream; rebuild the same
    envelope from the surviving helpers in tools.vision_tools.
    """
    from tools.vision_tools import (
        _EMBED_MAX_DIMENSION,
        _build_native_vision_tool_result,
        _resize_image_for_vision,
    )
    from tools.vision_tools_history_budget import resolve_embed_target_bytes

    data_url = _resize_image_for_vision(
        screenshot_path, mime_type="image/png",
        max_base64_bytes=resolve_embed_target_bytes(),
        max_dimension=_EMBED_MAX_DIMENSION, force_jpeg=True,
    )
    native = _build_native_vision_tool_result(
        image_url=str(screenshot_path), question=question,
        image_data_url=data_url, image_size_bytes=screenshot_path.stat().st_size,
    )
    meta = native.setdefault("meta", {})
    meta["screenshot_path"] = str(screenshot_path)
    if lp_fallback_warning:
        meta["fallback_warning"] = lp_fallback_warning
    if annotate and result.get("data", {}).get("annotations"):
        meta["annotations"] = result["data"]["annotations"]
    native["text_summary"] = f"{native.get('text_summary', '')} Screenshot path: {screenshot_path}".strip()
    return native


def _analyze_screenshot_with_aux_llm(screenshot_path, question):
    """One-shot aux vision-LLM analysis (secret-redacted). call_llm(task="vision")
    routes to the configured vision model, replacing the removed _get_vision_model."""
    import base64
    vision_prompt = (
        "You are analyzing a screenshot of a page rendered in the Hermes WebUI.\n\n"
        f"User's question: {question}\n\n"
        "Provide a detailed and helpful answer based on what you see in the screenshot. "
        "If there are layout, contrast, or rendering problems, describe them precisely. "
        "Focus on answering the user's specific question."
    )
    data_url = "data:image/png;base64," + base64.b64encode(screenshot_path.read_bytes()).decode("ascii")
    from agent.auxiliary_client import call_llm
    response = call_llm(
        task="vision", temperature=0.1, timeout=120.0,
        messages=[{"role": "user", "content": [
            {"type": "text", "text": vision_prompt},
            {"type": "image_url", "image_url": {"url": data_url}},
        ]}],
    )
    from agent.redact import redact_sensitive_text
    return redact_sensitive_text((response.choices[0].message.content or "").strip())


_NAME = "preview_ui"
_DESCRIPTION = (
    "In WebUI, publish an HTML file and its named resources as an immutable preview, "
    "or inspect an already published preview. For publication, pass source "
    "'workspace:path/to/file.html' or 'attachment:file.html', plus any asset paths "
    "relative to that HTML file. Use the returned ui-html fence directly in chat. "
    "Set screenshot=true to get component pixels, actual preview width/theme, "
    "and browser diagnostic messages. An optional width tests a specific breakpoint."
)
_SCHEMA = {
    "name": _NAME,
    "description": _DESCRIPTION,
    "parameters": {
        "type": "object",
        "properties": {
            "source": {"type": "string", "description": "Workspace-relative or session attachment HTML, including its workspace: or attachment: prefix."},
            "assets": {"type": "array", "items": {"type": "string"}, "description": "Explicit resource names relative to the HTML file."},
            "artifact_id": {"type": "string", "description": "Existing artifact visible in this chat. Supply source or artifact_id."},
            "screenshot": {"type": "boolean", "description": "Render and return a component screenshot and diagnostics."},
            "width": {"type": "integer", "minimum": 200, "maximum": 2400, "description": "Viewport override in CSS pixels. Defaults to the latest measured width of this chat."},
            "question": {"type": "string", "description": "Optional focused question about the screenshot."},
        },
        "additionalProperties": False,
    },
}


def _enabled():
    return os.environ.get("HERMES_WEBUI_GENERATIVE_UI_PLUGIN") == "1"


def handle(args, **_):
    sid = get_session_env("HERMES_SESSION_ID")
    if not _enabled() or get_session_env("HERMES_SESSION_PLATFORM") != "webui" or not sid:
        return tool_error("Visual publication is available inside an active Hermes WebUI chat.")

    from api.generative_ui import load, publish
    from api.generative_ui_preview import capture

    source = args.get("source")
    artifact_id = args.get("artifact_id")
    assets = args.get("assets", [])
    width = args.get("width")
    question = args.get("question", "")[:400]
    if bool(source) == bool(artifact_id):
        return tool_error("Supply either source or artifact_id.")
    if width is not None and (type(width) is not int or not 200 <= width <= 2400):
        return tool_error("Width must be between 200 and 2400 CSS pixels.")

    try:
        if source:
            artifact_id, payload = publish(sid, source, assets)
        else:
            payload = load(sid, artifact_id)
    except (KeyError, OSError):
        return tool_error("The preview file or artifact was not found in this chat.")
    except ValueError as exc:
        return tool_error(str(exc))

    result = {"artifact_id": artifact_id, "ui_html": f"```ui-html\nartifact: {artifact_id}\n```"}
    if not args.get("screenshot"):
        return tool_result(result)

    from agent.redact import redact_sensitive_text
    from tools.vision_tools import _should_use_native_vision_fast_path

    try:
        screenshot, diagnostics = capture(sid, payload, width)
    except (OSError, RuntimeError) as exc:
        return tool_result(result | {"preview_error": str(exc)})
    for message in diagnostics["console"]:
        message["message"] = redact_sensitive_text(message["message"])
    result.update(diagnostics, screenshot_path=str(screenshot))
    question = question or "Inspect this generated WebUI component for readability, layout, and rendering errors."
    if _should_use_native_vision_fast_path():
        image = _native_vision_result(screenshot, question, False, {}, None)
        image["text_summary"] += "\n" + json.dumps(result, ensure_ascii=False)
        image["meta"].update(result)
        return image
    if args.get("question"):
        try:
            result["analysis"] = _analyze_screenshot_with_aux_llm(screenshot, question)
        except Exception:
            result["analysis_error"] = "Screenshot captured. The configured vision model did not return an analysis."
    return tool_result(result)


def register(ctx):
    ctx.register_tool(name=_NAME, toolset="file", schema=_SCHEMA, handler=handle,
                      check_fn=_enabled, description=_DESCRIPTION)
