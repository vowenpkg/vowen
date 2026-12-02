/**
 * @file Generic, zero-dependency interactive HTML workbench for pixel-guided
 *   SVG logo experiments (`/logo-exp.html`), with typographic/pixel-grid
 *   guidelines, trajectory overlays, ghost-layer comparison, README thumbnail
 *   strips, and light/dark theme toggling.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface PixelGuideLine {
  readonly y: number
  readonly label: string
  readonly color: string
  readonly opacity?: number
}

export interface VerticalGuideLine {
  readonly x: number
  readonly label: string
  readonly color: string
  readonly opacity?: number
}

export interface TypographicMetrics {
  readonly ascender?: number
  readonly capHeight?: number
  readonly xHeight?: number
  readonly baseline: number
  readonly descender?: number
  readonly extra?: readonly PixelGuideLine[]
}

export interface LogoGuideSpec {
  readonly horizontal?: readonly PixelGuideLine[]
  readonly vertical?: readonly VerticalGuideLine[]
  readonly xStart?: number
  readonly xEnd?: number
  readonly yStart?: number
  readonly yEnd?: number
  readonly labelX?: number
  readonly curvePath?: string
  readonly curveColor?: string
  readonly carvedSvg?: string
}

export interface LogoMockupStage {
  readonly label: string
  readonly svg: string
}

export interface LogoMockupVariant {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly meta?: string
  readonly badge?: string
  readonly recommended?: boolean
  readonly stages: readonly LogoMockupStage[]
  readonly thumbWidthPx?: number
}

export interface LogoMockupMode {
  readonly id: string
  readonly label: string
}

export interface LogoMockupPageOptions {
  readonly title: string
  readonly headingHtml: string
  readonly variants: readonly LogoMockupVariant[]
  readonly modes?: readonly LogoMockupMode[]
  readonly defaultMode?: string
  readonly guidesDefaultOn?: boolean
  readonly columns?: 1 | 2
}

export interface LogoAssetLink {
  readonly href: string
  readonly label: string
}

export interface LogoPreviewOptions {
  readonly title: string
  readonly alt: string
  readonly lightSvgSrc: string
  readonly darkSvgSrc: string
  readonly sizes?: readonly number[]
  readonly heroWidthPx?: number
  readonly guides?: LogoGuideSpec
  readonly guidesViewBox?: string
  readonly guidesDefaultOn?: boolean
  readonly defaultSwapped?: boolean
  readonly assetLinks?: readonly LogoAssetLink[]
  readonly headerHtml?: string
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/**
 * Stacked animated Sun (outline + 8 radial `.theme-ray` beams that radiate
 * outward on press) and Crescent Moon + 2 `.theme-star` 4-point sparkles that
 * drop in on press, adapted from Meander's `theme.js` SVG paths. Zero hover
 * animation — icons animate strictly on press.
 */
