# Markdown comparison charts

## Titles and copy

Use the project name or a meaningful headline for a summary hero.
A title that lists performance, memory, and file size repeats its section labels.
Category charts retain visible titles that match their Markdown sections.

For a name-and-tagline heading, keep the project name bright and bold.
Use a dimmer, regular-weight separator and tagline on the same baseline.
Pass `title` and `tagline` separately to `summaryChart()`; its `taglineSeparator` defaults to `>` and also accepts an em dash.
Graphic heading separators can use an em dash when requested; this does not change the prose rule.
The renderer escapes each field and includes the complete heading in the accessible SVG title.
An absent or blank tagline emits neither a separator nor an empty text span.

Keep hero subtitles absent by default. Add one only when it adds context beyond the title and bar labels.
Put measurement scope, runtime, hardware, versions, and exclusions in footer notes.
Avoid repeating the compared libraries above bars that already name each library.

Keep benchmark counts out of hero copy. Preserve them with raw samples and the detailed methodology.
A count that defines a measurement, such as queries applied before measuring retained heap, can remain in its label.
Keep performance, memory, file size, then compiler links in that order when those links appear together.
Describe methodology in the benchmark document; leave chart padding and renderer options in code documentation.

## Shared renderer behavior

| Concern                                                    | Executable source                                                                |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Canvas, fonts, colors, dim units                           | `.vowen/scripts/bench/chart-theme.mts`                                           |
| Timing bars, log scale, failed-result handling             | `.vowen/scripts/bench/charts.mts`                                                |
| Four first-match highlights                                | `.vowen/scripts/bench/compact-query-chart.mts`                                   |
| Summary metrics, optional tagline/subtitle, footer spacing | `.vowen/scripts/bench/summary-chart.mts`                                         |
| SVG optimization and image URL refresh                     | `.vowen/scripts/gen/svg/optimize.mts`, `.vowen/scripts/gen/chart-references.mts` |

The comparison family uses a common 1100×720 canvas for consistent Markdown scaling.
Use thin gradient bars over dark rails. Timing categories use a labeled logarithmic scale when linear bars hide the fastest values.
Keep the lower log bound visible; log bar lengths do not express linear ratios.
Memory and size groups use zero-based linear scales. Show exact values beside the bars.

Use exact npm package spelling for both your library and competitors: inline code in prose and monospace in chart labels. For example, compare `nwsapi` with `@asamuzakjp/dom-selector`. Do not reserve branding for the favored library. Keep versions outside code spans unless they form a package spec. Graphic and project titles may retain branded capitalization.
Attach units to numbers and dim the unit relative to the number, including time, memory, size, ratios, and axis ticks.
Keep the primary note brighter than the smaller, right-aligned system metadata.
Give the metadata block more separation from the note than between its own lines, while keeping the bottom margin compact.
Honor reduced motion and retain visible final values when animation is disabled.

## Measurement and review

Compare the libraries directly on the same host. Exclude wrapper overhead when the claim concerns the engine itself.
For DOM engines, use native browser DOMs for standalone comparisons; label jsdom-specific measurements separately.
State retained heap versus peak or process memory, what the baseline excludes, and the scope and compression of size artifacts.
Keep all measured outcomes, including failures. Do not draw a success bar for an incorrect result.
Use all eligible cases for aggregate claims. The shared geometric mean gives each query ratio equal weight.
A four-row highlight chart can select examples, but the methodology must explain selection and retain the full dataset.

Inspect all referenced SVGs at the same display width. Check titles, text bounds, bar visibility, unit contrast, footer grouping, and reduced motion.
Use actual browser rendering for geometry and font checks. String inspection alone cannot establish that text fits.
