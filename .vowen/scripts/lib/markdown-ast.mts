/*
 * @file Position-tracked Markdown parsing for the vowen's CHANGELOG and README
 *   tooling.
 *
 *   Structure questions — where a `## ` section starts, whether a block carries
 *   bullets, which `### ` subsection a bullet belongs to, which `assets/` refs
 *   are real refs — are answered from a GFM mdast tree, never by scanning raw
 *   lines. A line scanner cannot tell a heading from a `## ` INSIDE a fenced
 *   code block, so a changelog that documents its own markup (a ```md sample, a
 *   shell transcript) used to split into phantom sections and lose entries.
 *
 *   Every helper reports 0-based LINE INDEXES or UTF-16 OFFSETS and VERBATIM
 *   source slices, so callers edit the original text at those positions.
 *   Nothing round-trips through a serializer: untouched bytes stay
 *   byte-identical, which is the whole point — a reformatting changelog writer
 *   would churn every release, and a reformatting README writer would churn
 *   every published tarball.
 *
 *   mdast hands raw HTML back as an opaque `html` node, so attribute-level
 *   questions go one level deeper through parse5, which reports a source
 *   location per attribute. That is the only way to land an edit on a real
 *   attribute VALUE rather than on a string that merely looks like one.
 */

import { parseFragment } from 'parse5'
import { fromMarkdown } from 'talata'

import type { Definition, Image, Link, Nodes, Root } from 'mdast'

export interface MarkdownHeading {
  /**
   * ATX (`## x`) or setext (`x\n--`) level, 1 through 6.
   */
  depth: number
  /**
   * 0-based index of the line the heading starts on.
   */
  line: number
  /**
   * Flattened text content — no `#` markers, and a link contributes its label,
   * so `## [1.2.3](url) - 2026-01-01` reads as `1.2.3 - 2026-01-01`.
   */
  text: string
}

/**
 * Parse Markdown the way GitHub renders it (GFM: tables, strikethrough,
 * autolinks, task lists) into a position-tracked mdast tree.
 */
export function parseMarkdown(source: string): Root {
  return fromMarkdown(source, { gfm: true })
}

/**
 * A node's flattened text content. Code spans keep their literal value; raw
 * HTML and images contribute nothing, so a heading's text is what a reader
 * sees rather than what the source spells.
 */
export function nodeText(node: Nodes): string {
  switch (node.type) {
    case 'inlineCode':
    case 'text':
      return node.value
    default:
      return 'children' in node ? node.children.map(nodeText).join('') : ''
  }
}

/**
 * Every TOP-LEVEL heading, in source order. Top-level is deliberate: a heading
 * nested in a blockquote or a list item is quoted content, not a section of
 * this document, and treating it as one splits a section in half.
 */
export function documentHeadings(source: string): MarkdownHeading[] {
  const out: MarkdownHeading[] = []
  for (const node of parseMarkdown(source).children) {
    if (node.type === 'heading' && node.position) {
      out.push({
        depth: node.depth,
        line: node.position.start.line - 1,
        text: nodeText(node).trim(),
      })
    }
  }
  return out
}

/**
 * 0-based line indexes of the document's level-`depth` headings — the section
 * boundaries a changelog edit slices on.
 */
export function headingLines(source: string, depth: number): number[] {
  const out: number[] = []
  for (const heading of documentHeadings(source)) {
    if (heading.depth === depth) {
      out.push(heading.line)
    }
  }
  return out
}

function nodeHasListItem(node: Nodes): boolean {
  if (node.type === 'listItem') {
    return true
  }
  return 'children' in node ? node.children.some(nodeHasListItem) : false
}

/**
 * True when the Markdown carries at least one real list item, as opposed to a
 * bare heading with nothing under it. Parsed, not pattern matched: a `- ` line
 * inside a fenced code block is a code sample, not an entry.
 */
export function hasListItem(source: string): boolean {
  return parseMarkdown(source).children.some(nodeHasListItem)
}

/**
 * Every top-level list item in the document, in source order, each as its
 * VERBATIM source slice — ungrouped, for callers that compare a document's
 * entries without regard for which subsection they sit under. An item nested
 * inside another item rides along inside its parent's slice rather than
 * appearing separately.
 */
export function documentListItems(source: string): string[] {
  const out: string[] = []
  for (const node of parseMarkdown(source).children) {
    if (node.type !== 'list') {
      continue
    }
    for (const item of node.children) {
      const start = item.position?.start.offset
      const end = item.position?.end.offset
      if (start !== undefined && end !== undefined) {
        out.push(source.slice(start, end).trimEnd())
      }
    }
  }
  return out
}

/**
 * Top-level list items grouped under the level-`depth` heading they follow,
 * keyed by that heading's text, each item kept as its VERBATIM source slice so
 * a bullet's own markup survives the round trip untouched.
 *
 * A matching heading with no items still gets an (empty) entry, and items
 * before the first matching heading are dropped — they belong to no section.
 * Headings at other depths are passed over without closing the current
 * section, matching how a version section's `### Added` block keeps collecting
 * across nested structure.
 *
 * A WRAPPED bullet (continuation lines indented under the `- `) comes back
 * whole. The line scanner this replaces kept only the line that started with
 * `- ` and silently dropped the rest of the sentence.
 */