const THEME_TOGGLE_ICONS_SVG =
  '<svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path class="theme-ray" style="--dx:0;--dy:-1" d="M12 1V3"/>' +
  '<path class="theme-ray" style="--dx:0.71;--dy:-0.71" d="M18.36 5.64L19.78 4.22"/>' +
  '<path class="theme-ray" style="--dx:1;--dy:0" d="M21 12H23"/>' +
  '<path class="theme-ray" style="--dx:0.71;--dy:0.71" d="M18.36 18.36L19.78 19.78"/>' +
  '<path class="theme-ray" style="--dx:0;--dy:1" d="M12 21V23"/>' +
  '<path class="theme-ray" style="--dx:-0.71;--dy:0.71" d="M4.22 19.78L5.64 18.36"/>' +
  '<path class="theme-ray" style="--dx:-1;--dy:0" d="M1 12H3"/>' +
  '<path class="theme-ray" style="--dx:-0.71;--dy:-0.71" d="M4.22 4.22L5.64 5.64"/>' +
  '<circle class="theme-sun-core" cx="12" cy="12" r="5"/>' +
  '</svg>' +
  '<svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">' +
  '<path class="theme-moon-body" d="M19 14.79C18.8427 16.4922 18.2039 18.1144 17.1582 19.4668C16.1126 20.8192 14.7035 21.8458 13.0957 22.4265C11.4879 23.0073 9.74798 23.1181 8.0795 22.7461C6.41102 22.3741 4.88299 21.5345 3.67423 20.3258C2.46546 19.117 1.62594 17.589 1.25391 15.9205C0.881876 14.252 0.992717 12.5121 1.57346 10.9043C2.1542 9.29651 3.18083 7.88737 4.53321 6.84175C5.8856 5.79614 7.5078 5.15731 9.21 5C8.21341 6.34827 7.73385 8.00945 7.85853 9.68141C7.98322 11.3534 8.70386 12.9251 9.8894 14.1106C11.0749 15.2961 12.6466 16.0168 14.3186 16.1415C15.9906 16.2662 17.6517 15.7866 19 14.79Z"/>' +
  '<path class="theme-star theme-star-1" d="M18.3707 1C18.3707 3.22825 16.2282 5.37069 14 5.37069C16.2282 5.37069 18.3707 7.51313 18.3707 9.74138C18.3707 7.51313 20.5132 5.37069 22.7414 5.37069C20.5132 5.37069 18.3707 3.22825 18.3707 1Z"/>' +
  '<path class="theme-star theme-star-2" d="M13.2 1C13.2 1.94 12.44 2.7 11.5 2.7C12.44 2.7 13.2 3.46 13.2 4.4C13.2 3.46 13.96 2.7 14.9 2.7C13.96 2.7 13.2 1.94 13.2 1Z"/>' +
  '</svg>'

/**
 * Animated pixel-guidelines SVG icon (outer frame + 2 horizontal + 2 vertical
 * dashed guide hairlines that snap into place on press ON; zero hover
 * animation).
 */
const GUIDES_ICON_SVG =
  '<svg class="guides-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
  '<line class="guide-h guide-h1" x1="2" y1="6.5" x2="22" y2="6.5" stroke-dasharray="2.5 2.5"/>' +
  '<line class="guide-h guide-h2" x1="2" y1="17.5" x2="22" y2="17.5" stroke-dasharray="2.5 2.5"/>' +
  '<line class="guide-v guide-v1" x1="6.5" y1="2" x2="6.5" y2="22" stroke-dasharray="2.5 2.5"/>' +
  '<line class="guide-v guide-v2" x1="17.5" y1="2" x2="17.5" y2="22" stroke-dasharray="2.5 2.5"/>' +
  '<rect class="guide-box" x="6.5" y="6.5" width="11" height="11" rx="1.5"/>' +
  '</svg>'

