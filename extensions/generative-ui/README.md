# Generative UI for Hermes WebUI

Generative UI displays interactive HTML, CSS, SVG, Canvas 2D and JavaScript directly in assistant messages. It uses the WebUI's administrator-installed extension mechanism and ships its own script runtime. The source is stored in the conversation as ordinary Markdown.

Use the WebUI revision that ships this directory. It contains the live Markdown notification and the dedicated sandbox response required by the extension.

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

## Rendering and isolation

- The extension observes visible assistant Markdown and uses the raw source for fence detection. The WebUI sends a page-local `hermes:live-assistant-markdown` event when the extension is enabled. Its detail carries the rendered body, session, stream, segment, visible Markdown and the source received so far. The event has no storage or SSE wire changes.
- A layout slot sits near each fenced block. The iframe stays in a separate layer of the same scroll container, outside WebUI transcript rewrites. A normal rerender or live-to-final handoff preserves the open iframe and its interaction state. Switching sessions or virtualizing a row out of view releases its preview; opening it again renders from the saved Markdown.
- Previews follow the chat's text color, font and theme. The frame is transparent and fits its reported content height up to 720 CSS pixels. Browser diagnostics show script errors. If the preview document fails to load, its code block becomes visible in the message again.
- The dedicated HTTP document runs with `sandbox="allow-scripts"` and an opaque origin. Its CSP authorizes the bundled runtime scripts by hash, permits their WebAssembly initialization, and blocks outbound requests and embedded documents. Host and frame exchange preview source and bounded height reports over a private `MessageChannel`.
- The runtime filters generated HTML, SVG and styles. Generated JavaScript runs in its own QuickJS context with a limited DOM, events, timers, animation frames and Canvas 2D. Keep assets and data inline, use `addEventListener` inside `<script>`, and keep navigation, forms, service calls and browser storage out of the fragment. Older previews that use unavailable interfaces may retain their layout with reduced interactivity.
- The extension files are trusted software. Install them from a directory controlled by the WebUI administrator. `quickjs.vendor.js` includes `quickjs-emscripten-core@0.32.0` and `@jitl/quickjs-singlefile-cjs-release-sync@0.32.0`. See [`quickjs.LICENSE`](quickjs.LICENSE). To rebuild, export `load = () => newQuickJSWASMModuleFromVariant(variant)` from an entry file importing those packages. Bundle it with esbuild `0.28.2` and flags `--bundle --minify --format=iife --platform=browser --global-name=HermesPreviewVM --external:fs --legal-comments=none --supported:template-literal=false`.

## Verification

Run the protocol and manifest tests with `./scripts/test.sh tests/test_generative_ui.py -q`. With Playwright and its Chromium shell installed, run `.venv/bin/python tests/browser_generative_ui.py`. The browser test boots the real WebUI with disposable state and serves deterministic SSE replies and historical sessions.

Try this in an enabled chat.

> 做一个可交互的计算器，支持四则运算，按钮点击后立即更新结果。把它直接展示在这条回复里。
