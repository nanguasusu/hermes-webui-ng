# Generative UI for Hermes WebUI

Generative UI displays interactive HTML, CSS, JavaScript and SVG directly in assistant messages. It uses the WebUI's administrator-installed extension mechanism and has no separate build step or runtime dependency. The source is stored in the conversation as ordinary Markdown.

The first supported WebUI baseline is `3568724525` (`exp-v0.52.666`). Use the WebUI revision containing the optional live Markdown notification for preview rendering before the turn ends.

## Protocol

An assistant opens a top-level backtick fence with exactly `ui-html`, emits a self-contained HTML fragment, and closes the fence on its own line. While visible replies stream, a placeholder covers the code from the opening fence until the preview has measured its content. A complete closing line starts the preview. Final answer only mode displays previews with the final answer. The terminal render also recognizes a closing fence at the end of the answer. Instructions and summaries can remain ordinary Markdown.

````markdown
```ui-html
<button id="preview-button" type="button">Show total</button>
<output id="result" aria-live="polite"></output>
<style>
  button { color: var(--ui-foreground); }
</style>
<script>
  document.getElementById('preview-button').onclick = () => {
    document.getElementById('result').textContent = 'Total: 134';
  };
</script>
```
````

## Installation

1. Deploy the WebUI revision with the live Markdown notification. Copy this directory into the configured extension root as `generative-ui/`. The managed default is `$HERMES_WEBUI_STATE_DIR/extensions`, usually `~/.hermes/webui/extensions`.
2. If using a manual extension manifest, merge the `generative-ui` entry into it and resolve the two scripts and stylesheet relative to that manifest. A standalone install may set `HERMES_WEBUI_EXTENSION_MANIFEST=generative-ui/manifest.json`.
3. If using Gallery extensions, leave its manifest handling in place. Append the following assets to the existing comma-separated environment variables, keeping script order. On systemd, a separate drop-in can add a later `EnvironmentFile` with the merged values, leaving the original environment file intact.

   | Variable | Assets to append |
   | --- | --- |
   | `HERMES_WEBUI_EXTENSION_SCRIPT_URLS` | `/extensions/generative-ui/protocol.js,/extensions/generative-ui/renderer.js` |
   | `HERMES_WEBUI_EXTENSION_STYLESHEET_URLS` | `/extensions/generative-ui/renderer.css` |

   For a service called `hermes-webui.service`, put the merged assignments in
   `/etc/systemd/system/hermes-webui.service.d/generative-ui.env` and add a new
   `generative-ui.conf` in the same directory.

   ```ini
   [Service]
   EnvironmentFile=/etc/systemd/system/hermes-webui.service.d/generative-ui.env
   ```

   Run `systemctl daemon-reload` before restarting. For this setup, rollback
   removes the two files added by this extension and reloads systemd.

4. Restart the WebUI if its environment or server code changed, then reload the browser and open a fresh chat. For an update limited to extension assets, copy the assets to the installed directory and reload the page. For rollback, remove only the added assets from the manifest or environment override, revert the deployed live notification with the rest of the release, restart when applicable, and reload the page. Stored chat text remains available as Markdown.

### Hermes Skill

Copy the repository's `skills/generative-ui/SKILL.md` into `$HERMES_HOME/skills/generative-ui/SKILL.md`. The user default is `~/.hermes/skills`. Use the intended profile's home for a named profile. Check discovery with `hermes skills list` or `/skills list`, then use a new session so Hermes builds a fresh skill index. The skill is optional for manually requested `ui-html` output.

## Rendering and isolation

- The extension observes visible assistant Markdown and uses the raw source for fence detection. The WebUI sends a page-local `hermes:live-assistant-markdown` event when the extension is enabled. Its detail carries the rendered body, session, stream, segment, visible Markdown and the source received so far. The event has no storage or SSE wire changes.
- A layout slot sits near each fenced block. The iframe stays in a separate layer of the same scroll container, outside WebUI transcript rewrites. A normal rerender or live-to-final handoff preserves the open iframe and its interaction state. Switching sessions or virtualizing a row out of view releases its preview; opening it again renders from the saved Markdown.
- Previews follow the chat's text color, font and theme. The frame is transparent and fits its reported content height up to 720 CSS pixels. Browser diagnostics show script errors. If the preview document fails to load, its code block becomes visible in the message again.
- The frame uses `srcdoc`, an opaque origin, and `sandbox="allow-scripts"`. Its CSP blocks network fetches, external resources and nested frames by default. The parent accepts readiness and height messages from the matching frame window and identifier. The iframe has no API bridge into WebUI.
- The extension itself is trusted WebUI code. This configuration is intended for a trusted, single-user Agent. Native JavaScript can still attempt to navigate its own frame, and the frame can consume browser CPU. Treat those as limits of the configuration.

## Verification

Run the protocol and manifest tests with `./scripts/test.sh tests/test_generative_ui.py -q`. With Playwright and its Chromium shell installed, run `.venv/bin/python tests/browser_generative_ui.py`. The browser test boots the real WebUI with disposable state and serves deterministic SSE replies and historical sessions.

Try this in an enabled chat.

> Show a weekly report for Monday 18, Tuesday 27, Wednesday 23, Thursday 35 and Friday 31. Give one sentence of Markdown, then render an SVG bar chart in a `ui-html` block. Use inline CSS and JavaScript so selecting a bar changes the visible detail. Write the maximum as ordinary Markdown below it.