const THEME_TOGGLE_CSS = `
    .icon-btn,
    .theme-toggle {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 34px;
      height: 34px;
      padding: 0;
    }
    .guides-icon {
      width: 17px;
      height: 17px;
      overflow: visible;
      pointer-events: none;
    }
    .icon-btn[data-anim='on'] .guide-h1 {
      animation: guide-slide-down 300ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .icon-btn[data-anim='on'] .guide-h2 {
      animation: guide-slide-up 300ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .icon-btn[data-anim='on'] .guide-v1 {
      animation: guide-slide-right 300ms cubic-bezier(0.22, 1, 0.36, 1) 40ms both;
    }
    .icon-btn[data-anim='on'] .guide-v2 {
      animation: guide-slide-left 300ms cubic-bezier(0.22, 1, 0.36, 1) 40ms both;
    }
    @keyframes guide-slide-down {
      0% { opacity: 0; transform: translateY(-3px); }
      100% { opacity: 1; transform: translateY(0); }
    }
    @keyframes guide-slide-up {
      0% { opacity: 0; transform: translateY(3px); }
      100% { opacity: 1; transform: translateY(0); }
    }
    @keyframes guide-slide-right {
      0% { opacity: 0; transform: translateX(-3px); }
      100% { opacity: 1; transform: translateX(0); }
    }
    @keyframes guide-slide-left {
      0% { opacity: 0; transform: translateX(3px); }
      100% { opacity: 1; transform: translateX(0); }
    }
    .theme-icon {
      position: absolute;
      inset: 0;
      margin: auto;
      width: 17px;
      height: 17px;
      overflow: visible;
      opacity: 0;
      pointer-events: none;
      transition: opacity 180ms ease;
    }
    .theme-toggle[data-icon='sun'] .theme-icon-sun,
    .theme-toggle[data-icon='moon'] .theme-icon-moon {
      opacity: 1;
    }
    .theme-sun-core { transform-origin: 12px 12px; }
    .theme-moon-body { transform-origin: 11px 14px; }
    .theme-star-1 { transform-origin: 18.4px 5.4px; }
    .theme-star-2 { transform-origin: 13.2px 2.7px; }
    .theme-toggle[data-anim='sun'] .theme-sun-core {
      animation: theme-sun-pop 340ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .theme-toggle[data-anim='sun'] .theme-ray {
      animation: theme-ray-radiate 380ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .theme-toggle[data-anim='moon'] .theme-moon-body {
      animation: theme-moon-settle 340ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .theme-toggle[data-anim='moon'] .theme-star-1 {
      animation: theme-star-drop 400ms cubic-bezier(0.22, 1, 0.36, 1) 45ms both;
    }
    .theme-toggle[data-anim='moon'] .theme-star-2 {
      animation: theme-star-drop 380ms cubic-bezier(0.22, 1, 0.36, 1) 125ms both;
    }
    @keyframes theme-sun-pop {
      0% { transform: scale(0.7); }
      65% { transform: scale(1.08); }
      100% { transform: scale(1); }
    }
    @keyframes theme-ray-radiate {
      0% { opacity: 0; transform: translate(calc(var(--dx) * -3.5px), calc(var(--dy) * -3.5px)); }
      65% { opacity: 1; transform: translate(calc(var(--dx) * 1.8px), calc(var(--dy) * 1.8px)); }
      100% { opacity: 1; transform: translate(0, 0); }
    }
    @keyframes theme-moon-settle {
      0% { transform: scale(0.84) rotate(-14deg); }
      100% { transform: scale(1) rotate(0deg); }
    }
    @keyframes theme-star-drop {
      0% { opacity: 0; transform: translateY(-7px) scale(0.4); }
      70% { opacity: 1; transform: translateY(1.2px) scale(1.1); }
      100% { opacity: 1; transform: translateY(0) scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .theme-icon { transition: none; }
      .theme-toggle[data-anim] *, .icon-btn[data-anim] * { animation: none !important; }
    }`

/**
 * Build standard color-coded horizontal typographic & pixel-grid guidelines
 * from vertical metric coordinates (`ascender`, `capHeight`, `xHeight`,
 * `baseline`, `descender`, plus optional `extra` lines).
 */
export function buildTypographicGuides(
  metrics: TypographicMetrics,
): PixelGuideLine[] {
  const lines: PixelGuideLine[] = []
  if (metrics.ascender !== undefined) {
    lines.push({
      y: metrics.ascender,
      label: `ascender (y=${metrics.ascender})`,
      color: '#60a5fa',
      opacity: 0.65,
    })
  }
  if (metrics.capHeight !== undefined) {
    lines.push({
      y: metrics.capHeight,
      label: `cap (y=${metrics.capHeight})`,
      color: '#f59e0b',
      opacity: 0.8,
    })
  }
  if (metrics.xHeight !== undefined) {
    lines.push({
      y: metrics.xHeight,
      label: `x-height (y=${metrics.xHeight})`,
      color: '#34d399',
      opacity: 0.65,
    })
  }
  lines.push({
    y: metrics.baseline,
    label: `baseline (y=${metrics.baseline})`,
    color: '#f43f5e',
    opacity: 0.8,
  })
  if (metrics.descender !== undefined) {
    lines.push({
      y: metrics.descender,
      label: `descender (y=${metrics.descender})`,
      color: '#a78bfa',
      opacity: 0.65,
    })
  }
  if (metrics.extra) {
    lines.push(...metrics.extra)
  }
  return lines
}

