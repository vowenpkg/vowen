import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import {
  checkPreconditions,
  extractSpecifiers,
  main,
  measureBundle,
} from '../../../../.vowen/scripts/trimming-bundle/measure-bundle.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/trimming-bundle/measure-bundle.mts',
    import.meta.url,
  ),
)

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-measure-bundle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('extractSpecifiers captures static, side-effect, dynamic import, and require specifiers at subpath granularity', () => {
  const source = [
    "import defaultExport from 'pkg-a/subpath'",
    'import { named } from "@scope/pkg-b/deep/entry"',
    "import './side-effect.mjs'",
    "const mod1 = await import('dyn-pkg/part')",
    'const mod2 = import("dyn-double/part")',
    "const cjs1 = require('cjs-pkg/sub')",
    'const cjs2 = require( "cjs-double" )',
    "import dup from 'pkg-a/subpath'",
    "const dupReq = require('pkg-a/subpath')",
  ].join('\n')

  assert.deepEqual(extractSpecifiers(source), [
    'pkg-a/subpath',
    '@scope/pkg-b/deep/entry',
    './side-effect.mjs',
    'dyn-pkg/part',
    'dyn-double/part',
    'cjs-pkg/sub',
    'cjs-double',
  ])

  assert.deepEqual(extractSpecifiers('const x = 1 + 2'), [])
})

