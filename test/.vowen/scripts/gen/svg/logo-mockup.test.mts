import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildTypographicGuides,
  forceSvgTheme,
  renderLogoMockupHtml,
  renderLogoPreviewHtml,
  renderMockupSvg,
  renderPixelGuidesSvg,
  writeLogoMockupHtml,
} from '../../../../../.vowen/scripts/gen/svg/logo-mockup.mts'

test('buildTypographicGuides builds standard and custom pixel-metric lines', () => {
  const full = buildTypographicGuides({
    ascender: 96,
    capHeight: 128,
    xHeight: 178,
    baseline: 424,
    descender: 448,
    extra: [{ y: 300, label: 'optical center', color: '#38bdf8' }],
  })
  assert.equal(full.length, 6)
  assert.equal(full[0]?.label, 'ascender (y=96)')
  assert.equal(full[3]?.label, 'baseline (y=424)')
  assert.equal(full[5]?.label, 'optical center')

  const minimal = buildTypographicGuides({ baseline: 400 })
  assert.equal(minimal.length, 1)
  assert.equal(minimal[0]?.label, 'baseline (y=400)')
})

test('renderPixelGuidesSvg and renderMockupSvg emit unclipped guides and overlays', () => {
  const guides = renderPixelGuidesSvg({
    horizontal: [
      { y: 96, label: 'h top <r0> & "1"', color: '#60a5fa', opacity: 0.65 },
      { y: 424, label: 'baseline', color: '#f43f5e' },
    ],
    vertical: [
      { x: 120, label: 'left stem', color: '#38bdf8' },
      { x: 420, label: 'right edge', color: '#38bdf8', opacity: 0.9 },
    ],
    curvePath: 'M200 400 L420 120',
    carvedSvg: '<circle cx="300" cy="300" r="5"/>',
  })
  assert.ok(guides.includes('class="guides"'))
  assert.ok(guides.includes('h top &lt;r0&gt; &amp; &quot;1&quot;'))
  assert.ok(guides.includes('left stem'))
  assert.ok(guides.includes('right edge'))
  assert.ok(guides.includes('M200 400 L420 120'))
  assert.ok(guides.includes('class="carved"'))

  assert.equal(renderPixelGuidesSvg({}), '<g class="guides" fill="none"></g>')

  const plainSvg = renderMockupSvg({ markInnerSvg: '<rect/>' })
  assert.ok(plainSvg.includes('viewBox="0 0 1050 524"'))
  assert.ok(!plainSvg.includes('class="guides"'))

  const customSvg = renderMockupSvg({
    markInnerSvg: '<rect/>',
    viewBox: '0 0 960 524',
    guides: {
      horizontal: [{ y: 100, label: 'top', color: '#fff' }],
      curvePath: 'M0 0 L10 10',
      curveColor: '#ff0',
    },
  })
  assert.ok(customSvg.includes('viewBox="0 0 960 524"'))
  assert.ok(customSvg.includes('stroke="#ff0"'))
})

test('renderLogoMockupHtml renders modes, side-by-side stages, and thumbnails', () => {
  const html = renderLogoMockupHtml({
    title: 'Logo Comparison',
    headingHtml: '<code>Brand</code> Logo Workbench',
    modes: [
      { id: 'ghost', label: 'Ghost Overlay' },
      { id: 'primary', label: 'Primary' },
      { id: 'alt', label: 'Alt' },
      { id: 'morph', label: 'Live Morph' },
    ],
    defaultMode: 'ghost',
    guidesDefaultOn: true,
    columns: 2,
    variants: [
      {
        id: 'v1',
        title: 'V1 · Recommended',
        subtitle: 'Balanced optical center',
        meta: '200 dots',
        badge: 'Recommended',
        recommended: true,
        thumbWidthPx: 280,
        stages: [
          { label: 'Primary', svg: '<svg/>' },
          { label: 'Alt', svg: '<svg/>' },
        ],
      },
      {
        id: 'v2',
        title: 'V2 · Single',
        subtitle: 'Control baseline',
        stages: [{ label: 'Only', svg: '<svg/>' }],
      },
    ],
  })
  assert.ok(html.includes('class="mode-ghost"'))
  assert.ok(html.includes('title="Hide guides"'))
  assert.ok(html.includes('guides-icon'))
  assert.ok(html.includes('README 280px:'))
  assert.ok(html.includes('class="pair"'))
  assert.ok(html.includes('class="single"'))
  assert.ok(html.includes('repeat(auto-fit, minmax(560px, 1fr))'))

  const minimal = renderLogoMockupHtml({
    title: 'Minimal',
    headingHtml: 'Minimal',
    guidesDefaultOn: false,
    variants: [
      {
        id: 'm1',
        title: 'M1',
        subtitle: 'S1',
        stages: [{ label: 'Stage', svg: '<svg/>' }],
      },
    ],
  })
  assert.ok(minimal.includes('class="no-guides"'))
  assert.ok(minimal.includes('title="Show guides"'))
  assert.ok(minimal.includes('grid-template-columns: 1fr;'))
})