/**
 * Render an SVG `<g class="guides">` overlay combining horizontal pixel/metric
 * guidelines, vertical alignment/kerning rules, trajectory/construction curves,
 * and ghosted carved-geometry markers. Labels sit in the right-hand guide
 * margin (`labelX`) so they stay unclipped inside the extended `viewBox`.
 */
export function renderPixelGuidesSvg(spec: LogoGuideSpec): string {
  const xStart = spec.xStart ?? 40
  const xEnd = spec.xEnd ?? 892
  const yStart = spec.yStart ?? 40
  const yEnd = spec.yEnd ?? 480
  const labelX = spec.labelX ?? xEnd + 8
  const parts: string[] = []

  if (spec.carvedSvg) {
    parts.push(
      `<g class="carved" fill="#f43f5e" opacity="0.24">${spec.carvedSvg}</g>`,
    )
  }

  for (const line of spec.horizontal ?? []) {
    const op = line.opacity ?? 0.7
    parts.push(
      `<line x1="${xStart}" y1="${line.y}" x2="${xEnd}" y2="${line.y}" stroke="${line.color}" stroke-width="1.5" stroke-dasharray="6 5" opacity="${op}"/>` +
        `<text x="${labelX}" y="${line.y + 4}" fill="${line.color}" font-size="12" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeHtml(line.label)}</text>`,
    )
  }

  for (const line of spec.vertical ?? []) {
    const op = line.opacity ?? 0.55
    parts.push(
      `<line x1="${line.x}" y1="${yStart}" x2="${line.x}" y2="${yEnd}" stroke="${line.color}" stroke-width="1.25" stroke-dasharray="4 4" opacity="${op}"/>` +
        `<text x="${line.x + 4}" y="${yStart + 11}" fill="${line.color}" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeHtml(line.label)}</text>`,
    )
  }

  if (spec.curvePath) {
    const curveColor = spec.curveColor ?? '#38bdf8'
    parts.push(
      `<path d="${spec.curvePath}" stroke="${curveColor}" stroke-width="2.25" stroke-dasharray="8 6" opacity="0.85"/>`,
    )
  }

  return `<g class="guides" fill="none">${parts.join('')}</g>`
}

/**
 * Wrap logo mark layers and pixel guidelines in a responsive SVG canvas. Uses
 * an extended right-hand margin (`viewBox="0 0 1050 524"` by default) so
 * metric labels never clip on the right edge.
 */
export function renderMockupSvg(options: {
  readonly markInnerSvg: string
  readonly guides?: LogoGuideSpec
  readonly viewBox?: string
}): string {
  const viewBox = options.viewBox ?? '0 0 1050 524'
  const guidesSvg = options.guides ? renderPixelGuidesSvg(options.guides) : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" class="logo-svg">${guidesSvg}<g class="mark">${options.markInnerSvg}</g></svg>`
}

function renderVariantCard(variant: LogoMockupVariant): string {
  const badgeHtml = variant.badge
    ? `<span class="badge">${escapeHtml(variant.badge)}</span>`
    : ''
  const metaHtml = variant.meta
    ? `<div class="meta">${escapeHtml(variant.meta)}</div>`
    : ''
  const stageClass = variant.stages.length > 1 ? 'pair' : 'single'
  const stagesHtml = variant.stages
    .map(
      stage =>
        `<div class="stage"><div class="label">${escapeHtml(stage.label)}</div>${stage.svg}</div>`,
    )
    .join('')
  const thumbW = variant.thumbWidthPx ?? 260
  const thumbsHtml = variant.stages
    .map(
      stage =>
        `<div class="thumb" style="width:${thumbW}px">${stage.svg}</div>`,
    )
    .join('')
  const recClass = variant.recommended || variant.badge ? ' rec' : ''
  return `<article class="card${recClass}" data-variant="${escapeHtml(variant.id)}">
  <header>
    <div>
      <h2>${escapeHtml(variant.title)} ${badgeHtml}</h2>
      <p class="sub">${escapeHtml(variant.subtitle)}</p>
    </div>
    ${metaHtml}
  </header>
  <div class="${stageClass}">${stagesHtml}</div>
  <div class="thumb-row">
    <span class="thumb-label">README ${thumbW}px:</span>
    ${thumbsHtml}
  </div>
</article>`
}

