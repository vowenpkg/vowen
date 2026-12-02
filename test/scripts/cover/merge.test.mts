import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { nativeCoverageFiles } from '../../../scripts/cover/native.mts'
import {
  sourceSnapshot,
  utilitySources,
} from '../../../scripts/quality/source-snapshot.mts'

function checksum(file: string, root: string) {
  return createHash('sha256')
    .update(requireFile(path.join(root, file)))
    .digest('hex')
}

function requireFile(file: string) {
  return readFileSync(file)
}

function coverageFile(filename: string, count: number) {
  return {
    [filename]: {
      path: filename,
      statementMap: {
        0: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } },
      },
      s: { 0: count },
      fnMap: {},
      f: {},
      branchMap: {},
      b: {},
    },
  }
}

function writeJson(filename: string, value: unknown) {
  mkdirSync(path.dirname(filename), { recursive: true })
  writeFileSync(filename, JSON.stringify(value) + '\n')
}

function runMerge(
  root: string,
  args: string[],
  overrides: Record<string, string> = {},
) {
  const origin = path.resolve(new URL('../../../', import.meta.url).pathname)
  return spawnSync(
    process.execPath,
    [path.join(root, 'scripts/cover/merge.mts'), ...args],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        VOWEN_VITEST_DIR:
          process.env.VOWEN_VITEST_DIR ||
          path.join(origin, 'node_modules/vitest'),
        ...overrides,
      },
    },
  )
}

