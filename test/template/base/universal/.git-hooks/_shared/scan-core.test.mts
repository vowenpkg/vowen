import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  blockCommentLines,
  isInsideBackticks,
  lineIsSuppressed,
  looksLikeDocumentation,
  scanLines,
  splitLines,
  suppressionCoversLine,
  suppressionFor,
  stripTemplateLayer,
} from '../../../../../../template/base/universal/.git-hooks/_shared/scan-core.mts'

describe('stripTemplateLayer', () => {
  it('collapses base universal and conditional layers to flat template paths', () => {
    assert.equal(
      stripTemplateLayer('template/base/universal/.git-hooks/pre-commit'),
      'template/.git-hooks/pre-commit',
    )
    assert.equal(
      stripTemplateLayer(
        'template/base/conditional/node/.claude/hooks/check.mts',
      ),
      'template/.claude/hooks/check.mts',
    )
  })

  it('collapses base, mono, and solo layers and leaves non-template paths unchanged', () => {
    assert.equal(
      stripTemplateLayer('template/base/README.md'),
      'template/README.md',
    )
    assert.equal(
      stripTemplateLayer('template/mono/packages/a.mts'),
      'template/packages/a.mts',
    )
    assert.equal(
      stripTemplateLayer('template/solo/src/index.mts'),
      'template/src/index.mts',
    )
    assert.equal(stripTemplateLayer('src/index.mts'), 'src/index.mts')
  })
})

describe('splitLines', () => {
  it('splits LF and CRLF line endings cleanly', () => {
    assert.deepEqual(splitLines('a\nb\nc'), ['a', 'b', 'c'])
    assert.deepEqual(splitLines('a\r\nb\r\nc'), ['a', 'b', 'c'])
    assert.deepEqual(splitLines(''), [''])
  })
})

describe('suppressionFor', () => {
  it('formats slash or hash comments based on file extension and resolves rule markers', () => {
    assert.equal(
      suppressionFor('src/index.mts', 'pr-process-comment'),
      '// oxlint-disable-next-line vowen/no-pr-process-comment -- <reason>',
    )
    assert.equal(
      suppressionFor('scripts/build.sh', 'npx'),
      '# oxlint-disable-next-line vowen/no-npx-dlx -- <reason>',
    )
    assert.equal(
      suppressionFor('Dockerfile', 'custom-rule'),
      '# oxlint-disable-next-line vowen/custom-rule -- <reason>',
    )
    assert.equal(
      suppressionFor('styles/app.css', 'custom-rule'),
      '// oxlint-disable-next-line vowen/custom-rule -- <reason>',
    )
  })
})

describe('lineIsSuppressed', () => {
  it('honors legacy zizmor markers regardless of rule parameter', () => {
    assert.equal(lineIsSuppressed('foo # zizmor: allow'), true)
    assert.equal(lineIsSuppressed('foo // zizmor: ignore-rule'), true)
    assert.equal(lineIsSuppressed('foo /* zizmor: ok */'), true)
  })

  it('requires rule and own-line -disable-line directive for oxlint suppressions', () => {
    assert.equal(lineIsSuppressed('const x = 1'), false)
    assert.equal(
      lineIsSuppressed('const x = 1 // oxlint-disable-line vowen/no-npx-dlx'),
      false,
    )
    assert.equal(
      lineIsSuppressed(
        'const x = 1 // oxlint-disable-line vowen/no-npx-dlx',
        'npx',
      ),
      true,
    )
    assert.equal(
      lineIsSuppressed(
        'const x = 1 // oxlint-disable-next-line vowen/no-npx-dlx',
        'npx',
      ),
      false,
    )
  })
})