/**
 * Render a standalone, zero-CDN HTML workbench page for comparing SVG logo
 * variants with pixel/typographic guidelines, optional layer-mode toggles
 * (including ghost overlay and live morph), README thumbnail strips (guides
 * hidden), and light/dark theme switching.
 */
export function renderLogoMockupHtml(options: LogoMockupPageOptions): string {
  const modes = options.modes ?? []
  const defaultMode = options.defaultMode ?? modes[0]?.id ?? ''
  const guidesDefaultOn = options.guidesDefaultOn ?? true
  const columns = options.columns ?? 1
  const modeButtons = modes
    .map(mode => {
      const active = mode.id === defaultMode ? ' class="active"' : ''
      return `<button data-mode="${escapeHtml(mode.id)}"${active}>${escapeHtml(mode.label)}</button>`
    })
    .join('')
  const bodyClasses = [
    defaultMode ? `mode-${defaultMode}` : '',
    guidesDefaultOn ? '' : 'no-guides',
  ]
    .filter(Boolean)
    .join(' ')
  const cardsHtml = options.variants.map(renderVariantCard).join('\n')
  const gridCols =
    columns === 2 ? 'repeat(auto-fit, minmax(560px, 1fr))' : '1fr'
  const guidesBtnClass = guidesDefaultOn ? 'icon-btn active' : 'icon-btn'
  const guidesLabel = guidesDefaultOn ? 'Hide guides' : 'Show guides'

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(options.title)}</title>
  <style>
    :root {
      --bg: #0c0e12;
      --panel: #141820;
      --border: #252b38;
      --fg: #f3f5f8;
      --muted: #98a2b3;
      --mark: #f5f5f5;
      --ghost: rgba(148, 163, 184, 0.22);
    }
    body.light {
      --bg: #f6f7f9;
      --panel: #ffffff;
      --border: #d8dee9;
      --fg: #111827;
      --muted: #4b5563;
      --mark: #111111;
      --ghost: rgba(15, 23, 42, 0.16);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--fg);
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
    }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 10;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      margin: 0 auto 20px;
      max-width: 1400px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
    }
    .toolbar h1 { margin: 0; font-size: 16px; font-weight: 650; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; }
    button {
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--border);
      padding: 6px 12px;
      border-radius: 8px;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
    }
    button.active {
      background: #2563eb;
      border-color: #3b82f6;
      color: #fff;
    }${THEME_TOGGLE_CSS}
    .grid {
      display: grid;
      grid-template-columns: ${gridCols};
      gap: 20px;
      max-width: 1400px;
      margin: 0 auto;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px;
    }
    .card.rec {
      border-color: #3b82f6;
      box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.35);
    }
    .card header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 12px;
    }
    .card h2 {
      margin: 0;
      font-size: 15px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: #2563eb;
      color: #fff;
      font-weight: 600;
    }
    .sub { margin: 4px 0 0; font-size: 12.5px; color: var(--muted); }
    .meta {
      font-size: 11.5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--muted);
    }
    .pair {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    @media (max-width: 960px) { .pair { grid-template-columns: 1fr; } }
    .stage {
      position: relative;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
    }
    .label {
      position: absolute;
      top: 8px;
      left: 12px;
      font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--muted);
    }
    .logo-svg { width: 100%; height: auto; display: block; }
    .mark { fill: var(--mark); }
    .thumb-row {
      margin-top: 10px;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
    }
    .thumb-label { font-size: 12px; color: var(--muted); }
    .thumb {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px;
    }
    .thumb .guides { display: none; }
    body.no-guides .guides { display: none; }

    body.mode-alt .layer-primary { opacity: 0; }
    body.mode-alt .layer-shared, body.mode-alt .layer-alt { opacity: 1; }
    body.mode-ghost .layer-primary { fill: var(--ghost); opacity: 1; }
    body.mode-ghost .layer-shared, body.mode-ghost .layer-alt { opacity: 1; }
    body.mode-primary .layer-primary, body.mode-primary .layer-shared { opacity: 1; }
    body.mode-primary .layer-alt { opacity: 0; }
    @keyframes morphPrimary {
      0%, 42% { opacity: 1; }
      45%, 50% { opacity: 0.05; }
      52%, 92% { opacity: 0; }
      95%, 100% { opacity: 0.08; }
    }
    @keyframes morphAlt {
      0%, 46% { opacity: 0; }
      50%, 92% { opacity: 1; }
      95%, 100% { opacity: 0; }
    }
    body.mode-morph .layer-primary { animation: morphPrimary 5s steps(1, end) infinite; }
    body.mode-morph .layer-alt { animation: morphAlt 5s steps(1, end) infinite; }
  </style>
