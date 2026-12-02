---
name: authoring-charts
description: Create or refine SVG comparison charts for READMEs and benchmark reports using the vowen chart renderers.
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# Authoring charts

Generate charts from saved measurements through `.vowen/scripts/bench/*.mts`.
Edit canonical template sources in Vowen; regenerate the SVGs through the host repository's scripts.

1. Read [Markdown comparisons](references/markdown-comparisons.md). Identify the source measurements, chart generator, and host validation commands. Finish when each displayed claim has a measured source.
2. Use `chart-theme.mts`, `charts.mts`, `compact-query-chart.mts`, and `summary-chart.mts` for the supported layouts. Keep shared geometry, scaling, unit styling, and optional elements in `.mts`. Finish when generation produces the requested charts without hand-editing SVG output.
3. Review the editorial choices: title, highlights, notes, and measurement boundaries. Keep these choices in the caller's chart configuration. Finish when the chart tells the reader what the measurement means without repeating visible labels.
4. Run the host generator, SVG optimizer, and relevant checks. Use `gen/chart-references.mts` when the host uses hash-based Markdown image URLs. Inspect the rendered result at Markdown width, including reduced motion. Finish when labels fit, fast values remain visible, and links load the regenerated assets.

Keep sample counts and full provenance in the saved report and methodology document.
For PR-only charts, use [`gh --attach`](../../../../../../template/base/universal/docs/vowen/agents.md/github-attachments.md)
with `--body-file`. Keep generated review images out of commits and asset branches.
The skill guides editorial choices; shared renderer tests enforce the layout behavior.
