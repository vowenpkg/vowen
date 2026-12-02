---
name: authoring-logos
description: Design, preview, and refine vector SVG logos using an interactive pixel-guided HTML workbench, dual-theme size-ramp preview, and deterministic .mts generators.
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# Authoring logos

Explore and preview SVG logo geometry and typography in an interactive pixel-guided HTML workbench before locking winners into a Code-is-Law `.mts` generator.

1. Build every variant comparison sheet through `.vowen/scripts/gen/svg/logo-mockup.mts` (`buildTypographicGuides`, `renderPixelGuidesSvg`, `renderMockupSvg`, `renderLogoMockupHtml`). Avoid throwaway hand-crafted HTML pages.
2. Scaffold a clean standalone logo preview page using `renderLogoPreviewHtml` (and `forceSvgTheme` for `?theme=dark` / `?theme=light` SVG endpoints) with **no unrelated benchmark or navigation links**:
   - Top hero card + opposite-theme multi-size strip (`64 px`, `36 px`, `20 px`) so both light and dark themes stay visible simultaneously across all sizes.
   - Interactive **Swap Light / Dark** toggle swapping hero and strip themes while still showing both themes at once.
   - Interactive **Guides ON / OFF** toggle overlaying pixel/typographic guidelines directly on the hero mark.
3. Include **pixel and typographic guidelines** (`ascender`, `capHeight`, `xHeight`, `baseline`, `descender`, vertical alignment stems, construction curves, and ghosted carved geometry) with unclipped monospace labels.
4. Default experiment sheets (`/logo-exp.html`) to **Guides ON** (`guidesDefaultOn: true`) with a sticky toolbar for toggling guides, light/dark backgrounds, and layer display modes (`Ghost Overlay`, `Primary`, `Alt`, `Live Morph`), plus side-by-side stages and `260 px` README thumbnails (guides hidden in thumbnails).
5. Serve the standalone preview at `/logo.html` and interactive experiments at `/logo-exp.html` (via `portless` when available).
6. Never hand-edit checked-in `*-logo.generated.svg` files. Once the user locks in a variant, update the repository's `.mts` logo generator, optimize with `.vowen/scripts/gen/svg/optimize.mts` (or SVGO), and update exact geometry tests.
