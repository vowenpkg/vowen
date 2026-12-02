import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  BYTES_PER_TOKEN,
  PROJECT_DOC_NAMES,
  RULE_DIRS,
  collectContextSurfaces,
  docReaderFor,
  estimateTokens,
  main,
  measureContextCost,
  renderContextCost,
  surfaceByteSize,
  totalSurfaceBytes,
} from '../../../.vowen/scripts/context-cost.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/context-cost.mts', import.meta.url),
)

function writeRepoFile(root: string, rel: string, content: string): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

test('surfaceByteSize returns byte length or undefined when missing', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-size-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const missing = path.join(root, 'missing.md')
  assert.equal(surfaceByteSize(missing), undefined)

  const target = writeRepoFile(root, 'AGENTS.md', 'hello world\n')
  const link = path.join(root, 'CLAUDE.md')
  symlinkSync(target, link)

  assert.equal(surfaceByteSize(target), 12)
  assert.equal(surfaceByteSize(link), 12)
})

test('collectContextSurfaces ranks surfaces, detects symlink aliases, and sorts ties', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-collect-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(collectContextSurfaces({ repoRoot: root }), [])

  const agents = writeRepoFile(root, 'AGENTS.md', 'a'.repeat(30))
  symlinkSync(agents, path.join(root, 'CLAUDE.md'))
  writeRepoFile(root, '.claude/rules/vowen/zeta.md', 'b'.repeat(20))
  writeRepoFile(root, '.claude/rules/vowen/alpha.md', 'c'.repeat(20))
  writeRepoFile(root, '.claude/rules/vowen/ignored.txt', 'd'.repeat(100))
  writeRepoFile(root, '.claude/rules/repo/custom.md', 'e'.repeat(10))

  const surfaces = collectContextSurfaces({ repoRoot: root })
  assert.deepEqual(surfaces, [
    { bytes: 30, kind: 'project-doc', path: 'AGENTS.md' },
    {
      aliasOf: 'AGENTS.md',
      bytes: 30,
      kind: 'project-doc',
      path: 'CLAUDE.md',
    },
    { bytes: 20, kind: 'rule', path: '.claude/rules/vowen/alpha.md' },
    { bytes: 20, kind: 'rule', path: '.claude/rules/vowen/zeta.md' },
    { bytes: 10, kind: 'rule', path: '.claude/rules/repo/custom.md' },
  ])
  assert.equal(totalSurfaceBytes(surfaces), 80)
  assert.equal(estimateTokens(80), Math.round(80 / BYTES_PER_TOKEN))
  assert.deepEqual(PROJECT_DOC_NAMES, ['AGENTS.md', 'CLAUDE.md'])
  assert.deepEqual(RULE_DIRS, ['.claude/rules/vowen', '.claude/rules/repo'])
})