describe('suppressionCoversLine', () => {
  it('checks own-line suppressions and next-line suppressions from the line above', () => {
    const lines = [
      '// oxlint-disable-next-line vowen/no-npx-dlx',
      'npx foo',
      'npx bar // oxlint-disable-line vowen/no-npx-dlx',
      'npx baz',
    ]
    assert.equal(suppressionCoversLine(lines, 0, 'npx'), false)
    assert.equal(suppressionCoversLine(lines, 1, 'npx'), true)
    assert.equal(suppressionCoversLine(lines, 1, undefined), false)
    assert.equal(suppressionCoversLine(lines, 2, 'npx'), true)
    assert.equal(suppressionCoversLine(lines, 3, 'npx'), false)
    assert.equal(suppressionCoversLine(lines, 10, 'npx'), false)
  })
})

describe('isInsideBackticks', () => {
  it('returns true only when every match sits inside paired backticks', () => {
    const needle = /\bnpx\b/
    assert.equal(isInsideBackticks('run npx here', needle), false)
    assert.equal(isInsideBackticks('unclosed `npx here', needle), false)
    assert.equal(isInsideBackticks('run `npx` here', /\bnpx\b/g), true)
    assert.equal(isInsideBackticks('use `npx` and `npx`', needle), true)
    assert.equal(isInsideBackticks('use `npx` and npx', needle), false)
    assert.equal(isInsideBackticks('`other` text', needle), true)
  })
})

describe('looksLikeDocumentation', () => {
  it('detects suppressed lines, comments, JSDoc tags, and backtick spans', () => {
    const needle = /\bnpx\b/
    assert.equal(
      looksLikeDocumentation(
        'npx foo // oxlint-disable-line vowen/no-npx-dlx',
        needle,
        'npx',
      ),
      true,
    )
    assert.equal(looksLikeDocumentation('  // npx foo', needle), true)
    assert.equal(looksLikeDocumentation('  # npx foo', needle), true)
    assert.equal(looksLikeDocumentation('  * npx foo', needle), true)
    assert.equal(looksLikeDocumentation('text @example npx foo', needle), true)
    assert.equal(looksLikeDocumentation('text @returns foo', needle), true)
    assert.equal(looksLikeDocumentation('Run `npx foo` now', needle), true)
    assert.equal(looksLikeDocumentation('exec("npx foo")', needle), false)
  })
})

describe('blockCommentLines', () => {
  it('tracks multi-line block comments without flagging single-line blocks', () => {
    const lines = [
      'const a = 1',
      '/* single line */',
      '/* open block',
      'continuation without star',
      'closing line */',
      'const b = 2',
    ]
    const inside = blockCommentLines(lines)
    assert.deepEqual([...inside], [2, 3, 4])
  })
})

describe('scanLines', () => {
  it('scans lines with filter, skipDocs, suggest, and normalizeForMatch options', () => {
    const input = [
      'const ok = 1',
      'exec("npx a")',
      'exec("npx skip-me")',
      '// npx in comment',
      '/* block start',
      'npx inside block',
      '*/',
      '// oxlint-disable-next-line vowen/no-npx-dlx',
      'exec("npx suppressed")',
    ].join('\n')

    const hits = scanLines(input, /\bnpx\b/, {
      filter: line => line.includes('skip-me'),
      skipDocs: { rule: 'npx' },
      suggest: line => line.replace('npx', 'pnpm dlx'),
    })

    assert.deepEqual(hits, [
      {
        lineNumber: 2,
        line: 'exec("npx a")',
        suggested: 'exec("pnpm dlx a")',
      },
    ])
  })

  it('supports default options and NFKC normalization when enabled', () => {
    // Full-width "／" (U+FF0F) normalizes to "/" under NFKC.
    const hitsNormalized = scanLines('foo\uFF0Fbar', /foo\/bar/, {
      normalizeForMatch: true,
    })
    assert.deepEqual(hitsNormalized, [{ lineNumber: 1, line: 'foo\uFF0Fbar' }])

    const hitsRaw = scanLines('foo\uFF0Fbar', /foo\/bar/)
    assert.deepEqual(hitsRaw, [])
  })
})