export function listItemsByHeading(
  source: string,
  depth: number,
): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let current: string | undefined
  for (const node of parseMarkdown(source).children) {
    if (node.type === 'heading') {
      if (node.depth === depth) {
        current = nodeText(node).trim()
        if (!out.has(current)) {
          out.set(current, [])
        }
      }
      continue
    }
    if (node.type !== 'list' || current === undefined) {
      continue
    }
    const bullets = out.get(current)!
    for (const item of node.children) {
      const start = item.position?.start.offset
      const end = item.position?.end.offset
      if (start !== undefined && end !== undefined) {
        bullets.push(source.slice(start, end).trimEnd())
      }
    }
  }
  return out
}

/**
 * Every node in the tree, depth-first, `root` included. Callers that need to
 * reach refs wherever they occur — inside a table cell, a footnote definition,
 * a blockquote, a list item — walk this instead of the top-level children.
 */
export function* walkMarkdown(root: Nodes): Generator<Nodes> {
  yield root
  if ('children' in root) {
    for (const child of root.children) {
      yield* walkMarkdown(child)
    }
  }
}

/**
 * Byte offset in `source` where a link/image/definition's DESTINATION begins,
 * or undefined when the node carries no position.
 *
 * The destination is the LAST occurrence of the url inside the node's own
 * span: a node's label text comes first and can repeat the url verbatim
 * (`[assets/x.png](assets/x.png)`), so searching forward would land on the
 * label. Derived from the node's span rather than a document-wide scan, so two
 * refs with the same url never collide.
 */
export function urlOffset(
  source: string,
  node: Definition | Image | Link,
): number | undefined {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start === undefined || end === undefined) {
    return undefined
  }
  const urlAt = source.slice(start, end).lastIndexOf(node.url)
  return urlAt === -1 ? undefined : start + urlAt
}

interface Parse5Element {
  attrs?: Array<{ name: string; value: string }> | undefined
  childNodes?: Parse5Element[] | undefined
  content?: Parse5Element | undefined
  sourceCodeLocation?:
    | {
        attrs?:
          | Record<string, { endOffset: number; startOffset: number }>
          | undefined
      }
    | null
    | undefined
}

function walkParse5(
  node: Parse5Element,
  visit: (element: Parse5Element) => void,
): void {
  if (node.attrs) {
    visit(node)
  }
  // A <template>'s children hang off `content`, not `childNodes`.
  if (node.content) {
    walkParse5(node.content, visit)
  }
  if (node.childNodes) {
    for (const child of node.childNodes) {
      walkParse5(child, visit)
    }
  }
}

/**
 * One attribute value found in a raw-HTML slice, with where it starts.
 */
export interface HtmlAttributeValue {
  // Byte offset, RELATIVE to the scanned html, where the value begins.
  offset: number
  // The attribute's value as parse5 decoded it.
  value: string
}

/**
 * Every attribute accepted by `wanted`, as its VALUE plus the byte offset,
 * RELATIVE to `html`, where that value begins. Backed by parse5's
 * per-attribute source locations, so an attribute name appearing in text, in
 * another attribute's value, or in a comment is never mistaken for a real
 * attribute. Returning the value alongside the offset lets one pass serve
 * callers that must branch on what the value is.
 */
export function htmlAttributeValues(
  html: string,
  wanted: (name: string, value: string) => boolean,
): HtmlAttributeValue[] {
  const found: HtmlAttributeValue[] = []
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true })
  walkParse5(fragment as Parse5Element, element => {
    const locations = element.sourceCodeLocation?.attrs
    if (!locations || !element.attrs) {
      return
    }
    for (const attr of element.attrs) {
      const location = locations[attr.name]
      if (!location || !wanted(attr.name, attr.value)) {
        continue
      }
      // Search past the name so an attribute whose NAME is a prefix of its own
      // value (`src="src/x"`) still measures from the value.
      const attrText = html.slice(location.startOffset, location.endOffset)
      const valueAt = attrText.indexOf(attr.value, attr.name.length)
      if (valueAt !== -1) {
        found.push({
          offset: location.startOffset + valueAt,
          value: attr.value,
        })
      }
    }
  })
  return found
}

/**
 * A byte range of the source document and the text that replaces it. An
 * `end` equal to `start` is a pure insertion at that offset.
 */
export interface SourceEdit {
  // Exclusive end offset; equal to `start` for an insertion.
  end: number
  // Inclusive start offset.
  start: number
  // Replacement text.
  text: string
}

/**
 * `source` with each edit's `[start, end)` range replaced by its text. Applied
 * back-to-front and de-duplicated, so every offset still refers to the
 * position it was measured at — the invariant that lets callers collect edits
 * from a parse of the ORIGINAL document and rewrite it without reparsing.
 *
 * Two edits at the same start are the same edit, so a ref reachable by more
 * than one walk path rewrites once.
 */
export function replaceRanges(
  source: string,
  edits: readonly SourceEdit[],
): string {
  const byStart = new Map<number, SourceEdit>()
  for (const edit of edits) {
    if (!byStart.has(edit.start)) {
      byStart.set(edit.start, edit)
    }
  }
  const descending = [...byStart.values()].toSorted((a, b) => b.start - a.start)
  let out = source
  for (let i = 0, { length } = descending; i < length; i += 1) {
    const edit = descending[i]!
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  }
  return out
}
