import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import path from 'node:path'
import test from 'node:test'

import {
  embeddedLockHashes,
  extractFrontmatterAndBody,
  extractImportsFromText,
  extractRelevantTemplateExpressions,
  frontmatterHashOf,
  marshalSorted,
  normalizeHashText,
} from '../../../../.vowen/scripts/lib/gh-aw-frontmatter-hash.mts'

test('extractFrontmatterAndBody splits CRLF/LF frontmatter, handles no-frontmatter, and rejects unclosed blocks', () => {
  assert.deepEqual(extractFrontmatterAndBody(''), {
    frontmatterText: '',
    markdown: '',
  })
  assert.deepEqual(extractFrontmatterAndBody('plain body\r\nline 2'), {
    frontmatterText: '',
    markdown: 'plain body\nline 2',
  })
  assert.equal(
    extractFrontmatterAndBody('---\nname: unclosed\nbody'),
    undefined,
  )

  assert.deepEqual(extractFrontmatterAndBody('  ---  \r\nname: a\r\n  ---  '), {
    frontmatterText: 'name: a',
    markdown: '',
  })
  assert.deepEqual(
    extractFrontmatterAndBody('---\r\nname: a\r\n---\r\n# Title\r\nBody'),
    {
      frontmatterText: 'name: a',
      markdown: '# Title\nBody',
    },
  )
})

test('normalizeHashText normalizes CRLF to LF and trims whitespace', () => {
  assert.equal(normalizeHashText(' \r\na\r\nb\r\n '), 'a\nb')
})

test('extractImportsFromText parses list, uses:, path:, quotes, comments, and stops at sibling keys', () => {
  const fm = [
    '# top comment',
    'name: sample',
    '',
    '  imports:',
    '    # comment inside imports',
    '    - shared/a.md',
    '    - uses: "shared/b.md"',
    "    - path: 'shared/c.md'",
    '    - ""',
    '    -   ',
    '    extraKey: ignored',
    '  on: push',
    '    - should-not-be-read',
  ].join('\n')

  assert.deepEqual(extractImportsFromText(fm), [
    'shared/a.md',
    'shared/b.md',
    'shared/c.md',
  ])
  assert.deepEqual(extractImportsFromText('name: no-imports\non: push'), [])
})

test('extractRelevantTemplateExpressions deduplicates, sorts, and filters env./vars. single-line expressions', () => {
  const markdown = [
    '${{ github.actor }}',
    '${{ vars.Z_VAR }}',
    '${{ env.A_ENV }}',
    '${{ vars.Z_VAR }}',
    '${{\n  env.MULTILINE\n}}',
    '${{ env.B_ENV || vars.A_VAR }}',
  ].join('\n')

  assert.deepEqual(extractRelevantTemplateExpressions(markdown), [
    '${{ env.A_ENV }}',
    '${{ env.B_ENV || vars.A_VAR }}',
    '${{ vars.Z_VAR }}',
  ])
})

test('marshalSorted produces compact sorted JSON for empty, string, and array values', () => {
  assert.equal(marshalSorted({}), '{}')
  assert.equal(
    marshalSorted({
      z: ['b', 'a'],
      emptyArr: [],
      a: 'hello',
    }),
    '{"a":"hello","emptyArr":[],"z":["b","a"]}',
  )
})

