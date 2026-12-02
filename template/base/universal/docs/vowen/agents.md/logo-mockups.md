# Logo mockups, preview, and pixel guidelines

Design and preview vector SVG logos in an interactive pixel-guided workbench before locking winners into generated assets.

1. Generate every variant comparison page through `.vowen/scripts/gen/svg/logo-mockup.mts` (`buildTypographicGuides`, `renderPixelGuidesSvg`, `renderMockupSvg`, `renderLogoMockupHtml`). Do not write throwaway hand-crafted HTML pages.
2. Provide a clean standalone logo preview page via `renderLogoPreviewHtml` (with `forceSvgTheme` for `?theme=dark` and `?theme=light` SVG URLs) without unrelated benchmark or navigation links:
   - Display a large hero card paired with an opposite-theme multi-size strip (`64 px`, `36 px`, `20 px`) so both dark and light appearances remain visible together.
   - Include a **Swap Light / Dark** button that swaps hero and strip themes while keeping both themes visible.
   - Include a **Guides ON / OFF** button that toggles pixel and typographic guidelines directly over the hero logo.
3. Include pixel and typographic guidelines (`ascender`, `capHeight`, `xHeight`, `baseline`, `descender`, vertical alignment stems, construction curves, and ghosted carved geometry) with unclipped monospace labels.
4. Default variant experiment sheets (`/logo-exp.html`) to **Guides ON** (`guidesDefaultOn: true`) with a sticky toolbar for toggling guides, light/dark themes, and layer modes (`Ghost Overlay`, `Primary`, `Alt`, `Live Morph`), plus side-by-side stages and `260 px` README thumbnails (guides hidden in thumbnails).
5. Serve the standalone preview at `/logo.html` and interactive experiments at `/logo-exp.html` (via `portless` when available).
6. Never hand-edit checked-in `*-logo.generated.svg` files. Once a variant is chosen, update the repository's `.mts` logo generator, optimize the output with `.vowen/scripts/gen/svg/optimize.mts`, and keep exact geometry assertions in unit tests.
