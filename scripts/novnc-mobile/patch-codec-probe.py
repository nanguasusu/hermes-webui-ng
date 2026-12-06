"""Bound noVNC 1.6's module-level codec probe. No build step or dependencies."""
from pathlib import Path
import sys

MARKER = '// Hermes: optional codec detection must not block module loading.'


def patch_source(source):
    if MARKER in source:
        return source
    replacements = [
        ('async function _checkWebCodecsH264DecodeSupport() {',
         'async function _checkWebCodecsH264DecodeSupport(probe) {'),
        ('    let support = await VideoDecoder.isConfigSupported(config);',
         '    let support = await VideoDecoder.isConfigSupported(config);\n'
         '    if (probe.cancelled) return false;'),
        ('    let decoder = new VideoDecoder({',
         '    let decoder = probe.decoder = new VideoDecoder({'),
        ('output: (frame) => { gotframe = true; },',
         'output: (frame) => { gotframe = true; frame.close(); },'),
        ('supportsWebCodecsH264Decode = await _checkWebCodecsH264DecodeSupport();',
         '''// Hermes: optional codec detection must not block module loading.
const codecProbe = { cancelled: false, decoder: null };
let codecProbeTimer;
try {
    supportsWebCodecsH264Decode = await Promise.race([
        _checkWebCodecsH264DecodeSupport(codecProbe).catch(() => false),
        new Promise(resolve => {
            codecProbeTimer = setTimeout(() => resolve(false), 1500);
        }),
    ]);
} finally {
    clearTimeout(codecProbeTimer);
    codecProbe.cancelled = true;
    if (codecProbe.decoder && codecProbe.decoder.state !== 'closed') {
        try { codecProbe.decoder.close(); } catch (err) { /* Already closed. */ }
    }
}'''),
    ]
    for old, new in replacements:
        if source.count(old) != 1:
            raise ValueError('Unrecognized noVNC codec probe; refusing partial patch')
        source = source.replace(old, new, 1)
    return source


if __name__ == '__main__':
    target = Path(sys.argv[1])
    before = target.read_text()
    after = patch_source(before)
    if before != after:
        backup = target.with_name(target.name + '.before-hermes-codec-timeout')
        if not backup.exists():
            backup.write_text(before)
        target.write_text(after)
