import { parse } from 'parse5'

import {
  nodeText,
  parseMarkdown,
  walkMarkdown,
} from '../../../lib/markdown-ast.mts'
import { readerError } from '../errors.mts'

import type { DefaultTreeAdapterMap } from 'parse5'

export interface ReaderDocumentLink {
  url: string
  title: string
  optional: boolean
}

export interface ReaderDocument {
  content: string
  title: string
  markdownUrl?: string | undefined
  indexUrl?: string | undefined
  links: readonly ReaderDocumentLink[]
  limitations: string[]
}

type HtmlNode = DefaultTreeAdapterMap['node']
const OMIT_TAGS = new Set([
  'footer',
  'form',
  'header',
  'nav',
  'noscript',
  'script',
  'style',
  'template',
])
const BLOCK_TAGS = new Set([
  'article',
  'aside',
  'blockquote',
  'div',
  'main',
  'ol',
  'p',
  'section',
  'table',
  'ul',
])

function documentUrl(value: string, base: string): string | undefined {
  try {
    const url = new URL(value, base)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    ) {
      return undefined
    }
    url.hash = ''
    return url.href
  } catch {
    return undefined
  }
}

function htmlAttribute(node: HtmlNode, name: string): string {
  return 'attrs' in node
    ? (node.attrs.find(attribute => attribute.name === name)?.value ?? '')
    : ''
}

function* htmlNodes(node: HtmlNode): Generator<HtmlNode> {
  yield node
  if ('childNodes' in node) {
    for (const child of node.childNodes) {
      yield* htmlNodes(child)
    }
  }
}

function htmlText(node: HtmlNode): string {
  if ('value' in node) {
    return node.value
  }
  return 'childNodes' in node ? node.childNodes.map(htmlText).join('') : ''
}

