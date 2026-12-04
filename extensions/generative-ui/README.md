# Generative UI for Hermes WebUI

Generative UI displays interactive HTML, CSS, SVG, Canvas 2D and JavaScript directly in assistant messages. It uses the WebUI's administrator-installed extension mechanism and the browser's native runtime. A conversation stores either inline source or a short artifact reference.

Use the WebUI revision that ships this directory. It contains the live Markdown notification, the native preview response, and the optional artifact API.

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
  document.getElementById('preview-button').addEventListener('click', () => {
    document.getElementById('result').textContent = 'Total: 134';
  });
</script>
```
````

## Installation

1. Deploy the WebUI revision that ships this directory. Copy this directory into the configured extension root as `generative-ui/`. The managed default is `$HERMES_WEBUI_STATE_DIR/extensions`, usually `~/.hermes/webui/extensions`.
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

4. Restart the WebUI if its environment or server code changed, then reload the browser and open a fresh chat. For an update limited to extension assets, copy the assets to the installed directory and reload the page. For rollback, remove the added assets from the manifest or environment override and remove the prompt lines added below. Restart when applicable and reload the page. Stored chat text remains available as Markdown.

### Always-on WebUI prompt

Merge [`webui-prompt.yaml`](webui-prompt.yaml) into the active Hermes profile's `config.yaml` after enabling the renderer. The default profile uses `~/.hermes/config.yaml`. If `platform_hints.webui.append` already contains instructions, append the new lines inside its existing YAML block. Keep existing values at other keys. Open a fresh chat to verify the prompt. Under the in-process WebUI backend, Hermes assembles this hint with `platform='webui'`.

### Optional advanced Skill

To make the detailed creative guidance available, copy `skills/generative-ui/SKILL.md` to `$HERMES_HOME/skills/generative-ui/SKILL.md` (by default `~/.hermes/skills/generative-ui/SKILL.md`). Check discovery with `hermes skills list` or `/skills list`. The platform prompt supplies the basic output protocol.

## Workspace files and attachments

Use inline `ui-html` for small visuals. For a larger visual, write the entry HTML and its named resources in the active workspace, then call `preview_ui`:

```json
{"source":"workspace:visuals/vps-map.html","assets":["coast.topojson","map.js"],"screenshot":true}
```

Files are relative to the entry HTML. For an uploaded HTML file use the returned upload filename, for example `attachment:vps-map.html`. The tool returns the fence to emit unchanged:

````markdown
```ui-html
artifact: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```
````

The example identifier is a placeholder. Each published snapshot contains the entry and the exact declared files. Loading the chat again uses that snapshot even after the input files change. Entry HTML is UTF-8 and limited to 1 MiB. A bundle can contain up to 32 assets and 8 MiB total. The browser receives the content directly from WebUI. For instance, use `fetch('./coast.topojson')`, `<script src="./map.js">`, or a relative stylesheet/image. Paths in stylesheet `url(...)` are relative to that stylesheet. Bundle JavaScript into a single file when it uses relative ES module imports. Artifact IDs belong to one chat.

### Enable publication and screenshot diagnostics

1. Copy the contents of `agent-plugin/` into `$HERMES_HOME/plugins/generative-ui-preview/`. Add `generative-ui-preview` to the existing `plugins.enabled` list in the WebUI profile. The tool is contributed to the `file` toolset.
2. Set `HERMES_WEBUI_GENERATIVE_UI_PLUGIN=1` for the WebUI process. That setting and the WebUI session context gate the tool.
3. To enable screenshots, install Playwright in a dedicated Python environment and make a Chromium binary available. Set `HERMES_WEBUI_GENERATIVE_UI_DIAGNOSTIC_PYTHON` to that environment's Python and `HERMES_WEBUI_GENERATIVE_UI_CHROMIUM` to Chromium. When WebUI runs as root, the diagnostic runs as `nobody`. Place the diagnostic runner and Python environment on a path accessible to that user, and set `HERMES_WEBUI_GENERATIVE_UI_DIAGNOSTIC_RUNNER` to the copied `diagnostic_runner.py`. Restart WebUI after changing its environment. A renderer-only installation can skip the plugin and use inline blocks.
4. Optionally add exact HTTPS origins separated by spaces in `HERMES_WEBUI_GENERATIVE_UI_ORIGINS`. The same origins are used in live previews and diagnostics. Browser CORS still applies to cross-origin fetches. Keep the environment entry with the rest of the WebUI extension settings.

The optional screenshot uses the same component renderer and the latest reported chat width and styling. In a session with no browser measurement, it reports its fallback size. Pass `width` to check a specific breakpoint. A screenshot is generated on the WebUI host, where installed fonts may differ from the user's browser. The tool returns bounded console messages and a screenshot path, and attaches the image when the active model supports native vision. Supply `question` to request analysis through the configured vision model on a text-only main model.

## Rendering and browser capabilities

- The extension tracks closed fences in live and historical assistant Markdown. Each slot follows the chat column during resize and retains its own browser frame across stream settlement and transcript rebuilds.
- In the chat transcript, the iframe grows and shrinks with its document so long visuals scroll with the surrounding reply. Use content-driven vertical layout and reserve scrollable areas for components that need them. The diagnostic screenshot has its own output size limit.
- HTML executes with the browser's regular DOM, CSS, SVG, Canvas, scripts, timers and animation APIs. The preview has a separate browser origin boundary and cannot read the host WebUI's DOM, cookies, or storage. Published artifacts expose their own 16 KiB, per-chat, per-artifact `localStorage` through the usual methods. Inline previews have transient storage. Native previews run scripts from the generated file, so install the extension only where the operator trusts the agents and data that create visuals.
- Use percentage widths and `@media` within the preview. `--ui-width` is the frame's current width in pixels. Theme variables include `--ui-background`, `--ui-foreground`, `--ui-muted`, `--ui-border`, and `--ui-accent`. The frame uses the chat font, text color and color scheme.
- Servers resolve and authorize named resources before supplying them to the preview. The runtime has a separate CSP for these resources and approved external origins.

## Verification

Run the protocol and manifest tests with `./scripts/test.sh tests/test_generative_ui.py tests/test_generative_ui_artifacts.py -q`. With Playwright and its Chromium shell installed, run `.venv/bin/python tests/browser_generative_ui.py`. The browser test boots the real WebUI with disposable state and serves deterministic SSE replies and historical sessions. Set `GENERATIVE_UI_CHROMIUM` to a Chromium binary when running the optional diagnostic browser test.

Try this in an enabled chat.

> 做一个可交互的计算器，支持四则运算，按钮点击后立即更新结果。把它直接展示在这条回复里。
