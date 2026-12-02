---
name: html-report
description: Create an HTML evidence report and open it through the vowen portless server.
user-invocable: true
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# HTML report

Turn supplied evidence into one self-contained HTML report. Keep the work scoped to the report; app scaffolding and design research are unnecessary.

## Build

1. Write `index.html` with inline CSS and only the JavaScript the reader needs.
2. Use `vowenReportPath(scriptName)` from the [report-path helpers](../../../../../../.vowen/scripts/spend/report/path.mts). This places the page under the shared runtime reports directory.
3. Preserve sources, dates, units, and limits. Label observations **Measured**, modeled values **Estimated**, and desired values **Target**. Mark missing evidence **Unknown** and omit empty sections.
4. Use semantic headings and tables, readable contrast, visible keyboard focus, and a layout that fits narrow screens. Escape supplied text before inserting it into HTML.
5. Reuse [Vowen product styling](../designing-interfaces/references/socket-product-styling.md). Use its tokens and treatments instead of adding a palette.
6. Edit report copy with the [prose skill](../prose/SKILL.md).

## Serve and inspect

1. Reuse the reports server and portless route through `ensureReportsServer()` from [reports](../../../../../../.vowen/scripts/serve/reports.mts). Keep the shared proxy running.
2. Resolve the file URL with `reportHref(target)` from the [reports URL helper](../../../../../../.vowen/scripts/reports/url.mts). Keep the file under `vowenReportsRoot()` so it receives the portless origin.
3. Open the URL in a visible browser. Inspect the rendered labels, links, layout, and controls. Report any inspection failure.

## Complete

Return the absolute HTML path and live URL. State what was inspected and note evidence limits. Leave the shared server running.