function htmlReadable(node: HtmlNode, base: string): string {
  if ('value' in node) {
    return node.value.replace(/\s+/g, ' ')
  }
  if (!('childNodes' in node)) {
    return ''
  }
  const tag = 'tagName' in node ? node.tagName : ''
  if (
    OMIT_TAGS.has(tag) ||
    htmlAttribute(node, 'aria-hidden') === 'true' ||
    ('attrs' in node &&
      node.attrs.some(attribute => attribute.name === 'hidden'))
  ) {
    return ''
  }
  if (tag === 'pre') {
    const text = htmlText(node)
    const longest = Math.max(
      2,
      ...Array.from(text.matchAll(/`+/g), match => match[0].length),
    )
    const fence = '`'.repeat(longest + 1)
    return `\n\n${fence}\n${text}\n${fence}\n\n`
  }
  const content = node.childNodes
    .map(child => htmlReadable(child, base))
    .join('')
  return htmlReadableTag(node, tag, content, base)
}

function htmlReadableTag(
  node: HtmlNode,
  tag: string,
  content: string,
  base: string,
): string {
  if (/^h[1-6]$/.test(tag)) {
    return `\n\n${'#'.repeat(Number(tag[1]))} ${content.trim()}\n\n`
  }
  if (tag === 'a') {
    const url = documentUrl(htmlAttribute(node, 'href'), base)
    return url ? `[${content.trim() || url}](<${url}>)` : content
  }
  if (tag === 'img') {
    return htmlAttribute(node, 'alt')
  }
  if (tag === 'code') {
    const fence = '`'.repeat(
      Math.max(
        0,
        ...Array.from(content.matchAll(/`+/g), match => match[0].length),
      ) + 1,
    )
    return `${fence} ${content} ${fence}`
  }
  if (tag === 'br') {
    return '\n'
  }
  if (tag === 'li') {
    return `\n- ${content.trim()}\n`
  }
  if (tag === 'tr') {
    return htmlTableRow(node, content)
  }
  if (tag === 'td' || tag === 'th') {
    return ` ${content.trim().replaceAll('|', '\\|')} |`
  }
  return BLOCK_TAGS.has(tag) ? `\n\n${content.trim()}\n\n` : content
}

function htmlTableRow(node: HtmlNode, content: string): string {
  const cells =
    'childNodes' in node
      ? node.childNodes.filter(
          child =>
            'tagName' in child &&
            (child.tagName === 'td' || child.tagName === 'th'),
        )
      : []
  const header = cells.some(cell => 'tagName' in cell && cell.tagName === 'th')
  const separator = header ? `|${cells.map(() => ' --- |').join('')}\n` : ''
  return `|${content}\n${separator}`
}

function splitLinkHeader(value: string): string[] {
  const parts: string[] = []
  let start = 0
  let quoted = false
  let angle = false
  let escaped = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (quoted && char === '\\') {
      escaped = true
      continue
    }
    if (char === '"') {
      quoted = !quoted
    }
    if (!quoted && char === '<') {
      angle = true
    }
    if (!quoted && char === '>') {
      angle = false
    }
    if (!quoted && !angle && char === ',') {
      parts.push(value.slice(start, index))
      start = index + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

function documentAdvertisements(
  header: string,
  nodes: readonly HtmlNode[],
): Array<{ url: string; rel: string; type: string }> {
  const links: Array<{ url: string; rel: string; type: string }> = []
  for (const part of splitLinkHeader(header)) {
    // Match the angle-bracket target followed by link parameters.
    const match = /^\s*<([^>]*)>(.*)$/.exec(part)
    if (!match) {
      continue
    }
    const attributes = new Map<string, string>()
    // Parameters accept quoted escaped values or unquoted tokens.
    for (const attribute of match[2]!.matchAll(
      /;\s*([\w-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;\s]+))/g,
    )) {
      const name = attribute[1]!.toLowerCase()
      if (!attributes.has(name)) {
        attributes.set(
          name,
          (attribute[2] ?? attribute[3] ?? '').replace(/\\(.)/g, '$1'),
        )
      }
    }
    if (attributes.has('anchor')) {
      continue
    }
    links.push({
      url: match[1]!,
      rel: attributes.get('rel') ?? '',
      type: attributes.get('type') ?? '',
    })
  }
  for (const node of nodes) {
    if ('tagName' in node && node.tagName === 'link') {
      links.push({
        url: htmlAttribute(node, 'href'),
        rel: htmlAttribute(node, 'rel'),
        type: htmlAttribute(node, 'type'),
      })
    }
  }
  return links
}

function advertisedLinks(
  url: string,
  header: string,
  nodes: readonly HtmlNode[],
): { markdownUrl?: string | undefined; indexUrl?: string | undefined } {
  const links = documentAdvertisements(header, nodes)
  let markdownUrl: string | undefined
  let indexUrl: string | undefined
  const current = new URL(url)
  for (let index = 0, count = links.length; index < count; index += 1) {
    const link = links[index]!
    const resolved = documentUrl(link.url, url)
    if (!resolved) {
      continue
    }
    const target = new URL(resolved)
    if (target.origin !== current.origin) {
      continue
    }
    const rel = link.rel.toLowerCase().split(/\s+/)
    if (
      !markdownUrl &&
      rel.includes('alternate') &&
      link.type.toLowerCase().split(';')[0] === 'text/markdown'
    ) {
      markdownUrl = resolved
    }
    if (rel.includes('describedby') && target.pathname.endsWith('/llms.txt')) {
      const scope = target.pathname.slice(0, -'llms.txt'.length)
      if (
        current.pathname.startsWith(scope) &&
        (!indexUrl ||
          scope.length > new URL(indexUrl).pathname.length - 'llms.txt'.length)
      ) {
        indexUrl = resolved
      }
    }
  }
  return { __proto__: null, markdownUrl, indexUrl } as {
    markdownUrl?: string | undefined
    indexUrl?: string | undefined
  }
}

function markdownLinks(
  content: string,
  url: string,
): { title: string; links: ReaderDocumentLink[] } {
  const tree = parseMarkdown(content)
  const links: ReaderDocumentLink[] = []
  const definitions = new Map(
    Array.from(walkMarkdown(tree))
      .filter(node => node.type === 'definition')
      .map(node => [node.identifier, node.url]),
  )
  let title = ''
  let optional = false
  for (const section of tree.children) {
    if (section.type === 'heading') {
      if (!title) {
        title = nodeText(section)
      }
      if (section.depth <= 2) {
        optional =
          section.depth === 2 &&
          nodeText(section).trim().toLowerCase() === 'optional'
      }
    }
    for (const node of walkMarkdown(section)) {
      const href =
        node.type === 'link'
          ? node.url
          : node.type === 'linkReference'
            ? definitions.get(node.identifier)
            : undefined
      const resolved = href ? documentUrl(href, url) : undefined
      if (resolved) {
        links.push({ url: resolved, title: nodeText(node), optional })
      }
    }
  }
  return { __proto__: null, title, links } as {
    title: string
    links: ReaderDocumentLink[]
  }
}

function readableDocumentRoot(
  nodes: readonly HtmlNode[],
): HtmlNode | undefined {
  const articles = nodes.filter(
    node => 'tagName' in node && node.tagName === 'article',
  )
  const tags =
    articles.length > 1 ? ['main', 'body'] : ['main', 'article', 'body']
  return tags
    .map(tag => nodes.find(node => 'tagName' in node && node.tagName === tag))
    .find(Boolean)
}

export function inspectReaderDocument(input: {
  url: string
  body: string
  contentType: string
  linkHeader?: string | undefined
}): ReaderDocument {
  const mime = input.contentType.split(';')[0]!.trim().toLowerCase()
  if (
    ![
      'text/html',
      'application/xhtml+xml',
      'text/markdown',
      'text/plain',
    ].includes(mime)
  ) {
    throw readerError('READER_WEB_MIME', 'unsupported webpage content type')
  }
  let content = input.body
  let title = ''
  let nodes: HtmlNode[] = []
  if (mime === 'application/xhtml+xml' || mime === 'text/html') {
    nodes = Array.from(htmlNodes(parse(input.body)))
    const titleNode = nodes.find(
      node => 'tagName' in node && node.tagName === 'title',
    )
    title = titleNode ? htmlText(titleNode).trim() : ''
    const root = readableDocumentRoot(nodes)
    content = root ? htmlReadable(root, input.url).trim() : ''
  }
  if (!content.trim()) {
    throw readerError('READER_WEB_EMPTY', 'webpage has no readable content')
  }
  const markdown = markdownLinks(content, input.url)
  return {
    __proto__: null,
    content,
    title: title || markdown.title || new URL(input.url).pathname,
    ...advertisedLinks(input.url, input.linkHeader ?? '', nodes),
    links: markdown.links,
    limitations: [],
  } as ReaderDocument
}

export function readerIndexCandidates(url: string): string[] {
  const current = new URL(url)
  const directory = current.pathname.endsWith('/')
    ? current.pathname
    : current.pathname.slice(0, current.pathname.lastIndexOf('/') + 1)
  const scoped = new URL(`${directory}llms.txt`, current.origin).href
  const root = new URL('/llms.txt', current.origin).href
  return scoped === root ? [root] : [scoped, root]
}

export function rankReaderLinks(
  links: readonly ReaderDocumentLink[],
  question: string,
  options?: { limit?: number | undefined } | undefined,
): ReaderDocumentLink[] {
  const opts = { __proto__: null, ...options } as typeof options
  const limit = opts?.limit ?? 3
  const terms = question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []
  const unique = new Map<string, ReaderDocumentLink>()
  for (let index = 0, count = links.length; index < count; index += 1) {
    const link = links[index]!
    if (new URL(link.url).pathname.endsWith('/llms-full.txt')) {
      continue
    }
    if (!unique.has(link.url)) {
      unique.set(link.url, link)
    }
  }
  return Array.from(unique.values())
    .map(link => ({
      __proto__: null,
      link,
      score: terms.reduce(
        (score, term) =>
          score +
          (`${link.title} ${link.url}`.toLowerCase().includes(term) ? 1 : 0),
        0,
      ),
    }))
    .filter(item => item.score > 0)
    .toSorted(
      (left, right) =>
        Number(left.link.optional) - Number(right.link.optional) ||
        right.score - left.score,
    )
    .slice(0, Math.max(0, Math.min(3, Math.floor(limit))))
    .map(item => item.link)
}