test('checkPreconditions detects dist, rolldown stub import, and bundle-stub file', t => {
  const emptyRepo = createTempRepo(t)
  assert.deepEqual(checkPreconditions(emptyRepo), {
    bundleStubPresent: false,
    distExists: false,
    rolldownConfigImportsStub: false,
  })

  const partialRepo = createTempRepo(t)
  mkdirSync(path.join(partialRepo, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(partialRepo, '.config', 'repo', 'rolldown.config.mts'),
    'export default {}\n',
    'utf8',
  )
  assert.deepEqual(checkPreconditions(partialRepo), {
    bundleStubPresent: false,
    distExists: false,
    rolldownConfigImportsStub: false,
  })

  const readyRepo = createTempRepo(t)
  mkdirSync(path.join(readyRepo, 'dist'), { recursive: true })
  mkdirSync(path.join(readyRepo, '.config', 'repo', 'rolldown'), {
    recursive: true,
  })
  writeFileSync(
    path.join(readyRepo, '.config', 'repo', 'rolldown.config.mts'),
    "import { createBundleStubPlugin } from './rolldown/bundle-stub.mts'\n",
    'utf8',
  )
  writeFileSync(
    path.join(readyRepo, '.config', 'repo', 'rolldown', 'bundle-stub.mts'),
    'export function createBundleStubPlugin() {}\n',
    'utf8',
  )
  assert.deepEqual(checkPreconditions(readyRepo), {
    bundleStubPresent: true,
    distExists: true,
    rolldownConfigImportsStub: true,
  })
})

test('measureBundle returns empty measurement when dist is absent and measures sorted files and specifiers when present', async t => {
  const noDistRepo = createTempRepo(t)
  assert.deepEqual(await measureBundle(noDistRepo), {
    bundleSizeBytes: 0,
    perFileSizes: [],
    preconditions: {
      bundleStubPresent: false,
      distExists: false,
      rolldownConfigImportsStub: false,
    },
    rawDistImportSurvey: [],
  })

  const repo = createTempRepo(t)
  mkdirSync(path.join(repo, 'dist', 'nested'), { recursive: true })
  const smallContent = "import 'zeta/pkg'\n"
  const mediumContent = "import a from 'alpha/sub'\nconst b = require('beta')\n"
  const largeContent = `import 'alpha/sub'\n// ${'x'.repeat(120)}\n`
  const ignoredContent = 'ignored non-js artifact'

  writeFileSync(path.join(repo, 'dist', 'small.mjs'), smallContent, 'utf8')
  writeFileSync(path.join(repo, 'dist', 'medium.cjs'), mediumContent, 'utf8')
  writeFileSync(
    path.join(repo, 'dist', 'nested', 'large.js'),
    largeContent,
    'utf8',
  )
  writeFileSync(path.join(repo, 'dist', 'notes.txt'), ignoredContent, 'utf8')

  const result = await measureBundle(repo)
  const expectedTotal =
    Buffer.byteLength(smallContent) +
    Buffer.byteLength(mediumContent) +
    Buffer.byteLength(largeContent)

  assert.equal(result.bundleSizeBytes, expectedTotal)
  assert.deepEqual(result.perFileSizes, [
    {
      bytes: Buffer.byteLength(largeContent),
      file: path.join('dist', 'nested', 'large.js'),
    },
    {
      bytes: Buffer.byteLength(mediumContent),
      file: path.join('dist', 'medium.cjs'),
    },
    {
      bytes: Buffer.byteLength(smallContent),
      file: path.join('dist', 'small.mjs'),
    },
  ])
  assert.deepEqual(result.rawDistImportSurvey, [
    'alpha/sub',
    'beta',
    'zeta/pkg',
  ])
  assert.deepEqual(result.preconditions, {
    bundleStubPresent: false,
    distExists: true,
    rolldownConfigImportsStub: false,
  })
})

test('main emits JSON output with --json and defaults to REPO_ROOT when --repo is omitted', async t => {
  const repo = createTempRepo(t)
  mkdirSync(path.join(repo, 'dist'), { recursive: true })
  writeFileSync(
    path.join(repo, 'dist', 'index.mjs'),
    "import 'dep-one/sub'\n",
    'utf8',
  )

  const chunks: string[] = []
  const originalWrite = process.stdout.write.bind(process.stdout)
  t.mock.method(
    process.stdout,
    'write',
    (
      chunk: string | Uint8Array,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void,
    ): boolean => {
      if (typeof chunk === 'string' && chunk.includes('"bundleSizeBytes"')) {
        chunks.push(chunk)
        if (typeof encodingOrCb === 'function') {
          encodingOrCb(null)
        } else if (typeof cb === 'function') {
          cb(null)
        }
        return true
      }
      if (typeof encodingOrCb === 'function') {
        return originalWrite(chunk, encodingOrCb)
      }
      return originalWrite(chunk, encodingOrCb, cb)
    },
  )

  const exitCode = await main(['--repo', repo, '--json'])
  assert.equal(exitCode, 0)
  const parsed = JSON.parse(chunks.join(''))
  assert.equal(parsed.perFileSizes.length, 1)
  assert.deepEqual(parsed.rawDistImportSurvey, ['dep-one/sub'])

  chunks.length = 0
  const defaultExitCode = await main(['--json'])
  assert.equal(defaultExitCode, 0)
  const defaultParsed = JSON.parse(chunks.join(''))
  assert.equal(typeof defaultParsed.bundleSizeBytes, 'number')
  assert.ok(Array.isArray(defaultParsed.perFileSizes))
  assert.ok(Array.isArray(defaultParsed.rawDistImportSurvey))
})

test('main logs human-readable summary capped to top 5 heaviest files', async t => {
  const repo = createTempRepo(t)
  mkdirSync(path.join(repo, 'dist'), { recursive: true })
  for (let i = 1; i <= 6; i += 1) {
    writeFileSync(
      path.join(repo, 'dist', `chunk-${i}.js`),
      `import 'pkg-${i}'\n${'a'.repeat(i * 10)}`,
      'utf8',
    )
  }

  const logger = getDefaultLogger()
  const infoCalls: string[] = []
  t.mock.method(logger, 'info', (...args: unknown[]) => {
    infoCalls.push(args.map(String).join(' '))
    return logger
  })

  const exitCode = await main(['--repo', repo])
  assert.equal(exitCode, 0)
  assert.equal(infoCalls.length, 8)
  assert.ok(infoCalls[0]!.includes('across 6 file(s)'))
  assert.ok(
    infoCalls[1]!.includes(
      'preconditions: dist=true stub-import=false bundle-stub=false',
    ),
  )
  assert.ok(infoCalls[2]!.includes(path.join('dist', 'chunk-6.js')))
  assert.ok(infoCalls[6]!.includes(path.join('dist', 'chunk-2.js')))
  assert.ok(!infoCalls.some(line => line.includes('chunk-1.js')))
  assert.equal(infoCalls[7], 'import specifiers surveyed: 6')
})

test('main logs failure and returns 1 when measurement throws', async t => {
  const brokenRepo = createTempRepo(t)
  // Creating rolldown.config.mts as a directory forces readFileSync to throw EISDIR.
  mkdirSync(path.join(brokenRepo, '.config', 'repo', 'rolldown.config.mts'), {
    recursive: true,
  })

  const logger = getDefaultLogger()
  const failCalls: string[] = []
  t.mock.method(logger, 'fail', (...args: unknown[]) => {
    failCalls.push(args.map(String).join(' '))
    return logger
  })

  const exitCode = await main(['--repo', brokenRepo])
  assert.equal(exitCode, 1)
  assert.equal(failCalls.length, 1)
  assert.ok(failCalls[0]!.startsWith('measure-bundle failed: '))
})

test('CLI entrypoint handles --describe, --help, --repo --json, and error exit codes', t => {
  const repo = createTempRepo(t)
  mkdirSync(path.join(repo, 'dist'), { recursive: true })
  writeFileSync(
    path.join(repo, 'dist', 'entry.js'),
    "require('cli-pkg/sub')\n",
    'utf8',
  )

  const describeOut = execFileSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.ok(describeOut.includes('measures dist bundle size'))

  const helpOut = execFileSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.ok(helpOut.includes('Usage: node'))

  const jsonOut = execFileSync(
    process.execPath,
    [SCRIPT_PATH, '--repo', repo, '--json'],
    { encoding: 'utf8' },
  )
  const parsed = JSON.parse(jsonOut)
  assert.deepEqual(parsed.rawDistImportSurvey, ['cli-pkg/sub'])

  const brokenRepo = createTempRepo(t)
  mkdirSync(path.join(brokenRepo, '.config', 'repo', 'rolldown.config.mts'), {
    recursive: true,
  })
  const errRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--repo', brokenRepo],
    { encoding: 'utf8' },
  )
  assert.equal(errRun.status, 1)
  assert.ok(errRun.stderr.includes('measure-bundle failed:'))
})