function isolatedRoot(t: test.TestContext) {
  const origin = path.resolve(new URL('../../../', import.meta.url).pathname)
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-merge-coverage-')),
  )
  cpSync(path.join(origin, 'scripts'), path.join(root, 'scripts'), {
    recursive: true,
  })
  mkdirSync(path.join(root, '.vowen/scripts'), { recursive: true })
  writeFileSync(
    path.join(root, '.vowen/scripts/runner.mts'),
    'export function run() { return true }\n',
  )
  mkdirSync(path.join(root, 'src/vowen'), { recursive: true })
  cpSync(
    path.join(origin, 'src/vowen/path.mts'),
    path.join(root, 'src/vowen/path.mts'),
  )
  mkdirSync(path.join(root, 'packages/pasta/src'), { recursive: true })
  cpSync(
    path.join(origin, 'packages/pasta/src/sha256.mts'),
    path.join(root, 'packages/pasta/src/sha256.mts'),
  )
  symlinkSync(
    path.join(origin, 'node_modules'),
    path.join(root, 'node_modules'),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('coverage merger validates source scope and combines passing script runs', t => {
  const root = isolatedRoot(t)
  const audit = path.join(root, 'docs/audit')

  const files = nativeCoverageFiles(root).filter(file =>
    file.startsWith('scripts/'),
  )
  const versions = files.map(file => ({ file, sha256: checksum(file, root) }))
  const filename = path.join(root, 'scripts/testing/with-test-tools.mts')
  const run = {
    nativeExitCode: 0,
    observerExitCode: 0,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  }
  writeJson(path.join(audit, 'native-strict-execution-coverage/run.json'), run)
  writeJson(
    path.join(audit, 'native-strict-execution-coverage/scripts/scope.json'),
    { scope: ['scripts/**/*.{mjs,mts}'] },
  )
  writeJson(
    path.join(
      audit,
      'native-strict-execution-coverage/scripts/source-versions.json',
    ),
    versions,
  )
  writeJson(
    path.join(
      audit,
      'native-strict-execution-coverage/scripts/coverage-final.json',
    ),
    coverageFile(filename, 0),
  )

  const scriptsOnly = path.join(audit, 'native-scripts-execution-coverage')
  writeJson(path.join(scriptsOnly, 'run.json'), run)
  writeJson(path.join(scriptsOnly, 'scripts/scope.json'), {
    scope: ['scripts/**/*.{mjs,mts}'],
  })
  writeJson(path.join(scriptsOnly, 'scripts/source-versions.json'), [
    { file: 'scripts/testing/with-test-tools.mts', sha256: 'stale' },
  ])

  const extra = path.join(audit, 'coverage-runs/scripts/extra')
  writeJson(path.join(extra, 'scope.json'), {
    passed: true,
    run: 'fixture-run',
    suite: 'unit',
    shard: '1',
    scope: ['scripts/**/*.{mjs,mts}'],
    sourceVersions: [
      versions.find(
        item => item.file === 'scripts/testing/with-test-tools.mts',
      ),
    ],
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  })
  writeJson(path.join(extra, 'coverage-final.json'), coverageFile(filename, 1))
  writeFileSync(
    path.join(audit, 'coverage-runs/scripts/README.md'),
    'evidence runs\n',
  )

  const merged = runMerge(root, ['--scripts'])
  assert.equal(merged.status, 0, merged.stderr)
  const result = JSON.parse(merged.stdout.trim())
  assert.deepEqual(result.runs, [
    { suite: 'native', shard: 'all', run: 'current-checkout' },
    { run: 'fixture-run', suite: 'unit', shard: '1' },
  ])
  assert.equal(result.total.lines.pct, 100)
  assert.equal(runMerge(root, ['--scripts', '--check']).status, 0)
  assert.equal(runMerge(root, ['--src', '--scripts']).status, 1)

  const nativeScope = path.join(
    audit,
    'native-strict-execution-coverage/scripts/scope.json',
  )
  const validNativeScope = JSON.parse(readFileSync(nativeScope, 'utf8'))
  writeJson(nativeScope, { scope: ['src/**/*.{mjs,mts}'] })
  assert.match(
    runMerge(root, ['--scripts']).stderr,
    /Native coverage scope is invalid/,
  )
  writeJson(nativeScope, validNativeScope)

  const nativeCoverage = path.join(
    audit,
    'native-strict-execution-coverage/scripts/coverage-final.json',
  )
  const validNativeCoverage = JSON.parse(readFileSync(nativeCoverage, 'utf8'))
  const extraCoverage = path.join(extra, 'coverage-final.json')
  const validExtraCoverage = JSON.parse(readFileSync(extraCoverage, 'utf8'))
  writeJson(nativeCoverage, coverageFile(filename, 0))
  writeJson(extraCoverage, coverageFile(filename, 0))
  assert.equal(runMerge(root, ['--scripts', '--check']).status, 1)
  writeJson(nativeCoverage, validNativeCoverage)
  writeJson(extraCoverage, validExtraCoverage)

  const nativeRun = path.join(
    audit,
    'native-strict-execution-coverage/run.json',
  )
  writeJson(nativeRun, { ...run, observerExitCode: 1 })
  assert.match(runMerge(root, ['--scripts']).stderr, /suites must both pass/)
  writeJson(nativeRun, run)

  const extraScope = path.join(extra, 'scope.json')
  const validScope = JSON.parse(readFileSync(extraScope, 'utf8'))
  writeJson(extraScope, { ...validScope, scope: ['src/**/*.mjs'] })
  assert.match(runMerge(root, ['--scripts']).stderr, /Incomplete coverage run/)
  writeJson(extraScope, validScope)

  const duplicate = path.join(audit, 'coverage-runs/scripts/duplicate')
  writeJson(path.join(duplicate, 'scope.json'), validScope)
  writeJson(
    path.join(duplicate, 'coverage-final.json'),
    coverageFile(filename, 1),
  )
  assert.match(runMerge(root, ['--scripts']).stderr, /Duplicate coverage run/)
  rmSync(duplicate, { recursive: true, force: true })

  writeJson(extraScope, { ...validScope, sourceVersions: [] })
  assert.match(runMerge(root, ['--scripts']).stderr, /crosses source scope/)
  writeJson(extraScope, validScope)
  writeJson(path.join(extra, 'coverage-final.json'), {})
  assert.match(runMerge(root, ['--scripts']).stderr, /contains no files/)
  writeJson(
    path.join(extra, 'coverage-final.json'),
    coverageFile(path.join(root, 'src/vowen/cli.mts'), 1),
  )
  assert.match(runMerge(root, ['--scripts']).stderr, /out-of-scope file/)
  const original = readFileSync(filename)
  try {
    writeFileSync(
      filename,
      Buffer.concat([original, Buffer.from('\n// changed\n')]),
    )
    assert.match(
      runMerge(root, ['--scripts']).stderr,
      /source snapshot is stale/,
    )
  } finally {
    writeFileSync(filename, original)
  }
})

test('coverage merger retains the established utility report and validates its tool setup', t => {
  const root = isolatedRoot(t)
  const audit = path.join(root, 'docs/audit')
  const files = utilitySources(root)
  const snapshot = sourceSnapshot(root, files)
  for (const directory of [
    'strict-execution-coverage',
    'extra-strict-execution-coverage',
  ]) {
    writeJson(path.join(audit, directory, 'source-snapshot.json'), snapshot)
    writeJson(
      path.join(audit, directory, 'coverage-final.json'),
      coverageFile(path.join(root, files[0]), 1),
    )
  }
  const result = runMerge(root, [])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout.trim()).total.lines.pct, 100)

  const missingTool = runMerge(root, ['--scripts'], { VOWEN_VITEST_DIR: '' })
  assert.equal(missingTool.status, 1)
  assert.match(missingTool.stderr, /Set VOWEN_VITEST_DIR/)
})