test('renderLogoPreviewHtml renders dual-theme hero + size strip with swap and guides toggles', () => {
  const html = renderLogoPreviewHtml({
    title: 'Brand Logo',
    alt: 'Brand logo',
    lightSvgSrc: '/logo.generated.svg',
    darkSvgSrc: '/logo.generated.svg?theme=dark',
    guides: {
      horizontal: buildTypographicGuides({ ascender: 96, baseline: 424 }),
    },
    guidesDefaultOn: true,
    assetLinks: [
      { href: '/logo.generated.svg', label: 'logo.generated.svg' },
      { href: '/logo.generated.svg?theme=dark', label: '?theme=dark' },
    ],
  })
  assert.ok(html.includes('Brand Logo'))
  assert.ok(html.includes('data-icon="sun"'))
  assert.ok(html.includes('title="Light mode"'))
  assert.ok(html.includes('theme-icon-sun'))
  assert.ok(html.includes('theme-icon-moon'))
  assert.ok(html.includes('title="Hide guides"'))
  assert.ok(html.includes('guides-icon'))
  assert.ok(html.includes('class="guides-on"'))
  assert.ok(html.includes('height:64px'))
  assert.ok(html.includes('height:36px'))
  assert.ok(html.includes('height:20px'))
  assert.ok(html.includes('ascender (y=96)'))
  assert.ok(html.includes('logo.generated.svg'))

  const swappedNoGuides = renderLogoPreviewHtml({
    title: 'Brand Logo Swapped',
    alt: 'Brand',
    lightSvgSrc: '/logo.svg',
    darkSvgSrc: '/logo.svg?theme=dark',
    sizes: [48, 24],
    heroWidthPx: 360,
    defaultSwapped: true,
  })
  assert.ok(swappedNoGuides.includes('class="swapped"'))
  assert.ok(swappedNoGuides.includes('data-icon="moon"'))
  assert.ok(swappedNoGuides.includes('title="Dark mode"'))
  assert.ok(!swappedNoGuides.includes('id="toggle-guides"'))
  assert.ok(!swappedNoGuides.includes('class="links"'))
  assert.ok(swappedNoGuides.includes('height:48px'))
  assert.ok(swappedNoGuides.includes('width: 360px'))

  const guidesDefaultOff = renderLogoPreviewHtml({
    title: 'Guides Off',
    alt: 'Brand',
    lightSvgSrc: '/logo.svg',
    darkSvgSrc: '/logo.svg?theme=dark',
    guides: { horizontal: [{ y: 100, label: 'top', color: '#fff' }] },
    guidesDefaultOn: false,
    guidesViewBox: '0 0 800 400',
  })
  assert.ok(guidesDefaultOff.includes('title="Show guides"'))
  assert.ok(guidesDefaultOff.includes('viewBox="0 0 800 400"'))
})

test('forceSvgTheme forces dark or light theme on prefers-color-scheme SVG', () => {
  const svg =
    '<svg><style>.m{fill:#111}@media (prefers-color-scheme: dark){.m{fill:#f5f5f5}}</style></svg>'
  const dark = forceSvgTheme(svg, 'dark')
  assert.ok(dark.includes('.m{fill:#f5f5f5}'))
  assert.ok(!dark.includes('@media'))

  const light = forceSvgTheme(svg, 'light')
  assert.ok(light.includes('.m{fill:#111}'))
  assert.ok(!light.includes('#f5f5f5'))
})

test('writeLogoMockupHtml creates parent directories and writes UTF-8 HTML', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-logo-mockup-'))
  try {
    const target = path.join(dir, 'nested', 'logo-exp.html')
    const written = writeLogoMockupHtml(target, '<html>workbench</html>')
    assert.equal(written, path.resolve(target))
    assert.equal(readFileSync(written, 'utf8'), '<html>workbench</html>')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
