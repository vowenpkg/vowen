# Modern Web Checklist

Use these checks as a practical starting point. They summarize recurring browser
guidance; consult the current source when a feature or recommendation is unclear.

## Layout stability and performance

- Give images and video intrinsic `width` and `height` (or `aspect-ratio`) so the
  browser reserves their space before media loads.
- For long offscreen sections, consider `content-visibility: auto`; pair it with
  `contain-intrinsic-size` so skipped content still reserves realistic space.
- Measure before optimizing. Run `agent-browser vitals <url>` against the same route,
  viewport, data, and loading conditions before and after. Compare CLS and other
  reported metrics; inspect the affected UI if the result changes unexpectedly.
- A good CLS target is at most 0.1. Identify and correct the causes of higher shift,
  rather than hiding the metric or adding arbitrary reserved space.

## Motion and color scheme

- Keep motion tied to feedback, continuity, or hierarchy. Honor
  `prefers-reduced-motion`; remove or simplify nonessential movement when enabled.
- Check both light and dark color schemes when the page supports them. Use the
  browser's media emulation and verify the rendered colors, focus indicator, and
  contrast rather than relying on CSS inspection alone.
- Keep the selected scheme and reduced-motion state usable across initial render
  and subsequent interaction.

## Dialog behavior

- Open the dialog and verify initial focus lands at an appropriate control or title.
- Confirm keyboard focus remains inside while modal, background content is inert,
  Escape closes when appropriate, and focus returns to the invoking control.
- Try activating a background control while the dialog is open; it must not receive
  input when the dialog is modal.
- Prefer native `<dialog>` when its behavior fits; otherwise verify the chosen
  primitive implements the same modal contract.

## Evidence and sources

- Use `agent-browser snapshot`, `agent-browser get`, and keyboard interaction to
  inspect accessible names, focus, and state. Use `agent-browser vitals` for layout
  stability evidence. Consult the installed CLI's `modern-web-guidance` skill for
  exact current commands.
- Primary guidance: [Chrome Modern Web Guidance](https://developer.chrome.com/docs/modern-web-guidance/).
- Runtime browser workflow: [agent-browser skills](https://agent-browser.dev/skills).