test('collectContextSurfaces handles realpathSync failure gracefully via preload mock', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-realpath-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(root, 'AGENTS.md', 'hello')
  const fsMock = path.join(root, 'fs-mock.mjs')
  const preload = path.join(root, 'preload.mjs')
  const runner = path.join(root, 'run.mjs')

  writeFileSync(
    fsMock,
    `export { existsSync, readdirSync, readFileSync } from 'node:fs'
export function realpathSync() {
  throw new Error('simulated realpath failure')
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/context-cost.mts') && specifier === 'node:fs') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )
  writeFileSync(
    runner,
    `import assert from 'node:assert/strict'
import { collectContextSurfaces } from ${JSON.stringify(pathToFileURL(SCRIPT_PATH).href)}
const surfaces = collectContextSurfaces({ repoRoot: ${JSON.stringify(root)} })
assert.deepEqual(surfaces, [{ bytes: 5, kind: 'project-doc', path: 'AGENTS.md' }])
`,
  )

  const res = spawnSync(process.execPath, ['--import', preload, runner], {
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
})

test('docReaderFor and measureContextCost handle missing and redundant docs', t => {
  const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-empty-'))
  t.after(() => rmSync(emptyRoot, { recursive: true, force: true }))

  const emptyReader = docReaderFor(emptyRoot)
  assert.equal(emptyReader('docs/missing.md'), undefined)

  const emptyReport = measureContextCost({ repoRoot: emptyRoot })
  assert.deepEqual(emptyReport, {
    bytesPerToken: BYTES_PER_TOKEN,
    estimatedTokens: 0,
    redundancyCandidates: [],
    surfaces: [],
    totalBytes: 0,
  })

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-measure-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const sharedSentence =
    'workflow automation checks repository structure continuously during artifact publication'
  writeRepoFile(
    root,
    'AGENTS.md',
    `- Detailed bullet explaining that ${sharedSentence} everywhere: [guide](docs/guide.md)\n`,
  )
  writeRepoFile(root, 'docs/guide.md', `Guide: ${sharedSentence}.\n`)

  const reader = docReaderFor(root)
  assert.equal(reader('docs/guide.md'), `Guide: ${sharedSentence}.\n`)

  const report = measureContextCost({ repoRoot: root })
  assert.equal(report.redundancyCandidates.length, 1)
  assert.equal(report.redundancyCandidates[0]?.doc, 'docs/guide.md')
  assert.equal(report.redundancyCandidates[0]?.signal, 'shared-phrase')
})

test('renderContextCost formats empty candidates, candidates, aliases, and wide numbers', () => {
  const emptyRendered = renderContextCost({
    bytesPerToken: BYTES_PER_TOKEN,
    estimatedTokens: 1,
    redundancyCandidates: [],
    surfaces: [{ bytes: 5, kind: 'project-doc', path: 'a.md' }],
    totalBytes: 5,
  })
  assert.match(emptyRendered, /^surface {2}/)
  assert.match(emptyRendered, /no bullet restates the doc it links\./)

  const renderedWithCandidates = renderContextCost({
    bytesPerToken: BYTES_PER_TOKEN,
    estimatedTokens: 2_702_703,
    redundancyCandidates: [
      {
        bulletBytes: 120,
        doc: 'docs/guide.md',
        line: 4,
        signal: 'shared-phrase',
        text: '- example',
      },
    ],
    surfaces: [
      { bytes: 10_000_000, kind: 'project-doc', path: 'AGENTS.md' },
      {
        aliasOf: 'AGENTS.md',
        bytes: 10_000_000,
        kind: 'project-doc',
        path: 'CLAUDE.md',
      },
    ],
    totalBytes: 10_000_000,
  })
  assert.match(
    renderedWithCandidates,
    /project-doc \(alias of AGENTS\.md, not counted\)/,
  )
  assert.match(
    renderedWithCandidates,
    /1 bullet\(s\) restate the doc they link\./,
  )
  assert.match(
    renderedWithCandidates,
    /AGENTS\.md:4 {2}120 bytes {2}shared-phrase {2}docs\/guide\.md/,
  )
})

test('main outputs human table or JSON based on process.argv', async t => {
  const origArgv = process.argv
  const chunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    chunks.push(String(chunk))
    return true
  })
  t.after(() => {
    process.argv = origArgv
  })

  process.argv = [process.execPath, SCRIPT_PATH]
  assert.equal(await main(), 0)
  assert.match(chunks.join(''), /surface\s+bytes\s+~tokens\s+kind/)

  chunks.length = 0
  process.argv = [process.execPath, SCRIPT_PATH, '--json']
  assert.equal(await main(), 0)
  const parsed = JSON.parse(chunks.join('')) as {
    bytesPerToken: number
    surfaces: unknown[]
  }
  assert.equal(parsed.bytesPerToken, BYTES_PER_TOKEN)
  assert.ok(Array.isArray(parsed.surfaces))
})

test('CLI supports --describe and --help via subprocess', () => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /measures the bytes every session loads/)

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/context-cost\.mts/,
  )
})