test('coverage merger rejects failed or out-of-scope extra run evidence', t => {
  const root = isolatedRoot(t)
  const audit = path.join(root, 'docs/audit')
  const files = nativeCoverageFiles(root).filter(file =>
    file.startsWith('scripts/'),
  )
  const versions = files.map(file => ({ file, sha256: checksum(file, root) }))
  writeJson(path.join(audit, 'native-strict-execution-coverage/run.json'), {
    nativeExitCode: 0,
    observerExitCode: 0,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  })
  writeJson(
    path.join(audit, 'native-strict-execution-coverage/scripts/scope.json'),
    {
      scope: ['scripts/**/*.{mjs,mts}'],
    },
  )
  writeJson(
    path.join(
      audit,
      'native-strict-execution-coverage/scripts/source-versions.json',
    ),
    versions,
  )
  writeJson(
    path.join(
      audit,
      'native-strict-execution-coverage/scripts/coverage-final.json',
    ),
    {},
  )
  writeJson(path.join(audit, 'coverage-runs/scripts/invalid/scope.json'), {
    passed: false,
    run: 'failed-run',
    suite: 'unit',
    shard: '1',
    scope: ['scripts/**/*.{mjs,mts}'],
    sourceVersions: [versions[0]],
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  })
  const result = runMerge(root, ['--scripts'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Incomplete coverage run/)
})

test('coverage merger prefers fresh src-only evidence and falls back when stale', t => {
  const root = isolatedRoot(t)
  const audit = path.join(root, 'docs/audit')
  const source = 'src/example.mjs'
  const filename = path.join(root, source)
  mkdirSync(path.dirname(filename), { recursive: true })
  writeFileSync(filename, 'export const value = 42\n')
  const sourceVersions = nativeCoverageFiles(root)
    .filter(file => file.startsWith('src/'))
    .map(file => ({ file, sha256: checksum(file, root) }))
  const run = {
    nativeExitCode: 0,
    observerExitCode: 0,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  }
  const strict = path.join(audit, 'native-strict-execution-coverage')
  writeJson(path.join(strict, 'run.json'), run)
  writeJson(path.join(strict, 'src/scope.json'), {
    scope: ['src/**/*.{mjs,mts}'],
  })
  writeJson(path.join(strict, 'src/source-versions.json'), sourceVersions)
  writeJson(
    path.join(strict, 'src/coverage-final.json'),
    coverageFile(filename, 0),
  )

  const scoped = path.join(audit, 'native-src-execution-coverage')
  writeJson(path.join(scoped, 'run.json'), run)
  writeJson(path.join(scoped, 'src/scope.json'), {
    scope: ['src/**/*.{mjs,mts}'],
  })
  writeJson(path.join(scoped, 'src/source-versions.json'), sourceVersions)
  writeJson(
    path.join(scoped, 'src/coverage-final.json'),
    coverageFile(filename, 1),
  )

  const fresh = runMerge(root, ['--src'])
  assert.equal(fresh.status, 0, fresh.stderr)
  assert.equal(JSON.parse(fresh.stdout).total.lines.pct, 100)

  writeJson(
    path.join(scoped, 'src/source-versions.json'),
    sourceVersions.map(entry =>
      entry.file === source ? { ...entry, sha256: 'stale' } : entry,
    ),
  )
  const fallback = runMerge(root, ['--src'])
  assert.equal(fallback.status, 0, fallback.stderr)
  assert.equal(JSON.parse(fallback.stdout).total.lines.pct, 0)
})

test('coverage merger surfaces stale scoped evidence when no strict fallback exists', t => {
  const root = isolatedRoot(t)
  const audit = path.join(root, 'docs/audit')
  const filename = path.join(root, 'src/example.mjs')
  mkdirSync(path.dirname(filename), { recursive: true })
  writeFileSync(filename, 'export const value = 42\n')
  writeJson(path.join(audit, 'native-src-execution-coverage/run.json'), {
    nativeExitCode: 0,
    observerExitCode: 0,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  })
  writeJson(path.join(audit, 'native-src-execution-coverage/src/scope.json'), {
    scope: ['src/**/*.{mjs,mts}'],
  })
  writeJson(
    path.join(audit, 'native-src-execution-coverage/src/source-versions.json'),
    [{ file: 'src/example.mjs', sha256: 'stale' }],
  )
  writeJson(
    path.join(audit, 'native-src-execution-coverage/src/coverage-final.json'),
    coverageFile(filename, 1),
  )

  const result = runMerge(root, ['--src'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Coverage source snapshot is stale/)
})

test('coverage merger keeps Vowen runtime scripts in a separate report', t => {
  const root = isolatedRoot(t)
  const audit = path.join(root, 'docs/audit')
  const prefix = '.vowen/scripts'
  const files = nativeCoverageFiles(root).filter(file =>
    file.startsWith(prefix + '/'),
  )
  const versions = files.map(file => ({ file, sha256: checksum(file, root) }))
  const filename = path.join(root, '.vowen/scripts/runner.mts')
  writeJson(path.join(audit, 'native-strict-execution-coverage/run.json'), {
    nativeExitCode: 0,
    observerExitCode: 0,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  })
  writeJson(
    path.join(audit, `native-strict-execution-coverage/${prefix}/scope.json`),
    { scope: [`${prefix}/**/*.{mjs,mts}`] },
  )
  writeJson(
    path.join(
      audit,
      `native-strict-execution-coverage/${prefix}/source-versions.json`,
    ),
    versions,
  )
  writeJson(
    path.join(
      audit,
      `native-strict-execution-coverage/${prefix}/coverage-final.json`,
    ),
    coverageFile(filename, 1),
  )

  const merged = runMerge(root, ['--dotvowen'])
  assert.equal(merged.status, 0, merged.stderr)
  const result = JSON.parse(merged.stdout.trim())
  assert.deepEqual(result.scope, [`${prefix}/**/*.mts`])
  assert.equal(result.total.lines.pct, 100)
  assert.ok(
    readFileSync(
      path.join(
        root,
        'docs/audit/combined-dotvowen-scripts-execution-coverage/scope.json',
      ),
      'utf8',
    ).includes(prefix),
  )
  assert.equal(runMerge(root, ['--dotvowen', '--check']).status, 0)
})
