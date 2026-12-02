import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  GITHUB_MARKDOWN_CSS,
  escapeHtml,
  inlineLocalSvgSrc,
  renderMarkdownToHtml,
  sanitizeReadmeHtml,
  sanitizeUrl,
} from '../../../scripts/reports/readme/preview.mts'

test('escapeHtml escapes HTML special characters', () => {
  assert.equal(
    escapeHtml(`<script>"a" & 'b'</script>`),
    '&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;',
  )
})

test('sanitizeUrl allows safe schemes and blocks javascript/vbscript/non-image data URLs', () => {
  assert.equal(
    sanitizeUrl('https://example.com/docs'),
    'https://example.com/docs',
  )
  assert.equal(sanitizeUrl('http://localhost:1355/'), 'http://localhost:1355/')
  assert.equal(sanitizeUrl('mailto:hi@example.com'), 'mailto:hi@example.com')
  assert.equal(sanitizeUrl('#section'), '#section')
  assert.equal(sanitizeUrl('./guide.md'), './guide.md')
  assert.equal(
    sanitizeUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='),
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  )
  assert.equal(sanitizeUrl('javascript:alert(1)'), '#')
  assert.equal(sanitizeUrl('vbscript:msgbox(1)'), '#')
  assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), '#')
  assert.equal(sanitizeUrl('   '), '#')
})

test('inlineLocalSvgSrc inlines repo-local SVG assets and rejects traversal', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-md-preview-'))
  try {
    mkdirSync(path.join(tmp, 'assets', 'badges'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'assets', 'coverage.svg'),
      '<svg><text>100%</text></svg>',
    )
    const expected = `data:image/svg+xml;base64,${Buffer.from('<svg><text>100%</text></svg>').toString('base64')}`
    assert.equal(
      inlineLocalSvgSrc('assets/coverage.svg', { repoRoot: tmp }),
      expected,
    )
    assert.equal(
      inlineLocalSvgSrc(
        'https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/coverage.svg?v=123',
        { repoRoot: tmp },
      ),
      expected,
    )
    assert.equal(
      inlineLocalSvgSrc('assets/../secret.svg', { repoRoot: tmp }),
      'assets/../secret.svg',
    )
    assert.equal(
      inlineLocalSvgSrc('https://example.com/other.svg', { repoRoot: tmp }),
      'https://example.com/other.svg',
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('sanitizeReadmeHtml strips scripts/handlers while preserving benign README tags', () => {
  const raw =
    '<details><summary onclick="alert(1)">More</summary><script>evil()</script><picture><img src="https://example.com/a.png" alt="a" /></picture></details>'
  const cleaned = sanitizeReadmeHtml(raw)
  assert.match(cleaned, /^<details><summary>More<\/summary>/)
  assert.doesNotMatch(cleaned, /<script|onclick=/)
  assert.match(cleaned, /<picture><img src="https:\/\/example\.com\/a\.png"/)
})

test('renderMarkdownToHtml renders GFM headings, code, lists, tables, links, and badges', () => {
  const md = [
    '# @vowen/example',
    '',
    'Hello **bold**, *em*, ~~old~~, and `inline`.',
    '',
    '```ts',
    'const x = 1',
    '```',
    '',
    '> Quoted note',
    '',
    '1. First',
    '2. Second',
    '',
    '- [x] Done',
    '- [ ] Todo',
    '',
    '| Col | Align |',
    '| :--- | ---: |',
    '| a | 1 |',
    '',
    '[ref][r] and [bad](javascript:alert(1))',
    '',
    '[r]: https://vowen.dev "Vowen"',
  ].join('\n')

  const html = renderMarkdownToHtml(md)
  assert.match(html, /<h1>@vowen\/example<\/h1>/)
  assert.match(html, /<strong>bold<\/strong>/)
  assert.match(html, /<em>em<\/em>/)
  assert.match(html, /<del>old<\/del>/)
  assert.match(html, /<code>inline<\/code>/)
  assert.match(
    html,
    /<pre><code class="language-ts">const x = 1<\/code><\/pre>/,
  )
  assert.match(html, /<blockquote><p>Quoted note<\/p><\/blockquote>/)
  assert.match(
    html,
    /<ol><li><p>First<\/p><\/li><li><p>Second<\/p><\/li><\/ol>/,
  )
  assert.match(html, /<input type="checkbox" disabled checked \/> <p>Done<\/p>/)
  assert.match(html, /<input type="checkbox" disabled \/> <p>Todo<\/p>/)
  assert.match(html, /<th style="text-align:left">Col<\/th>/)
  assert.match(html, /<th style="text-align:right">Align<\/th>/)
  assert.match(
    html,
    /<a href="https:\/\/vowen\.dev" title="Vowen" target="_blank" rel="noopener noreferrer">ref<\/a>/,
  )
  assert.match(html, /<a href="#">bad<\/a>/)
  assert.match(GITHUB_MARKDOWN_CSS, /\.markdown-body/)
})