</head>
<body class="${bodyClasses}">
  <div class="toolbar">
    <h1>${options.headingHtml}</h1>
    <div class="controls">
      ${modeButtons}
      <button id="toggle-guides" class="${guidesBtnClass}" type="button" aria-pressed="${guidesDefaultOn}" aria-label="${guidesLabel}" title="${guidesLabel}">${GUIDES_ICON_SVG}</button>
      <button id="toggle-swap-theme" class="theme-toggle" type="button" data-icon="sun" aria-label="Light mode" title="Light mode">${THEME_TOGGLE_ICONS_SVG}</button>
    </div>
  </div>
  <main class="grid">
    ${cardsHtml}
  </main>
  <script>
    const modeButtons = document.querySelectorAll('button[data-mode]')
    modeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        for (const b of modeButtons) {
          document.body.classList.remove('mode-' + b.dataset.mode)
          b.classList.toggle('active', b === btn)
        }
        document.body.classList.add('mode-' + btn.dataset.mode)
      })
    })
    const guidesBtn = document.getElementById('toggle-guides')
    guidesBtn.addEventListener('click', () => {
      const hidden = document.body.classList.toggle('no-guides')
      const on = !hidden
      const label = on ? 'Hide guides' : 'Show guides'
      guidesBtn.classList.toggle('active', on)
      guidesBtn.removeAttribute('data-anim')
      if (on) {
        void guidesBtn.offsetWidth
        guidesBtn.dataset.anim = 'on'
      }
      guidesBtn.setAttribute('aria-pressed', String(on))
      guidesBtn.setAttribute('aria-label', label)
      guidesBtn.title = label
    })
    const themeBtn = document.getElementById('toggle-swap-theme')
    themeBtn.addEventListener('click', () => {
      const light = document.body.classList.toggle('light')
      const icon = light ? 'moon' : 'sun'
      const label = light ? 'Dark mode' : 'Light mode'
      themeBtn.removeAttribute('data-anim')
      void themeBtn.offsetWidth
      themeBtn.dataset.icon = icon
      themeBtn.dataset.anim = icon
      themeBtn.setAttribute('aria-label', label)
      themeBtn.title = label
    })
  </script>
