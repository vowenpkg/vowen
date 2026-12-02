/**
 * @file Render GitHub-Flavored Markdown (GFM) into GitHub-styled HTML for local
 *   Vowen HTML reports, reusing `parseMarkdown` (`talata` mdast).
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Definition, Nodes, Root } from 'mdast'

import { parseMarkdown } from '../../../.vowen/scripts/lib/markdown-ast.mts'
import { REPO_ROOT } from '../../../.vowen/scripts/paths.mts'

export interface MarkdownPreviewOptions {
  readonly repoRoot?: string | undefined
}

const RAW_ASSET_RE =
  /^https:\/\/raw\.githubusercontent\.com\/vowenpkg\/vowen\/[^/]+\/(assets\/[^?#]+\.svg)(?:[?#].*)?$/u

export const GITHUB_MARKDOWN_CSS = `
.markdown-body {
  --gh-bg: #ffffff;
  --gh-fg: #1f2328;
  --gh-muted: #656d76;
  --gh-border: #d0d7de;
  --gh-subtle: #f6f8fa;
  --gh-code-bg: rgba(175, 184, 193, 0.2);
  --gh-link: #0969da;
  background: var(--gh-bg);
  color: var(--gh-fg);
  font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
  word-wrap: break-word;
  padding: 16px 20px;
  border: 1px solid var(--gh-border);
  border-radius: 8px;
  max-height: 460px;
  overflow: auto;
}
@media (prefers-color-scheme: dark) {
  .markdown-body {
    --gh-bg: #0d1117;
    --gh-fg: #e6edf3;
    --gh-muted: #8d96a0;
    --gh-border: #30363d;
    --gh-subtle: #161b22;
    --gh-code-bg: rgba(110, 118, 129, 0.4);
    --gh-link: #4493f8;
  }
}
.markdown-body > *:first-child { margin-top: 0 !important; }
.markdown-body > *:last-child { margin-bottom: 0 !important; }
.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4, .markdown-body h5, .markdown-body h6 {
  margin: 20px 0 12px;
  font-weight: 600;
  line-height: 1.25;
}
.markdown-body h1 { font-size: 1.6em; padding-bottom: 0.3em; border-bottom: 1px solid var(--gh-border); }
.markdown-body h2 { font-size: 1.25em; padding-bottom: 0.3em; border-bottom: 1px solid var(--gh-border); }
.markdown-body h3 { font-size: 1.08em; }
.markdown-body p, .markdown-body ul, .markdown-body ol, .markdown-body blockquote, .markdown-body table, .markdown-body pre, .markdown-body details {
  margin: 0 0 12px;
}
.markdown-body a { color: var(--gh-link); text-decoration: none; }
.markdown-body a:hover { text-decoration: underline; }
.markdown-body code {
  font-family: ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace;
  font-size: 85%;
  background: var(--gh-code-bg);
  padding: 0.2em 0.4em;
  border-radius: 6px;
}
.markdown-body pre {
  background: var(--gh-subtle);
  border: 1px solid var(--gh-border);
  border-radius: 6px;
  padding: 12px 14px;
  overflow: auto;
  line-height: 1.45;
}
.markdown-body pre code { background: transparent; padding: 0; font-size: 12px; border-radius: 0; }
.markdown-body ul, .markdown-body ol { padding-left: 1.75em; }
.markdown-body li + li { margin-top: 4px; }
.markdown-body blockquote {
  padding: 0 1em;
  color: var(--gh-muted);
  border-left: 0.25em solid var(--gh-border);
}
.markdown-body table { border-spacing: 0; border-collapse: collapse; width: 100%; overflow: auto; display: block; }
.markdown-body th, .markdown-body td { padding: 6px 12px; border: 1px solid var(--gh-border); }
.markdown-body th { font-weight: 600; background: var(--gh-subtle); }
.markdown-body tr:nth-child(2n) td { background: var(--gh-subtle); }
.markdown-body hr { height: 0.2em; padding: 0; margin: 18px 0; background: var(--gh-border); border: 0; }
.markdown-body img { max-width: 100%; height: auto; vertical-align: middle; }
.markdown-body details > summary { cursor: pointer; font-weight: 600; }
`

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function sanitizeUrl(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) {
    return '#'
  }
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return trimmed
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/u.exec(trimmed)
  if (!schemeMatch) {
    return trimmed
  }
  const scheme = schemeMatch[1]!.toLowerCase()
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') {
    return trimmed
  }
  if (
    scheme === 'data' &&
    /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);/iu.test(trimmed)
  ) {
    return trimmed
  }
  return '#'
}

export function inlineLocalSvgSrc(
  src: string,
  options?: MarkdownPreviewOptions,
): string {
  const repoRoot = options?.repoRoot ?? REPO_ROOT
  const clean = src.trim()
  const rawMatch = RAW_ASSET_RE.exec(clean)
  const relAsset = rawMatch
    ? rawMatch[1]!
    : /^assets\/[^?#]+\.svg(?:[?#].*)?$/u.test(clean)
      ? clean.replace(/[?#].*$/u, '')
      : undefined
  if (!relAsset) {
    return src
  }
  const assetsRoot = path.resolve(repoRoot, 'assets')
  const candidate = path.resolve(repoRoot, relAsset)
  if (
    candidate !== assetsRoot &&
    !candidate.startsWith(`${assetsRoot}${path.sep}`)
  ) {
    return src
  }
  if (!existsSync(candidate)) {
    return src
  }
  const svg = readFileSync(candidate)
  return `data:image/svg+xml;base64,${svg.toString('base64')}`
}

export function sanitizeReadmeHtml(
  raw: string,
  options?: MarkdownPreviewOptions,
): string {
  let cleaned = raw
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/giu, '')
    .replaceAll(/<\/?(?:iframe|object|embed)\b[^>]*>/giu, '')
    .replaceAll(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/giu, '')

  cleaned = cleaned.replaceAll(
    /(<img\b[^>]*\bsrc\s*=\s*)(["'])([^"']*)\2/giu,
    (_m, prefix: string, quote: string, srcVal: string) => {
      const safe = sanitizeUrl(srcVal)
      const resolved = inlineLocalSvgSrc(safe, options)
      return `${prefix}${quote}${escapeHtml(resolved)}${quote}`
    },
  )
  return cleaned
}

function collectDefinitions(
  root: Root,
): Map<string, { url: string; title?: string | undefined }> {
  const defs = new Map<string, { url: string; title?: string | undefined }>()
  for (const child of root.children) {
    if (child.type === 'definition') {
      const def = child as Definition
      defs.set(def.identifier.toLowerCase(), {
        url: def.url,
        title: def.title ?? undefined,
      })
    }
  }
  return defs
}

function renderChildren(
  nodes: readonly Nodes[],
  defs: ReadonlyMap<string, { url: string; title?: string | undefined }>,
  options?: MarkdownPreviewOptions,
): string {
  return nodes.map(node => renderNode(node, defs, options)).join('')
}

function renderLink(
  url: string,
  title: string | null | undefined,
  innerHtml: string,
): string {
  const safe = sanitizeUrl(url)
  const external = /^https?:\/\//iu.test(safe)
  const attrs = [
    `href="${escapeHtml(safe)}"`,
    ...(title ? [`title="${escapeHtml(title)}"`] : []),
    ...(external ? ['target="_blank"', 'rel="noopener noreferrer"'] : []),
  ]
  return `<a ${attrs.join(' ')}>${innerHtml}</a>`
}

function renderImage(
  url: string,
  alt: string | null | undefined,
  title: string | null | undefined,
  options?: MarkdownPreviewOptions,
): string {
  const safe = inlineLocalSvgSrc(sanitizeUrl(url), options)
  const attrs = [
    `src="${escapeHtml(safe)}"`,
    `alt="${escapeHtml(alt ?? '')}"`,
    ...(title ? [`title="${escapeHtml(title)}"`] : []),
  ]
  return `<img ${attrs.join(' ')} />`
}

function renderTable(
  node: Extract<Nodes, { type: 'table' }>,
  defs: ReadonlyMap<string, { url: string; title?: string | undefined }>,
  options?: MarkdownPreviewOptions,
): string {
  const [headRow, ...bodyRows] = node.children
  const align = node.align ?? []
  const renderRow = (
    row: Extract<Nodes, { type: 'tableRow' }>,
    cellTag: 'th' | 'td',
  ): string => {
    const cells = row.children
      .map((cell, idx) => {
        const colAlign = align[idx]
        const styleAttr = colAlign ? ` style="text-align:${colAlign}"` : ''
        return `<${cellTag}${styleAttr}>${renderChildren(cell.children, defs, options)}</${cellTag}>`
      })
      .join('')
    return `<tr>${cells}</tr>`
  }
  const thead = headRow ? `<thead>${renderRow(headRow, 'th')}</thead>` : ''
  const tbody =
    bodyRows.length > 0
      ? `<tbody>${bodyRows.map(r => renderRow(r, 'td')).join('')}</tbody>`
      : ''
  return `<table>${thead}${tbody}</table>`
}

type DefMap = ReadonlyMap<string, { url: string; title?: string | undefined }>

type NodeRenderer = (
  node: never,
  defs: DefMap,
  options?: MarkdownPreviewOptions,
) => string

const SIMPLE_WRAPPER_TAGS: Readonly<Record<string, string>> = {
  blockquote: 'blockquote',
  delete: 'del',
  emphasis: 'em',
  paragraph: 'p',
  strong: 'strong',
}

const NODE_RENDERERS: Readonly<Record<string, NodeRenderer>> = {
  break: () => '<br />',
  code: (node: Extract<Nodes, { type: 'code' }>) => {
    const langClass = node.lang
      ? ` class="language-${escapeHtml(node.lang)}"`
      : ''
    return `<pre><code${langClass}>${escapeHtml(node.value)}</code></pre>`
  },
  definition: () => '',
  heading: (
    node: Extract<Nodes, { type: 'heading' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) =>
    `<h${node.depth}>${renderChildren(node.children, defs, options)}</h${node.depth}>`,
  html: (
    node: Extract<Nodes, { type: 'html' }>,
    _defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => sanitizeReadmeHtml(node.value, options),
  image: (
    node: Extract<Nodes, { type: 'image' }>,
    _defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => renderImage(node.url, node.alt, node.title, options),
  imageReference: (
    node: Extract<Nodes, { type: 'imageReference' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => {
    const def = defs.get(node.identifier.toLowerCase())
    return def
      ? renderImage(def.url, node.alt, def.title, options)
      : escapeHtml(node.alt ?? '')
  },
  inlineCode: (node: Extract<Nodes, { type: 'inlineCode' }>) =>
    `<code>${escapeHtml(node.value)}</code>`,
  link: (
    node: Extract<Nodes, { type: 'link' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) =>
    renderLink(
      node.url,
      node.title,
      renderChildren(node.children, defs, options),
    ),
  linkReference: (
    node: Extract<Nodes, { type: 'linkReference' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => {
    const def = defs.get(node.identifier.toLowerCase())
    const inner = renderChildren(node.children, defs, options)
    return def ? renderLink(def.url, def.title, inner) : inner
  },
  list: (
    node: Extract<Nodes, { type: 'list' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => {
    const tag = node.ordered ? 'ol' : 'ul'
    const startAttr =
      node.ordered && typeof node.start === 'number' && node.start !== 1
        ? ` start="${node.start}"`
        : ''
    return `<${tag}${startAttr}>${renderChildren(node.children, defs, options)}</${tag}>`
  },
  listItem: (
    node: Extract<Nodes, { type: 'listItem' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => {
    const checkbox =
      typeof node.checked === 'boolean'
        ? `<input type="checkbox" disabled${node.checked ? ' checked' : ''} /> `
        : ''
    return `<li>${checkbox}${renderChildren(node.children, defs, options)}</li>`
  },
  root: (node: Root, defs: DefMap, options?: MarkdownPreviewOptions) =>
    renderChildren(node.children, defs, options),
  table: (
    node: Extract<Nodes, { type: 'table' }>,
    defs: DefMap,
    options?: MarkdownPreviewOptions,
  ) => renderTable(node, defs, options),
  text: (node: Extract<Nodes, { type: 'text' }>) => escapeHtml(node.value),
  thematicBreak: () => '<hr />',
}

function renderNode(
  node: Nodes,
  defs: DefMap,
  options?: MarkdownPreviewOptions,
): string {
  const wrapperTag = SIMPLE_WRAPPER_TAGS[node.type]
  if (wrapperTag && 'children' in node) {
    return `<${wrapperTag}>${renderChildren(node.children as readonly Nodes[], defs, options)}</${wrapperTag}>`
  }
  const renderer = NODE_RENDERERS[node.type] as
    | ((
        node: Nodes,
        defs: Map<string, Definition>,
        options?: MarkdownPreviewOptions,
      ) => string)
    | undefined
  if (renderer) {
    return renderer(node, defs, options)
  }
  return 'children' in node
    ? renderChildren(node.children as readonly Nodes[], defs, options)
    : ''
}

export function renderMarkdownToHtml(
  markdown: string,
  options?: MarkdownPreviewOptions,
): string {
  const tree = parseMarkdown(markdown)
  const defs = collectDefinitions(tree)
  return renderNode(tree, defs, options)
}
