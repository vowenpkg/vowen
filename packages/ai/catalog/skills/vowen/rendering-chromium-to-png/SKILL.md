---
name: rendering-chromium-to-png
description: Render pages to PNG and inspect pixels to catch real UI regressions.
user-invocable: true
allowed-tools: Read, Bash(node:*), Bash(agent-browser:*), Bash(ls:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# rendering-chromium-to-png

Type-checking and tests verify code _correctness_, not _feature correctness_ - a UI can be
green on `tsc`/`vitest` and render broken (empty section, stuck spinner, wrong colors, a
throw that aborts the render partway). This skill gives you eyes: render to a PNG, then
`Read` the PNG so the actual pixels enter context. It's the HOW behind the vowen's
"verify rendered output before commit" rule.

## Page mode - render any URL or local file

For a locally served app, run its existing development command through the package.json script
that launches it through `portless`, then pass the generated HTTPS `.localhost` URL to this
script. Do not invent a fixed port or a second server command. Use `file:` only for a genuinely
static page.

```sh
node .claude/skills/vowen/rendering-chromium-to-png/screenshot.mts <url|file> \
  [--out p.png] [--width 580] [--height 0=full] [--theme dark|light] [--wait 2500] [--full] \
  [--wait-for 'text=Ready'|'.selector'] [--steps flow.json]
```

Then `Read` the `--out` PNG. Defaults: 580px wide, full-page, dark theme, 2.5s settle.

### Scripted flows

A fresh, isolated browser session is used for each render. The CLI renderer does not import saved login state.

- `--steps <file>`: a JSON array of steps run before the capture, for flows that need
  driving first (log in, dismiss a dialog, navigate on):

  ```json
  [
    { "goto": "http://localhost:4000/auth/login?depscanTestUser=1" },
    { "click": "text=Continue with Email" },
    { "fill": { "selector": "input", "value": "testuser@example.invalid" } },
    { "press": "Enter" },
    { "waitFor": "text=Overview" },
    { "goto": "http://localhost:4000/dashboard/org/team/releases" },
    { "click": "text=Skip all" },
    { "wait": 800 }
  ]
  ```

- `--wait-for <selector>`: wait for a selector or `text=...` before capturing, instead of
  only sleeping `--wait <ms>`. Prefer it over long fixed sleeps - the capture is
  deterministic instead of racing the page. On a failed flow the script also writes
  `<out>.failed.png` with whatever rendered, so the miss is visible.

For gated screens, render a local mock page with representative UI state. The renderer does not load unpacked extensions or saved login state.

## How you actually "see" it

1. Run the script → it writes a PNG.
2. `Read` that PNG path. The harness decodes the image; the rendered pixels go into your
   context. You observe the UI the same as a human looking at a screenshot.

## Caveats (state these honestly in your summary)

- **Static snapshot, not interactive.** You can't hover/click/scroll in one shot. For a
  state behind a click, use `--steps` to drive the local page before capture.
- **Mock vs live data.** If the page needs a backend that isn't running, you're seeing
  empty/placeholder states - say so. (A built-in `?preview` mock, if the app has one, is
  still mock data; the layout/colors/bugs are real, the content isn't.)
- **No browser available** (headless CI without chromium): say so explicitly rather than
  claiming you verified - run `agent-browser install` first.

## Browser dependency

The Vowen CLI helper drives an isolated agent-browser session. If its browser binary is
missing, install it with `agent-browser install`.