</body>
</html>
`
}

function buildPreviewGuidesHtml(options: LogoPreviewOptions) {
  if (!options.guides) {
    return { guidesOverlay: '', guidesBtn: '', guidesOn: false }
  }
  const guidesOn = Boolean(options.guidesDefaultOn)
  const viewBox = options.guidesViewBox ?? '0 0 960 524'
  const label = guidesOn ? 'Hide guides' : 'Show guides'
  const guidesOverlay = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${escapeHtml(viewBox)}" class="hero-guides" aria-hidden="true">${renderPixelGuidesSvg(options.guides)}</svg>`
  const guidesBtn = `<button id="toggle-guides" class="icon-btn${guidesOn ? ' active' : ''}" type="button" aria-pressed="${guidesOn}" aria-label="${label}" title="${label}">${GUIDES_ICON_SVG}</button>`
  return { guidesOverlay, guidesBtn, guidesOn }
}

function buildPreviewParts(options: LogoPreviewOptions) {
  const sizes = options.sizes ?? [64, 36, 20]
  const swapped = Boolean(options.defaultSwapped)
  const stripSrc = swapped ? options.darkSvgSrc : options.lightSvgSrc
  const { guidesOverlay, guidesBtn, guidesOn } = buildPreviewGuidesHtml(options)
  const sizeImgs = sizes
    .map(
      size =>
        `<img class="strip-logo" data-light="${escapeHtml(options.lightSvgSrc)}" data-dark="${escapeHtml(options.darkSvgSrc)}" src="${escapeHtml(stripSrc)}" alt="${escapeHtml(options.alt)} (${size}px)" style="height:${size}px;width:auto"/>`,
    )
    .join('')
  const linksHtml = (options.assetLinks ?? [])
    .map(
      link =>
        `<a class="asset-link" href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`,
    )
    .join('')
  const bodyClasses = [swapped ? 'swapped' : '', guidesOn ? 'guides-on' : '']
    .filter(Boolean)
    .join(' ')
  return {
    heroW: options.heroWidthPx ?? 420,
    heroSrc: swapped ? options.lightSvgSrc : options.darkSvgSrc,
    swapped,
    guidesOverlay,
    sizeImgs,
    linksHtml,
    guidesBtn,
    bodyClasses,
  }
}

/**
 * Render a standalone SVG logo preview page featuring a large hero card and an
 * opposite-theme multi-size strip (so both dark and light themes stay visible
 * simultaneously), with interactive **Light ⇄ Dark** and **Guides** toggles and
 * no unrelated navigation links.
 */
