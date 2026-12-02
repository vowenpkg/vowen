import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const pnpmParentUrl = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../node_modules/.pnpm/node_modules/_',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@bcoe/v8-coverage') {
      return nextResolve(specifier, { ...context, parentURL: pnpmParentUrl })
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hooks.deregister()
})

const { convertChildCoverage, isCoverageExcludedPath } =
  await import('../../../../.vowen/scripts/util/coverage-children.mts')

function createTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('isCoverageExcludedPath', () => {
  it('matches normalized relative glob patterns against root', () => {
    const root = path.resolve('/tmp/project-root')
    assert.equal(
      isCoverageExcludedPath(path.join(root, 'dist', 'bundle.js'), root, [
        'dist/**',
      ]),
      true,
    )
    assert.equal(
      isCoverageExcludedPath(path.join(root, 'src', 'index.ts'), root, [
        'dist/**',
        '**/*.test.ts',
      ]),
      false,
    )
    assert.equal(
      isCoverageExcludedPath(path.join(root, 'src', 'index.ts'), root, []),
      false,
    )
  })
})

describe('convertChildCoverage', () => {
  it('merges raw child V8 coverage across multiple files, strips TS types, and filters scripts', async t => {
    const tmpDir = createTempDir('vowen-cov-children-')
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const root = path.join(tmpDir, 'repo')
    const rawDir = path.join(tmpDir, 'raw')
    mkdirSync(path.join(root, 'src'), { recursive: true })
    mkdirSync(rawDir, { recursive: true })

    const tsFile = path.join(root, 'src', 'math.mts')
    const jsFile = path.join(root, 'src', 'helper.mjs')
    const excludedFile = path.join(root, 'src', 'ignored.mjs')
    const outsideFile = path.join(tmpDir, 'outside.mjs')

    const tsSource = [
      'export function add(a: number, b: number): number {',
      '  if (a > 0) {',
      '    return a + b',
      '  }',
      '  return b',
      '}',
      'export class Calc {',
      '  skipMe(): number {',
      '    return 42',
      '  }',
      '}',
      '',
    ].join('\n')
    const jsSource = 'export function greet(name) {\n  return name\n}\n'

    writeFileSync(tsFile, tsSource, 'utf8')
    writeFileSync(jsFile, jsSource, 'utf8')
    writeFileSync(excludedFile, 'export const x = 1\n', 'utf8')
    writeFileSync(outsideFile, 'export const y = 2\n', 'utf8')

    const tsUrl = pathToFileURL(tsFile).href
    const jsUrl = pathToFileURL(jsFile).href
    const excludedUrl = pathToFileURL(excludedFile).href
    const outsideUrl = pathToFileURL(outsideFile).href

    writeFileSync(path.join(rawDir, 'notes.txt'), 'not json', 'utf8')
    writeFileSync(
      path.join(rawDir, '01.json'),
      JSON.stringify({
        result: [
          {
            scriptId: '1',
            url: 'node:internal/bootstrap/realm',
            functions: [],
          },
          {
            scriptId: '2',
            url: outsideUrl,
            functions: [
              {
                functionName: '',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 18, count: 1 }],
              },
            ],
          },
          {
            scriptId: '3',
            url: excludedUrl,
            functions: [
              {
                functionName: '',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 18, count: 1 }],
              },
            ],
          },
          {
            scriptId: '4',
            url: tsUrl,
            functions: [
              {
                functionName: 'add',
                isBlockCoverage: true,
                ranges: [
                  { startOffset: 0, endOffset: 100, count: 1 },
                  { startOffset: 50, endOffset: 75, count: 0 },
                ],
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    writeFileSync(
      path.join(rawDir, '02.json'),
      JSON.stringify({
        result: [
          {
            scriptId: '4',
            url: tsUrl,
            functions: [
              {
                functionName: 'add',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 100, count: 2 }],
              },
            ],
          },
          {
            scriptId: '5',
            url: jsUrl,
            functions: [
              {
                functionName: 'greet',
                isBlockCoverage: true,
                ranges: [
                  { startOffset: 0, endOffset: jsSource.length, count: 1 },
                ],
              },
            ],
          },
        ],
      }),
      'utf8',
    )

    const report = await convertChildCoverage({
      rawDir,
      root,
      include: ['src/**'],
      exclude: ['src/ignored.mjs'],
      ignoreClassMethods: ['skipMe'],
    })

    assert.ok(tsFile in report)
    assert.ok(jsFile in report)
    assert.equal(excludedFile in report, false)
    assert.equal(realpathSync(excludedFile) in report, false)
    assert.equal(outsideFile in report, false)
  })

  it('resolves source maps with sourceRoot, caches maps across files, and handles symlinks and missing mapped files', async t => {
    const tmpDir = createTempDir('vowen-cov-children-maps-')
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const root = path.join(tmpDir, 'repo')
    const rawDir = path.join(tmpDir, 'raw')
    const srcDir = path.join(root, 'src')
    const distDir = path.join(root, 'dist')
    mkdirSync(srcDir, { recursive: true })
    mkdirSync(distDir, { recursive: true })
    mkdirSync(rawDir, { recursive: true })

    const origFile = path.join(srcDir, 'orig.mjs')
    const excludedSource = path.join(srcDir, 'skip.mjs')
    const realTarget = path.join(srcDir, 'target.mjs')
    const linkTarget = path.join(srcDir, 'link.mjs')
    const bundleFile = path.join(distDir, 'bundle.mjs')

    const origCode = 'export function one() {\n  return 1\n}\n'
    const skipCode = 'export function two() {\n  return 2\n}\n'
    const bundleCode = `${origCode}${skipCode}`

    writeFileSync(origFile, origCode, 'utf8')
    writeFileSync(excludedSource, skipCode, 'utf8')
    writeFileSync(realTarget, 'export const z = 3\n', 'utf8')
    symlinkSync(realTarget, linkTarget)
    writeFileSync(bundleFile, bundleCode, 'utf8')

    const bundleUrl = pathToFileURL(bundleFile).href
    const linkUrl = pathToFileURL(linkTarget).href

    // VLQ source map mapping line 0 -> orig.mjs:0, line 3 -> skip.mjs:0, plus a missing file entry.
    const sourceMap = {
      version: 3,
      sourceRoot: '../src',
      sources: ['orig.mjs', 'skip.mjs', 'missing.mjs'],
      names: [],
      mappings: 'AAAA;AACA;AACA;ACFA;AACA;AACA',
    }

    writeFileSync(
      path.join(rawDir, '01.json'),
      JSON.stringify({
        result: [
          {
            scriptId: '1',
            url: bundleUrl,
            functions: [
              {
                functionName: 'one',
                isBlockCoverage: true,
                ranges: [
                  { startOffset: 0, endOffset: bundleCode.length, count: 1 },
                ],
              },
            ],
          },
          {
            scriptId: '2',
            url: linkUrl,
            functions: [
              {
                functionName: '',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 18, count: 1 }],
              },
            ],
          },
        ],
        'source-map-cache': {
          [bundleUrl]: { data: sourceMap },
        },
      }),
      'utf8',
    )

    // Second file omits source-map-cache so maps.get(script.url) is reused.
    writeFileSync(
      path.join(rawDir, '02.json'),
      JSON.stringify({
        result: [
          {
            scriptId: '1',
            url: bundleUrl,
            functions: [
              {
                functionName: 'one',
                isBlockCoverage: true,
                ranges: [
                  { startOffset: 0, endOffset: bundleCode.length, count: 2 },
                ],
              },
            ],
          },
        ],
      }),
      'utf8',
    )

    // Exclude dist/** so bundleUrl is only accepted via mappedSources(orig.mjs).
    const report = await convertChildCoverage({
      rawDir,
      root,
      exclude: ['dist/**', 'src/skip.mjs'],
    })

    const realOrig = realpathSync(origFile)
    const realTargetPath = realpathSync(realTarget)
    assert.ok(realOrig in report)
    assert.ok(realTargetPath in report || linkTarget in report)
    assert.equal(realpathSync(excludedSource) in report, false)
    assert.equal(path.join(srcDir, 'missing.mjs') in report, false)
  })

  it('throws on source maps containing null sources', async t => {
    const tmpDir = createTempDir('vowen-cov-children-null-')
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const root = path.join(tmpDir, 'repo')
    const rawDir = path.join(tmpDir, 'raw')
    mkdirSync(root, { recursive: true })
    mkdirSync(rawDir, { recursive: true })

    const jsFile = path.join(root, 'index.mjs')
    writeFileSync(jsFile, 'export const a = 1\n', 'utf8')
    const jsUrl = pathToFileURL(jsFile).href

    writeFileSync(
      path.join(rawDir, '01.json'),
      JSON.stringify({
        result: [
          {
            scriptId: '1',
            url: jsUrl,
            functions: [
              {
                functionName: '',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 18, count: 1 }],
              },
            ],
          },
        ],
        'source-map-cache': {
          [jsUrl]: {
            data: {
              version: 3,
              sources: [null],
              names: [],
              mappings: 'AAAA',
            },
          },
        },
      }),
      'utf8',
    )

    await assert.rejects(
      () => convertChildCoverage({ rawDir, root }),
      /Invalid child coverage source map at .*: null source/,
    )
  })
})
