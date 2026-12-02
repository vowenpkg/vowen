---
name: testing-terminal-interfaces
description: Test terminal UIs with real PTYs, Termless rendering, dynamic-height SVG snapshots, and reusable copied test helpers.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# Testing Terminal Interfaces

Exercise terminal interfaces through a real PTY so the program sees terminal dimensions, input, and `isTTY` behavior. Feed the PTY output into Termless to assert cells and produce static or animated SVG evidence.

## Setup

1. Install `node-pty`, `@termless/core`, `@termless/xtermjs`, and `svgo` as development dependencies.
2. Copy [terminal-capture.mts](references/terminal-capture.mts) and [terminal-pty.mts](references/terminal-pty.mts) into the project's `test/helpers/` directory.
3. Copy [terminal-capture.test.mts](references/terminal-capture.test.mts) and [terminal-pty.test.mts](references/terminal-pty.test.mts) beside the helpers and adjust import paths only when the project uses another test layout.
4. Spawn the real CLI or UI with `spawnTermless`. Send keyboard input through the PTY, wait for meaningful screen text, and assert both the final result and the visible cells.

## Capture rules

- Use terminal dimensions from the current output stream, then `COLUMNS`/`LINES`, then a bounded CI default. Keep regression sizes for narrow and typical terminals.
- Capture the live terminal without resizing it. Crop only trailing unused rows from the copied cell data, preserving colored cells and a visible cursor.
- For animation, use a shared frame height equal to the largest occupied frame. This avoids clipping and layout jumps during playback.
- Disable nonessential animation during deterministic snapshots. Keep a separate animated capture for important keyboard flows.
- Store static SVG snapshots for visual regressions and reuse those exact existing SVGs in any local HTML report or portless review gallery.
- Never capture or rasterize PNG screenshots in CI or for HTML reports. Keep CI SVG-only so terminal tests do not bloat CI runtime; only render PNGs locally on demand when a human needs a raster attachment.
- Close the child PTY and Termless terminal in `finally`; do not leave terminal processes running after failures.

The references are copyable starter files. Keep the copied versions in sync with Vowen's helpers when their capture format or PTY lifecycle changes.