export function renderLogoPreviewHtml(options: LogoPreviewOptions): string {
  const {
    heroW,
    heroSrc,
    swapped,
    guidesOverlay,
    sizeImgs,
    linksHtml,
    guidesBtn,
    bodyClasses,
  } = buildPreviewParts(options)

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(options.title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px;
      background: #0b1220;
      color: #f0f5fa;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .wrap { max-width: 1160px; margin: 0 auto; display: grid; gap: 20px; }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
    }
    .bar h1 { margin: 0; font-size: 16px; font-weight: 650; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; }
    .controls button {
      background: #141c2e;
      color: #e2e8f0;
      border: 1px solid #273752;
      padding: 7px 13px;
      border-radius: 9px;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
    }
    .controls button.active {
      background: #2563eb;
      border-color: #3b82f6;
      color: #ffffff;
    }${THEME_TOGGLE_CSS}
    .hero {
      position: relative;
      background: linear-gradient(135deg, #101d30, #0b1220);
      border: 1px solid #273752;
      border-radius: 18px;
      padding: 48px 24px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .hero-frame {
      position: relative;
      width: ${heroW}px;
      max-width: 100%;
    }
    .hero-logo { width: 100%; height: auto; display: block; }
    .hero-guides {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
      pointer-events: none;
      display: none;
    }
    body.guides-on .hero-guides { display: block; }
    .strip {
      background: #ffffff;
      color: #111111;
      border: 1px solid #cbd5e1;
      border-radius: 18px;
      padding: 32px 28px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 24px;
    }
    .sizes { display: flex; align-items: center; gap: 28px; flex-wrap: wrap; }
    .links {
      display: flex;
      gap: 14px;
      flex-wrap: wrap;
      font: 13px ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .asset-link { color: #0f172a; }
    body.swapped .hero {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    body.swapped .strip {
      background: linear-gradient(135deg, #101d30, #0b1220);
      color: #f0f5fa;
      border-color: #273752;
    }
    body.swapped .asset-link { color: #e2e8f0; }
  </style>
</head>
<body class="${bodyClasses}">
  <div class="wrap">
    ${options.headerHtml ?? ''}
    <div class="bar">
      <h1>${escapeHtml(options.title)}</h1>
      <div class="controls">
        ${guidesBtn}
        <button id="toggle-swap" class="theme-toggle" type="button" data-icon="${swapped ? 'moon' : 'sun'}" aria-pressed="${swapped}" aria-label="${swapped ? 'Dark mode' : 'Light mode'}" title="${swapped ? 'Dark mode' : 'Light mode'}">${THEME_TOGGLE_ICONS_SVG}</button>
      </div>
    </div>
    <section class="hero">
      <div class="hero-frame">
        <img id="hero-logo" class="hero-logo" data-light="${escapeHtml(options.lightSvgSrc)}" data-dark="${escapeHtml(options.darkSvgSrc)}" src="${escapeHtml(heroSrc)}" alt="${escapeHtml(options.alt)}" />
        ${guidesOverlay}
      </div>
    </section>
    <section class="strip">
      <div class="sizes">${sizeImgs}</div>
      ${linksHtml ? `<div class="links">${linksHtml}</div>` : ''}
    </section>
  </div>
  <script>
    const swapBtn = document.getElementById('toggle-swap')
    const heroImg = document.getElementById('hero-logo')
    const stripImgs = document.querySelectorAll('.strip-logo')
    swapBtn.addEventListener('click', () => {
      const isSwapped = document.body.classList.toggle('swapped')
      heroImg.src = isSwapped ? heroImg.dataset.light : heroImg.dataset.dark
      for (const img of stripImgs) {
        img.src = isSwapped ? img.dataset.dark : img.dataset.light
      }
      const icon = isSwapped ? 'moon' : 'sun'
      const label = isSwapped ? 'Dark mode' : 'Light mode'
      swapBtn.removeAttribute('data-anim')
      void swapBtn.offsetWidth
      swapBtn.dataset.icon = icon
      swapBtn.dataset.anim = icon
      swapBtn.setAttribute('aria-pressed', String(isSwapped))
      swapBtn.setAttribute('aria-label', label)
      swapBtn.title = label
    })
    const guidesBtn = document.getElementById('toggle-guides')
    if (guidesBtn) {
      guidesBtn.addEventListener('click', () => {
        const on = document.body.classList.toggle('guides-on')
        const label = on ? 'Hide guides' : 'Show guides'
        guidesBtn.classList.toggle('active', on)
        guidesBtn.removeAttribute('data-anim')
        if (on) {
          void guidesBtn.offsetWidth
          guidesBtn.dataset.anim = 'on'
        }
        guidesBtn.setAttribute('aria-pressed', String(on))
        guidesBtn.setAttribute('aria-label', label)
        guidesBtn.title = label
      })
    }
  </script>
</body>
</html>
`
}

/**
 * Rewrite a `prefers-color-scheme: dark` inline SVG to force either its light
 * or dark appearance (for `?theme=dark` / `?theme=light` asset previews).
 */
export function forceSvgTheme(svg: string, theme: 'light' | 'dark'): string {
  const darkBlock =
    /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([\s\S]*?)\}\s*\}/u
  if (theme === 'dark') {
    return svg.replace(
      /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([^}]*\{[^}]*\})\s*\}/u,
      '$1',
    )
  }
  return svg.replace(darkBlock, '')
}

/**
 * Write a rendered mockup HTML page to disk, creating parent directories when
 * needed, and return the resolved output path.
 */
export function writeLogoMockupHtml(outputPath: string, html: string): string {
  const resolved = path.resolve(outputPath)
  mkdirSync(path.dirname(resolved), { recursive: true })
  writeFileSync(resolved, html, 'utf8')
  return resolved
}