test('frontmatterHashOf computes canonical sha256 across imports, cycles, missing/invalid imports, and inlined-imports', () => {
  // Unclosed frontmatter -> undefined.
  assert.equal(
    frontmatterHashOf('---\nname: broken', {
      baseDir: '/repo/.github/workflows',
    }),
    undefined,
  )

  // Default readFile (omitted) with an import skips missing import cleanly.
  const missingImportDefaultReader = frontmatterHashOf(
    '---\nimports:\n  - missing.md\n---\n',
    { baseDir: '/repo/.github/workflows' },
  )
  assert.equal(
    missingImportDefaultReader,
    crypto
      .createHash('sha256')
      .update(
        marshalSorted({ 'frontmatter-text': 'imports:\n  - missing.md' }),
        'utf8',
      )
      .digest('hex'),
  )

  // Default readFile (omitted) + no template expressions + no imports.
  const simpleHash = frontmatterHashOf('---\nname: simple\n---\nJust text.', {
    baseDir: '/repo/.github/workflows',
  })
  const expectedSimple = crypto
    .createHash('sha256')
    .update(marshalSorted({ 'frontmatter-text': 'name: simple' }), 'utf8')
    .digest('hex')
  assert.equal(simpleHash, expectedSimple)

  // Transitive imports, cycle back to already-visited file, unreadable import,
  // unclosed imported file, and template expressions.
  const baseDir = '/repo/.github/workflows'
  const files = new Map<string, string>([
    [
      path.join(baseDir, 'shared/a.md'),
      [
        '---',
        'imports:',
        '  - ../nested/b.md',
        '  - ../shared/a.md',
        '---',
        'body a',
      ].join('\n'),
    ],
    [
      path.join(baseDir, 'nested/b.md'),
      ['---', 'description: nested', '---', 'body b'].join('\n'),
    ],
    [path.join(baseDir, 'broken.md'), '---\nunclosed'],
  ])

  const content = [
    '---',
    'name: main',
    'imports:',
    '  - shared/a.md',
    '  - missing.md',
    '  - broken.md',
    '---',
    'Run ${{ vars.BAR }} and ${{ env.FOO }} and ${{ github.ref }}',
  ].join('\n')

  const computed = frontmatterHashOf(content, {
    baseDir,
    readFile: p => files.get(p),
  })
  const expectedCanonical = marshalSorted({
    'frontmatter-text':
      'name: main\nimports:\n  - shared/a.md\n  - missing.md\n  - broken.md',
    'imported-frontmatters': [
      'description: nested',
      'imports:\n  - ../nested/b.md\n  - ../shared/a.md',
    ].join('\n---\n'),
    imports: ['../nested/b.md', 'shared/a.md'],
    'template-expressions': ['${{ env.FOO }}', '${{ vars.BAR }}'],
  })
  const expectedHash = crypto
    .createHash('sha256')
    .update(expectedCanonical, 'utf8')
    .digest('hex')
  assert.equal(computed, expectedHash)

  // inlined-imports: true hashes full body-text instead of template-expressions.
  const inlinedContent = [
    '---',
    'name: inline',
    'inlined-imports: true',
    '---',
    '',
    'Hello ${{ github.actor }}',
    '',
  ].join('\n')
  const expectedInlined = crypto
    .createHash('sha256')
    .update(
      marshalSorted({
        'body-text': 'Hello ${{ github.actor }}',
        'frontmatter-text': 'name: inline\ninlined-imports: true',
      }),
      'utf8',
    )
    .digest('hex')
  assert.equal(frontmatterHashOf(inlinedContent, { baseDir }), expectedInlined)
})

test('frontmatterHashOf returns undefined when frontmatter + imported frontmatter exceeds 1 MiB', () => {
  const huge = 'x'.repeat(1_048_577)
  assert.equal(
    frontmatterHashOf(`---\n${huge}\n---\n`, { baseDir: '/repo' }),
    undefined,
  )

  const overWithImport = frontmatterHashOf('---\nimports:\n  - big.md\n---\n', {
    baseDir: '/repo',
    readFile: p =>
      p === path.join('/repo', 'big.md') ? `---\n${huge}\n---\n` : undefined,
  })
  assert.equal(overWithImport, undefined)
})

test('embeddedLockHashes extracts hashes and returns undefined on absent or malformed metadata', () => {
  assert.deepEqual(
    embeddedLockHashes(
      [
        '# generated',
        '# gh-aw-metadata: {"body_hash":"abc123","frontmatter_hash":"def456"}',
        'on: push',
      ].join('\n'),
    ),
    { bodyHash: 'abc123', frontmatterHash: 'def456' },
  )

  assert.deepEqual(
    embeddedLockHashes(
      '# gh-aw-metadata: {"body_hash":42,"frontmatter_hash":null}\n',
    ),
    { bodyHash: undefined, frontmatterHash: undefined },
  )

  assert.deepEqual(embeddedLockHashes('# gh-aw-metadata: {not-valid-json}\n'), {
    bodyHash: undefined,
    frontmatterHash: undefined,
  })

  assert.deepEqual(embeddedLockHashes('name: no-metadata\non: push\n'), {
    bodyHash: undefined,
    frontmatterHash: undefined,
  })
})
