import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  inspectReaderDocument,
  rankReaderLinks,
  readerIndexCandidates,
} from '../../../../../../.vowen/scripts/ai/bounded-reader/web/discovery.mts'

describe('bounded-reader/web/discovery', () => {
  it('rejects unsupported content types and empty readable documents', () => {
    assert.throws(
      () =>
        inspectReaderDocument({
          url: 'https://example.com/data',
          body: '{"ok":true}',
          contentType: 'application/json; charset=utf-8',
        }),
      error =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === 'READER_WEB_MIME',
    )

    assert.throws(
      () =>
        inspectReaderDocument({
          url: 'https://example.com/empty',
          body: '   \n\t  ',
          contentType: 'text/plain',
        }),
      error =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === 'READER_WEB_EMPTY',
    )

    assert.throws(
      () =>
        inspectReaderDocument({
          url: 'https://example.com/omitted',
          body: '<html><body><nav>Menu</nav><script>1</script><div hidden>secret</div><span aria-hidden="true">hidden</span></body></html>',
          contentType: 'text/html',
        }),
      error =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === 'READER_WEB_EMPTY',
    )
  })

  it('converts HTML and XHTML to markdown while preserving structure and filtering unsafe elements', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>  Docs Title  </title>
          <link rel="alternate" type="text/markdown; charset=utf-8" href="/docs/page.md" />
          <link rel="describedby" href="/docs/llms.txt" />
        </head>
        <body>
          <header>Site Header</header>
          <main>
            <h1>Heading 1</h1>
            <h2>Heading 2</h2>
            <p>
              Hello <strong>world</strong><br />
              <!-- comment ignored -->
              <img src="/a.png" alt="Diagram" />
              <a href="/guide#section">Guide Link</a>
              <a href="/bare"></a>
              <a href="javascript:alert(1)">Unsafe</a>
              <a href="https://user:pass@example.com/secret">Creds</a>
              <a href="http://[invalid">Bad URL</a>
              <code>use \`tick\` here</code>
            </p>
            <pre><!-- c --><span>const x = "\`\`\`";</span></pre>
            <ul><li>First item</li><li>Second item</li></ul>
            <table>
              <tr><th>Col | A</th><th>Col B</th></tr>
              <tr><td>Val 1</td><td>Val 2</td></tr>
            </table>
            <footer>Site Footer</footer>
          </main>
        </body>
      </html>
    `

    const doc = inspectReaderDocument({
      url: 'https://example.com/docs/page',
      body: html,
      contentType: 'text/html; charset=utf-8',
    })

    assert.equal(doc.title, 'Docs Title')
    assert.equal(doc.markdownUrl, 'https://example.com/docs/page.md')
    assert.equal(doc.indexUrl, 'https://example.com/docs/llms.txt')
    assert.deepEqual(doc.limitations, [])
    assert.ok(doc.content.includes('# Heading 1'))
    assert.ok(doc.content.includes('## Heading 2'))
    assert.ok(doc.content.includes('Diagram'))
    assert.ok(doc.content.includes('[Guide Link](<https://example.com/guide>)'))
    assert.ok(
      doc.content.includes(
        '[https://example.com/bare](<https://example.com/bare>)',
      ),
    )
    assert.ok(doc.content.includes('Unsafe'))
    assert.ok(!doc.content.includes('javascript:'))
    assert.ok(!doc.content.includes('user:pass'))
    assert.ok(doc.content.includes('`` use `tick` here ``'))
    assert.ok(doc.content.includes('````\nconst x = "```";\n````'))
    assert.ok(doc.content.includes('- First item'))
    assert.ok(doc.content.includes('| Col \\| A | Col B |'))
    assert.ok(doc.content.includes('| --- | --- |'))
    assert.ok(doc.content.includes('| Val 1 | Val 2 |'))
    assert.ok(!doc.content.includes('Site Header'))
    assert.ok(!doc.content.includes('Site Footer'))
    assert.deepEqual(doc.links, [
      {
        url: 'https://example.com/guide',
        title: 'Guide Link',
        optional: false,
      },
      {
        url: 'https://example.com/bare',
        title: 'https://example.com/bare',
        optional: false,
      },
    ])

    const xhtmlDoc = inspectReaderDocument({
      url: 'https://example.com/docs/xhtml',
      body: '<html><body><article><p>Single article body</p></article></body></html>',
      contentType: 'application/xhtml+xml',
    })
    assert.equal(xhtmlDoc.title, '/docs/xhtml')
    assert.equal(xhtmlDoc.content, 'Single article body')

    const multiArticleDoc = inspectReaderDocument({
      url: 'https://example.com/docs/multi',
      body: '<html><body><article>A1</article><article>A2</article><div>Body fallback</div></body></html>',
      contentType: 'text/html',
    })
    assert.ok(multiArticleDoc.content.includes('A1'))
    assert.ok(multiArticleDoc.content.includes('Body fallback'))
  })

  it('parses Link headers, advertised links, and markdown links with Optional sections', () => {
    const linkHeader = [
      'invalid-part',
      '<https://other.example.com/alt.md>; rel="alternate"; type="text/markdown"',
      '<mailto:test@example.com>; rel="alternate"; type="text/markdown"',
      '</a,b?q="x">; rel=describedby; anchor="#frag"',
      '</docs/v2/llms.txt>; rel="describedby"; title="escaped \\"quote\\""; rel="ignored"',
      '</docs/llms.txt>; rel="describedby"',
      '</other/llms.txt>; rel="describedby"',
      '</docs/v2/guide.md>; rel="alternate"; type="text/markdown; charset=utf-8"',
      '</docs/v2/second.md>; rel="alternate"; type="text/markdown"',
      '</docs/v2/plain.txt>; rel="describedby"; type=text/plain',
    ].join(', ')

    const markdown = [
      '# Markdown Guide',
      '',
      'Read [Intro](/docs/v2/intro#top) and [Ref][ref-id] and [Missing][missing-id].',
      '',
      '## Optional',
      '',
      '### Nested Optional',
      '',
      'See [Extra](/docs/v2/extra) and [Skip](mailto:nobody@example.com).',
      '',
      '## Required Again',
      '',
      'Back to [Core](/docs/v2/core).',
      '',
      '[ref-id]: https://example.com/docs/v2/ref',
    ].join('\n')

    const doc = inspectReaderDocument({
      url: 'https://example.com/docs/v2/page',
      body: markdown,
      contentType: 'text/markdown; charset=utf-8',
      linkHeader,
    })

    assert.equal(doc.title, 'Markdown Guide')
    assert.equal(doc.markdownUrl, 'https://example.com/docs/v2/guide.md')
    assert.equal(doc.indexUrl, 'https://example.com/docs/v2/llms.txt')
    assert.deepEqual(doc.links, [
      {
        url: 'https://example.com/docs/v2/intro',
        title: 'Intro',
        optional: false,
      },
      {
        url: 'https://example.com/docs/v2/ref',
        title: 'Ref',
        optional: false,
      },
      {
        url: 'https://example.com/docs/v2/extra',
        title: 'Extra',
        optional: true,
      },
      {
        url: 'https://example.com/docs/v2/core',
        title: 'Core',
        optional: false,
      },
    ])

    const plainDoc = inspectReaderDocument({
      url: 'https://example.com/plain.txt',
      body: 'Plain text without headings',
      contentType: 'text/plain',
    })
    assert.equal(plainDoc.title, '/plain.txt')
    assert.deepEqual(plainDoc.links, [])
  })

  it('builds scoped and root index candidates', () => {
    assert.deepEqual(readerIndexCandidates('https://example.com/'), [
      'https://example.com/llms.txt',
    ])
    assert.deepEqual(readerIndexCandidates('https://example.com/docs/'), [
      'https://example.com/docs/llms.txt',
      'https://example.com/llms.txt',
    ])
    assert.deepEqual(readerIndexCandidates('https://example.com/docs/page'), [
      'https://example.com/docs/llms.txt',
      'https://example.com/llms.txt',
    ])
  })

  it('ranks, deduplicates, filters, and limits reader links', () => {
    const links = [
      {
        url: 'https://example.com/llms-full.txt',
        title: 'Full guide authentication',
        optional: false,
      },
      {
        url: 'https://example.com/optional',
        title: 'Authentication tokens guide',
        optional: true,
      },
      {
        url: 'https://example.com/auth',
        title: 'Authentication',
        optional: false,
      },
      {
        url: 'https://example.com/auth',
        title: 'Duplicate auth entry',
        optional: false,
      },
      {
        url: 'https://example.com/auth-tokens',
        title: 'Authentication tokens reference',
        optional: false,
      },
      {
        url: 'https://example.com/unrelated',
        title: 'Changelog',
        optional: false,
      },
      {
        url: 'https://example.com/tokens',
        title: 'Token rotation',
        optional: false,
      },
    ]

    assert.deepEqual(
      rankReaderLinks(links, 'How do authentication tokens work?').map(
        link => link.url,
      ),
      [
        'https://example.com/auth-tokens',
        'https://example.com/auth',
        'https://example.com/tokens',
      ],
    )

    assert.deepEqual(
      rankReaderLinks(
        links.filter(link => link.url !== 'https://example.com/tokens'),
        'How do authentication tokens work?',
      ).map(link => link.url),
      [
        'https://example.com/auth-tokens',
        'https://example.com/auth',
        'https://example.com/optional',
      ],
    )

    assert.deepEqual(
      rankReaderLinks(links, 'authentication tokens', { limit: 2.8 }).map(
        link => link.url,
      ),
      ['https://example.com/auth-tokens', 'https://example.com/auth'],
    )

    assert.deepEqual(
      rankReaderLinks(links, 'authentication', { limit: 10 }).length,
      3,
    )

    assert.deepEqual(
      rankReaderLinks(links, 'authentication', { limit: -1 }),
      [],
    )

    assert.deepEqual(rankReaderLinks(links, 'a b'), [])
  })
})
