import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  main,
  makeCoverageBadge,
} from '../../../../.vowen/scripts/gen/coverage-badge.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-coverage-badge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function captureStreams(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  })
  return { stdout, stderr }
}

function writeCoverageSummary(
  root: string,
  covered: number,
  total: number,
): void {
  const summaryPath = path.join(
    root,
    '.cache/vowen/coverage/coverage-summary.json',
  )
  mkdirSync(path.dirname(summaryPath), { recursive: true })
  writeFileSync(
    summaryPath,
    JSON.stringify({
      total: {
        lines: {
          covered,
          total,
          pct: (covered / total) * 100,
        },
      },
    }),
  )
}

test('makeCoverageBadge validates README, coverage data, SVG, and GitHub slug', t => {
  const { stderr } = captureStreams(t)

  const noReadme = makeTempDir(t)
  assert.equal(makeCoverageBadge({ repoRoot: noReadme }), 1)
  assert.ok(stderr.join('').includes('no README.md'))

  const noBadge = makeTempDir(t)
  writeFileSync(path.join(noBadge, 'README.md'), '# Project\n')
  assert.equal(makeCoverageBadge({ repoRoot: noBadge }), 1)
  assert.ok(stderr.join('').includes('has no coverage badge'))

  const refMissingSvg = makeTempDir(t)
  writeFileSync(
    path.join(refMissingSvg, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  assert.equal(
    makeCoverageBadge({ repoRoot: refMissingSvg, referenceOnly: true }),
    1,
  )
  assert.ok(stderr.join('').includes('existing SVG missing'))

  const noCoverageData = makeTempDir(t)
  writeFileSync(
    path.join(noCoverageData, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  assert.equal(makeCoverageBadge({ repoRoot: noCoverageData }), 1)
  assert.ok(stderr.join('').includes('no coverage data'))

  const missingSlug = makeTempDir(t)
  writeFileSync(
    path.join(missingSlug, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  writeFileSync(
    path.join(missingSlug, 'package.json'),
    JSON.stringify({ name: 'published-pkg' }),
  )
  writeCoverageSummary(missingSlug, 99, 100)
  assert.equal(makeCoverageBadge({ repoRoot: missingSlug }), 1)
  assert.ok(stderr.join('').includes('Cannot resolve the GitHub owner/repo'))
})

test('makeCoverageBadge writes, checks, and handles private and referenceOnly repos', t => {
  const { stdout, stderr } = captureStreams(t)

  const pubRepo = makeTempDir(t)
  writeFileSync(
    path.join(pubRepo, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  writeFileSync(
    path.join(pubRepo, 'package.json'),
    JSON.stringify({ name: 'pub', repository: 'acme/demo' }),
  )
  writeCoverageSummary(pubRepo, 99, 100)

  assert.equal(makeCoverageBadge({ check: true, repoRoot: pubRepo }), 1)
  assert.ok(stderr.join('').includes('coverage badge is stale'))

  assert.equal(makeCoverageBadge({ repoRoot: pubRepo }), 0)
  const svgPath = path.join(pubRepo, 'assets/coverage.svg')
  const readmePath = path.join(pubRepo, 'README.md')
  assert.ok(readFileSync(svgPath, 'utf8').includes('99%'))
  assert.ok(
    readFileSync(readmePath, 'utf8').includes(
      'https://raw.githubusercontent.com/acme/demo/HEAD/assets/coverage.svg',
    ),
  )
  assert.ok(stdout.join('').includes('migrated the README badge line'))

  // Current state: non-check logs "already current", check returns 0 silently.
  stdout.length = 0
  assert.equal(makeCoverageBadge({ repoRoot: pubRepo }), 0)
  assert.ok(stdout.join('').includes('badge already current at 99%'))
  stdout.length = 0
  assert.equal(makeCoverageBadge({ check: true, repoRoot: pubRepo }), 0)
  assert.equal(stdout.length, 0)

  // Private repo keeps relative path and preserves mirror lock on SVG.
  const privRepo = makeTempDir(t)
  writeFileSync(
    path.join(privRepo, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  writeFileSync(
    path.join(privRepo, 'package.json'),
    JSON.stringify({ name: 'priv', private: true }),
  )
  writeCoverageSummary(privRepo, 85, 100)
  const privSvgPath = path.join(privRepo, 'assets/coverage.svg')
  mkdirSync(path.dirname(privSvgPath), { recursive: true })
  writeFileSync(privSvgPath, '<svg/>')
  chmodSync(privSvgPath, 0o444)

  assert.equal(makeCoverageBadge({ repoRoot: privRepo }), 0)
  assert.equal(statSync(privSvgPath).mode & 0o777, 0o444)
  assert.ok(
    readFileSync(path.join(privRepo, 'README.md'), 'utf8').includes(
      '<img src="assets/coverage.svg?v=',
    ),
  )

  // referenceOnly updates README markup without touching an unlabeled SVG.
  const refRepo = makeTempDir(t)
  writeFileSync(
    path.join(refRepo, 'README.md'),
    '<img src="assets/coverage.svg" height="20" alt="Coverage" />\n',
  )
  writeFileSync(
    path.join(refRepo, 'package.json'),
    JSON.stringify({ name: 'ref', private: true }),
  )
  const refSvgPath = path.join(refRepo, 'assets/coverage.svg')
  mkdirSync(path.dirname(refSvgPath), { recursive: true })
  writeFileSync(refSvgPath, '<svg>custom</svg>')

  assert.equal(makeCoverageBadge({ referenceOnly: true, repoRoot: refRepo }), 0)
  assert.equal(readFileSync(refSvgPath, 'utf8'), '<svg>custom</svg>')
  assert.ok(
    readFileSync(path.join(refRepo, 'README.md'), 'utf8').startsWith(
      '<picture><img ',
    ),
  )
  assert.ok(stdout.join('').includes('coverage badge set to unchanged'))
})

test('main parses --repo, --check, and --reference-only flags and validates --repo value', t => {
  captureStreams(t)
  const savedArgv = process.argv
  const savedExitCode = process.exitCode
  t.after(() => {
    process.argv = savedArgv
    process.exitCode = savedExitCode
  })

  process.argv = ['node', 'coverage-badge.mts', '--repo']
  assert.throws(() => main(), /--repo needs a repository path/)

  process.argv = ['node', 'coverage-badge.mts', '--repo', '--check']
  assert.throws(() => main(), /--repo needs a repository path/)

  const root = makeTempDir(t)
  writeFileSync(
    path.join(root, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'cli-test', private: true }),
  )
  writeCoverageSummary(root, 95, 100)

  process.argv = ['node', 'coverage-badge.mts', '--repo', root]
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 0)
  assert.ok(
    readFileSync(path.join(root, 'assets/coverage.svg'), 'utf8').includes(
      '95%',
    ),
  )
})

test('coverage-badge CLI entrypoint executes with mocked REPO_ROOT and --repo', t => {
  const root = makeTempDir(t)
  writeFileSync(
    path.join(root, 'README.md'),
    '![Coverage](assets/coverage.svg)\n',
  )
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'entry-test', private: true }),
  )
  writeCoverageSummary(root, 92, 100)

  const preload = path.join(root, 'preload.mjs')
  const pathsMock = path.join(root, 'paths-mock.mjs')
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(root)}\n`)
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/gen/coverage-badge.mts') && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const script = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/gen/coverage-badge.mts',
      import.meta.url,
    ),
  )

  const runDefaultRoot = spawnSync(
    process.execPath,
    ['--import', preload, script],
    { encoding: 'utf8' },
  )
  assert.equal(runDefaultRoot.status, 0, runDefaultRoot.stderr)

  const runExplicitRepoCheck = spawnSync(
    process.execPath,
    [script, '--repo', root, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(runExplicitRepoCheck.status, 0, runExplicitRepoCheck.stderr)
})
