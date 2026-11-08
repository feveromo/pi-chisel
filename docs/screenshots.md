# Reproduce the README screenshots

The README's still screenshots use native Pi **0.87.1** captures from the actual PTY smoke flow with a deterministic faux provider. The prompt and response are synthetic. These are UI demonstrations, not evidence of real-model editorial quality.

From the native `pi` branch, with `pi` on PATH and development dependencies installed:

```bash
PI_CHISEL_CAPTURE_DIR=/tmp/chisel-captures \
PI_CHISEL_SMOKE_DRAFT='fix the login bug' \
PI_CHISEL_SMOKE_RESULT='Fix the login bug: trace the existing login flow, identify the root cause, and make a targeted fix. Verify the failing case and keep unrelated behavior unchanged.' \
uv run --with pyte test/smoke-tui.py
```

Set `PI_BIN` to test another installed Pi binary. The capture header records its reported version. On the OMP `main` branch, use the same command with `OMP_CHISEL_` instead of `PI_CHISEL_`; it defaults to the pinned local OMP 18.18.2 binary.

Keep capture runs isolated (do not set `PI_CHISEL_CONFIGURED` / `OMP_CHISEL_CONFIGURED`). Use a public, non-sensitive workspace: the context inspector shows actual bounded project metadata. No real provider is called, and the smoke test also checks cancellation, source exclusion, retries, history, safe replacement, and explicit-only submission.

## Rendering and review

`test/terminal_capture.py`:

- Decodes the PTY byte stream incrementally and strictly, preserving Unicode split across reads instead of introducing replacement characters.
- Crops the overlay's real frame, excluding underlying editor/footer text.
- Places text on terminal-cell coordinates and renders box-drawing frames as SVG paths. Font fallback cannot break frame joins or shift text runs.
- Preserves captured colors, escapes SVG text, and rejects replacement glyphs or incomplete captures.

Only `pyte` is needed for capture, via the one-off `uv` command; no Python dependency is added to the extension. The standard-library regressions run with `npm run test:capture` and are included in `npm run validate`.

Review all four SVGs in a browser at README width before copying them into `docs/images/`. Check the original/rewrite text, complete action rows, frame joins, Unicode arrows, and the pre-send notice. Both runtime branches carry the same native Pi README images; OMP can generate its own captures for host-specific review. Keep the README's host/version and synthetic-provider disclaimer accurate when updating them.

## Package catalog preview

`docs/images/pi-chisel-review.png` is a 2x (1602 x 802) raster export of the review
SVG for the catalog's `pi.image` metadata. Export with librsvg to preserve the
terminal-cell text placement, fonts, and frame paths. On a Linux host with Python
GObject, Cairo, librsvg, and DejaVu Sans Mono installed:

```bash
/usr/bin/python3 - <<'PY'
import cairo, gi
gi.require_version('Rsvg', '2.0')
from gi.repository import Rsvg
handle = Rsvg.Handle.new_from_file('docs/images/pi-chisel-review.svg')
width, height = 1602, 802
surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, width, height)
viewport = Rsvg.Rectangle()
viewport.x = viewport.y = 0
viewport.width, viewport.height = width, height
assert handle.render_document(cairo.Context(surface), viewport)
surface.write_to_png('docs/images/pi-chisel-review.png')
PY
```

Inspect the PNG before publishing. The version-pinned public image URL is
documented in [publishing.md](publishing.md).

## Demo GIF

The animation at the top of the README shows a real rewrite. `test/record-demo.py` drives Pi in a pseudo-terminal through one real request to a real model and turns whole-screen frames into a GIF. Pi runs with a throwaway agent directory, quiet startup, and only Chisel plus the provider extension you pass, in a generated demo project at `/tmp/tasknest`, so none of your settings, sessions, or files appear. The model's output differs on every run, and the wait for it is cut to about two seconds of spinner.

From the native `pi` branch, with `ffmpeg` and the Python GObject and librsvg setup above installed:

```bash
uv run --with pyte test/record-demo.py docs/images/pi-chisel-demo.gif \
  --model claude-bridge/claude-opus-5-5 \
  --extension path/to/pi-claude-bridge/src/index.ts \
  --agent-file ~/.pi/agent/claude-bridge.json
```

`--extension` loads the model's provider, and `--agent-file` copies a provider's non-secret config into the throwaway agent directory; never pass credential files. `--draft` changes the typed text, and `--keep-frames DIR` keeps the SVG and PNG frames. Watch the whole GIF before committing it, and keep the README caption's Pi version and model accurate.

The README loads the GIF from jsDelivr pinned to a release tag (`cdn.jsdelivr.net/gh/feveromo/pi-chisel@pi-vX.Y.Z/docs/images/pi-chisel-demo.gif`), so it renders the same on GitHub, npm, and the Pi catalog, and `package.json` leaves it out of the npm package. After re-recording, point the URL at the release tag that contains the new GIF.
