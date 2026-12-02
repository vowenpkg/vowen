# Visual verification - render it, then read the pixels

Type-checking and tests verify code _correctness_, not _feature correctness_. A UI can pass
`tsc` and `vitest` and still render broken: an empty section, a stuck spinner, wrong colors,
or a render that throws partway and aborts. The only way to know what a UI actually looks
like is to **look at it**. This is the technique for doing that.

Referenced by the `rendering-chromium-to-png` skill and the "verify rendered output before
commit" rule (`docs/vowen/agents.md/judgment-and-self-evaluation.md`).

## The mechanism

1. **Render to a PNG** with the isolated agent-browser CLI session through the
   `rendering-chromium-to-png` skill. The page runs its real CSS + JS.
2. **`Read` the PNG.** The harness decodes the image; the rendered pixels enter your context.
   You observe the UI the same way a human reads a screenshot - this is literal seeing, not
   inference from source.

The difference from code-reading: reasoning about what markup _should_ produce misses bugs
that only appear when it _actually_ runs. Real example (2026-06-04): a Chrome-extension
review panel looked correct in `review.mts`, but rendering it showed the whole diff/manifest/
scan area empty - a `const { counts } = review.summary.fileCounts` destructure threw
(`fileCounts` IS the counts; no `.counts`), aborting the render after the first section. The
source read fine; the pixels exposed it instantly.

## Two modes (via the rendering-chromium-to-png skill)

- **Page mode** - any URL or local HTML file → PNG.
- **Scripted page mode** - use the skill's `--steps` flow to interact with a locally served
  page before capture. The renderer does not load unpacked extensions or saved login state.

## When to reach for it

- **Before redesigning UI** - see the current state, don't redesign blind.
- **Before committing a UI/render change** - the vowen rule + the
  `verify-render-pre-commit-nudge` hook expect it.
- Iteratively: render → read → fix → render again, each state its own screenshot.

## Caveats - state them honestly in your summary

- **Local scripted flow.** `--steps` can click and fill before capture. Each render uses a
  fresh browser session; saved authentication state is not imported.
- **Mock vs live data.** If the backend isn't running you're seeing empty/placeholder states
  - say so. A built-in `?preview` mock is still mock content (layout/colors/bugs are real,
    the data isn't).
- **No browser available** (headless CI without chromium): say so explicitly rather than
  claiming you verified. Install with `agent-browser install`.

## The discipline

Never claim a UI change "looks right" or "renders correctly" without having rendered it.
"Works now" on a UI means _seen working_, not _type-checks_. If you genuinely can't render
(no browser), say that plainly in the summary instead of implying visual confirmation.
