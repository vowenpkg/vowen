import assert from 'node:assert/strict'
import test from 'node:test'

import type { Image, Link } from 'mdast'

import {
  documentHeadings,
  documentListItems,
  hasListItem,
  headingLines,
  htmlAttributeValues,
  listItemsByHeading,
  nodeText,
  parseMarkdown,
  replaceRanges,
  urlOffset,
  walkMarkdown,
} from '../../../../.vowen/scripts/lib/markdown-ast.mts'

test('parseMarkdown parses GFM constructs with source positions', () => {
  const md = [
    '| A | B |',
    '| - | - |',
    '| ~~old~~ | [x](https://example.com) |',
    '',
    '- [x] done',
  ].join('\n')
  const tree = parseMarkdown(md)
  assert.equal(tree.type, 'root')
  assert.equal(tree.children[0]?.type, 'table')
  assert.equal(tree.children[1]?.type, 'list')
  assert.ok(tree.position)
})

test('nodeText flattens text and inlineCode while ignoring html and images', () => {
  const tree = parseMarkdown(
    '## `code` **bold** [label](https://example.com) ![alt](img.png) <!-- raw --> <br/>',
  )
  const heading = tree.children[0]
  assert.ok(heading)
  assert.equal(nodeText(heading), 'code bold label   ')
  assert.equal(nodeText({ alt: 'x', type: 'image', url: 'x.png' }), '')
})

test('documentHeadings and headingLines return only top-level headings in source order', () => {
  const md = [
    '# Title',
    '',
    '```md',
    '## Fenced heading',
    '```',
    '',
    '> ## Quoted heading',
    '',
    '- ## Listed heading',
    '',
    '## [1.2.3](https://example.com) - 2026-01-01',
    '',
    'Setext Section',
    '--------------',
  ].join('\n')

  assert.deepEqual(documentHeadings(md), [
    { depth: 1, line: 0, text: 'Title' },
    { depth: 2, line: 10, text: '1.2.3 - 2026-01-01' },
    { depth: 2, line: 12, text: 'Setext Section' },
  ])
  assert.deepEqual(headingLines(md, 2), [10, 12])
  assert.deepEqual(headingLines(md, 3), [])
})

test('hasListItem distinguishes real lists from fenced code and bare blocks', () => {
  assert.equal(hasListItem('# Heading\n\n---\n\nParagraph text\n'), false)
  assert.equal(hasListItem('```md\n- not a real item\n```\n'), false)
  assert.equal(hasListItem('- real item\n'), true)
  assert.equal(hasListItem('> - nested item\n'), true)
})

test('documentListItems returns verbatim top-level items with nested children intact', () => {
  const md = [
    '# Header',
    '',
    'Intro paragraph.',
    '',
    '- first item',
    '  - nested child',
    '- second item',
    '  wrapped line',
    '',
    '* third item',
  ].join('\n')

  assert.deepEqual(documentListItems(md), [
    '- first item\n  - nested child',
    '- second item\n  wrapped line',
    '* third item',
  ])
})

test('listItemsByHeading groups items by depth, preserves empty headings, and merges duplicate headings', () => {
  const md = [
    '- orphan before first section',
    '',
    '## Unreleased',
    '',
    '## 1.0.0',
    '',
    '### Added',
    '- wrapped bullet',
    '  continued on next line',
    '',
    '### Fixed',
    '- bug fix',
    '',
    '## 1.0.0',
    '- extra entry under repeated heading',
  ].join('\n')

  const grouped = listItemsByHeading(md, 2)
  assert.deepEqual(
    [...grouped.entries()],
    [
      ['Unreleased', []],
      [
        '1.0.0',
        [
          '- wrapped bullet\n  continued on next line',
          '- bug fix',
          '- extra entry under repeated heading',
        ],
      ],
    ],
  )
})

test('walkMarkdown visits root and deeply nested nodes', () => {
  const md = [
    '> [in-quote](a.png)',
    '',
    '| col |',
    '| --- |',
    '| ![in-table](b.png) |',
    '',
    '[ref]: c.png',
  ].join('\n')
  const tree = parseMarkdown(md)
  const visited = [...walkMarkdown(tree)]
  assert.equal(visited[0], tree)
  const urls = visited
    .filter(
      (n): n is Extract<typeof n, { url: string }> =>
        n.type === 'link' || n.type === 'image' || n.type === 'definition',
    )
    .map(n => n.url)
  assert.deepEqual(urls, ['a.png', 'b.png', 'c.png'])
})

test('urlOffset locates destination even when label matches url and handles missing positions or absent urls', () => {
  const md = [
    '[assets/x.png](assets/x.png)',
    '',
    'Second [same](assets/x.png)',
  ].join('\n')
  const tree = parseMarkdown(md)
  const links: Link[] = []
  for (const node of walkMarkdown(tree)) {
    if (node.type === 'link') {
      links.push(node)
    }
  }
  assert.equal(links.length, 2)
  const firstOffset = urlOffset(md, links[0]!)
  const secondOffset = urlOffset(md, links[1]!)
  assert.equal(firstOffset, '[assets/x.png]('.length)
  assert.equal(
    md.slice(firstOffset, firstOffset! + 'assets/x.png'.length),
    'assets/x.png',
  )
  assert.equal(secondOffset, md.lastIndexOf('assets/x.png'))

  const noPosNode: Image = { alt: 'a', type: 'image', url: 'a.png' }
  assert.equal(urlOffset(md, noPosNode), undefined)

  const missingUrlNode: Link = {
    children: [],
    position: {
      end: { column: 5, line: 1, offset: 4 },
      start: { column: 1, line: 1, offset: 0 },
    },
    type: 'link',
    url: 'nonexistent.png',
  }
  assert.equal(urlOffset(md, missingUrlNode), undefined)
})

test('htmlAttributeValues extracts matching attribute offsets including templates and prefix values', () => {
  const html = [
    '<!-- <img src="comment.png"> -->',
    '<p title=\'src="in-title.png"\'>src="in-text.png"</p>',
    '<img alt="ignored" src="src/logo.png">',
    '<template><video poster="assets/poster.png"></video></template>',
    '<a href="a&amp;b">entity</a>',
    '<input disabled>',
  ].join('\n')

  const hits = htmlAttributeValues(
    html,
    (name, value) =>
      (name === 'src' || name === 'poster' || name === 'href') &&
      value.length > 0,
  )

  assert.deepEqual(hits, [
    {
      offset: html.indexOf('src/logo.png'),
      value: 'src/logo.png',
    },
    {
      offset: html.indexOf('assets/poster.png'),
      value: 'assets/poster.png',
    },
  ])
  for (const hit of hits) {
    assert.equal(
      html.slice(hit.offset, hit.offset + hit.value.length),
      hit.value,
    )
  }
})

test('replaceRanges applies edits back-to-front, supports insertions, and deduplicates by start', () => {
  const source = 'alpha beta gamma'
  const out = replaceRanges(source, [
    { end: 5, start: 0, text: 'ALPHA' },
    { end: 5, start: 0, text: 'IGNORED_DUPLICATE' },
    { end: 6, start: 6, text: 'inserted ' },
    { end: 16, start: 11, text: 'GAMMA' },
  ])
  assert.equal(out, 'ALPHA inserted beta GAMMA')
  assert.equal(replaceRanges(source, []), source)
})
