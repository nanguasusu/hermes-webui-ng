# Optional mobile noVNC entry

This companion viewer uses a bundled copy of the installed noVNC `core/rfb.js`, without
loading the standard UI's stored connection settings or defaults/mandatory
configuration requests. It keeps VNC authentication and shared-session behavior,
scales the remote screen locally, reports connection errors and a 20-second
startup timeout, supports password entry and retry, and links to the original UI.
The simplified viewer provides pointer input; the original UI remains available
for its keyboard, clipboard and other advanced controls.

Deployment: copy `hermes-mobile.html` into the existing noVNC web root alongside
`vnc.html` and `core/`. Generate the versioned component bundle below before
opening the viewer. Inline the contents of `route-mobile.js` in a plain
`<script>` at the very start of the original `vnc.html` head, before all module
scripts. The inline router detects mobile user agents or touch viewports up to
1024px and preserves query/fragment credentials when routing to the viewer.
It also supports the explicit `#hermes-mobile` link marker. The viewer's Original
link sets `hermes_original=1` to bypass automatic routing without a loop.

The WebUI server-panel client adds that fragment to its existing authenticated
redirect link at widths up to 640px. Browser redirects preserve the fragment when
the Location header has none. Authentication and password issuance remain owned
by the existing server redirect. The companion viewer keeps the incoming password
in memory and removes it from the current history entry; it neither stores it nor
logs it. Deploy the companion and router before enabling the mobile entry in the
WebUI client. Preserve a backup of the original noVNC page and reapply this small
integration after noVNC package upgrades. To roll back, remove the routing block
and the mobile fragment selection in `static/server-panel.js`.

Verification uses read-only shared sessions and checks real WebSocket/VNC
connections without recording desktop pixels. Cover phone entry through a 302,
stale stored host/port/path/encryption preferences, supplied/missing passwords,
retry, and the unchanged desktop entry. Also simulate module load failure,
WebSocket stalls and authentication failure using an isolated fixture, so no
invalid-password attempts or induced failures touch a live server. A successful
simulated phone connection does not certify a particular physical device.

## Bound optional codec detection

noVNC 1.6 awaits its WebCodecs H.264 hardware probe at module evaluation time.
A stalled `VideoDecoder.isConfigSupported()` or `decoder.flush()` prevents both
the standard UI and the lightweight viewer from loading, before WebSocket/VNC
connection begins. The companion timeout can report this phase but cannot settle
a pending dependency module in the same document.

Apply `patch-codec-probe.py` to the installed `core/util/browser.js` before using
the viewer. It verifies the expected source, saves a sibling backup and is
idempotent. It bounds the optional probe to 1500ms, returns false on rejection,
closes its test decoder/frame, and avoids creating a late decoder after timeout.
Normal supported and unsupported codec results retain their existing behavior;
VNC authentication and ordinary desktop encodings are unaffected. The source
patch must be reapplied after noVNC upgrades and intentionally rejects
unrecognized source rather than partially patching it. Restore the backup to
roll it back. Reload the whole viewer document after deploying; retrying within
an already-stalled module graph cannot reload the dependency.

Run `PLAYWRIGHT_CHANNEL=chrome ./scripts/test.sh tests/test_novnc_codec_probe.py tests/test_novnc_mobile_viewer.py -q`.
`NOVNC_ROOT` selects the noVNC 1.6 source tree. Codec regressions serve actual
module sources in an isolated browser and simulate pending support checks,
pending flush, rejection, support and lack of support. These are proof of the
startup fallback, not proof of a particular phone's hardware behavior.

## Versioned component bundle

The mobile viewer imports `hermes-rfb-1.6-codecfix-20261206.js`. Generate this
single ESM file from the patched installed source using esbuild 0.25.0:

```sh
esbuild /path/to/novnc/core/rfb.js --bundle --format=esm --target=es2022 \
  --outfile=/path/to/novnc/hermes-rfb-1.6-codecfix-20261206.js --legal-comments=inline
```

This is a one-time deployment tool, not a WebUI build/runtime dependency. The
bundle removes the browser's multi-request module dependency chain and gives the
codec fix a new cache identity; a CDN can otherwise serve an old unbounded
`core/util/browser.js` even after updating the origin file. Increment the bundle
filename and viewer import together for future changes. Keep the inline legal
comments. The generated bundle need not be tracked in this repository. To roll
back the entire integration, restore the original noVNC entry page and remove
the companion assets and WebUI link fragment as described above.
