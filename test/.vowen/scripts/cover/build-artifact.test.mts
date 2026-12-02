import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  createCoverageBuildArtifact,
  restoreCoverageBuildArtifact,
} from '../../../../.vowen/scripts/cover/build-artifact.mts'
import type { CoverageBuildArtifactManifest } from '../../../../.vowen/scripts/cover/build-artifact.mts'

function writeRepoFile(
  root: string,
  rel: string,
  content: string | Buffer = '',
  mode?: number,
): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content)
  if (mode !== undefined) {
    chmodSync(abs, mode)
  }
  return abs
}

function writeCoverageArtifactsConfig(
  root: string,
  coverageArtifacts: unknown,
): void {
  const payload =
    coverageArtifacts === undefined
      ? { build: {} }
      : { build: { coverageArtifacts } }
  writeRepoFile(
    root,
    '.config/repo/vowen.json',
    `${JSON.stringify(payload, null, 2)}\n`,
  )
}

function runGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
  return result.stdout.trim()
}

function initGitRepo(root: string): string {
  runGit(root, ['init'])
  runGit(root, ['config', 'user.email', 'test@example.com'])
  runGit(root, ['config', 'user.name', 'Test User'])
  runGit(root, ['config', 'commit.gpgsign', 'false'])
  writeRepoFile(root, '.gitignore', 'dist/\n*.tmp\n')
  runGit(root, ['add', '.gitignore'])
  runGit(root, ['commit', '-m', 'init'])
  return runGit(root, ['rev-parse', 'HEAD'])
}

function withWorkflowEnv(
  t: test.TestContext,
  overrides: { runId?: string | undefined; runAttempt?: string | undefined },
): void {
  const prevRunId = process.env['GITHUB_RUN_ID']
  const prevRunAttempt = process.env['GITHUB_RUN_ATTEMPT']
  if (overrides.runId === undefined) {
    delete process.env['GITHUB_RUN_ID']
  } else {
    process.env['GITHUB_RUN_ID'] = overrides.runId
  }
  if (overrides.runAttempt === undefined) {
    delete process.env['GITHUB_RUN_ATTEMPT']
  } else {
    process.env['GITHUB_RUN_ATTEMPT'] = overrides.runAttempt
  }
  t.after(() => {
    if (prevRunId === undefined) {
      delete process.env['GITHUB_RUN_ID']
    } else {
      process.env['GITHUB_RUN_ID'] = prevRunId
    }
    if (prevRunAttempt === undefined) {
      delete process.env['GITHUB_RUN_ATTEMPT']
    } else {
      process.env['GITHUB_RUN_ATTEMPT'] = prevRunAttempt
    }
  })
}

function mockProcessProp<K extends 'arch' | 'platform' | 'version'>(
  t: test.TestContext,
  key: K,
  value: NodeJS.Process[K],
): void {
  const original = Object.getOwnPropertyDescriptor(process, key)
  Object.defineProperty(process, key, {
    configurable: true,
    value,
  })
  t.after(() => {
    if (original) {
      Object.defineProperty(process, key, original)
    }
  })
}

function createTempFixture(t: test.TestContext, prefix: string) {
  const base = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'repo')
  const artifact = path.join(base, 'artifact')
  mkdirSync(root, { recursive: true })
  return { base, root, artifact }
}

test('returns false when config file or coverageArtifacts setting is absent', t => {
  const { root, artifact } = createTempFixture(t, 'vowen-build-art-none-')

  assert.equal(createCoverageBuildArtifact(root, artifact), false)
  assert.equal(restoreCoverageBuildArtifact(root, artifact), false)

  writeCoverageArtifactsConfig(root, undefined)
  assert.equal(createCoverageBuildArtifact(root, artifact), false)
  assert.equal(restoreCoverageBuildArtifact(root, artifact), false)
})

test('rejects invalid coverageArtifacts config values and unsafe relative paths', t => {
  const { root, artifact } = createTempFixture(t, 'vowen-build-art-cfg-')

  for (const invalid of [[], 'dist', [123], ['dist', 42]]) {
    writeCoverageArtifactsConfig(root, invalid)
    assert.throws(
      () => createCoverageBuildArtifact(root, artifact),
      /Coverage build artifact paths must be a non-empty string array\./,
    )
  }

  for (const unsafe of [
    '',
    '/abs/path',
    'win\\path',
    '../escape',
    'a/../b',
    '.git/config',
    'sub/.git',
  ]) {
    writeCoverageArtifactsConfig(root, [unsafe])
    assert.throws(
      () => createCoverageBuildArtifact(root, artifact),
      /Coverage build artifact path is unsafe:/,
    )
  }
})

test('createCoverageBuildArtifact and restoreCoverageBuildArtifact round-trip files and permissions', t => {
  const { root, artifact } = createTempFixture(t, 'vowen-build-art-ok-')
  const sha = initGitRepo(root)
  withWorkflowEnv(t, { runId: '123456', runAttempt: '2' })

  writeCoverageArtifactsConfig(root, ['dist', 'standalone.bin'])
  writeRepoFile(root, 'dist/index.mjs', 'export const ok = true\n', 0o644)
  writeRepoFile(root, 'dist/nested/cli.mjs', '#!/usr/bin/env node\n', 0o755)
  writeRepoFile(root, 'standalone.bin', Buffer.from([1, 2, 3, 4]), 0o750)

  assert.equal(createCoverageBuildArtifact(root, artifact), true)

  const manifest = JSON.parse(
    readFileSync(path.join(artifact, 'manifest.json'), 'utf8'),
  ) as CoverageBuildArtifactManifest
  assert.equal(manifest.version, 1)
  assert.equal(manifest.sourceSha, sha)
  assert.equal(manifest.platform, process.platform)
  assert.equal(manifest.arch, process.arch)
  assert.equal(manifest.node, process.version)
  assert.equal(manifest.runId, '123456')
  assert.equal(manifest.runAttempt, '2')
  assert.deepEqual(
    manifest.files.map(entry => entry.path).toSorted(),
    ['dist/index.mjs', 'dist/nested/cli.mjs', 'standalone.bin'].toSorted(),
  )

  rmSync(path.join(root, 'dist'), { recursive: true, force: true })
  writeRepoFile(root, 'standalone.bin', 'stale')

  assert.equal(restoreCoverageBuildArtifact(root, artifact), true)
  assert.equal(
    readFileSync(path.join(root, 'dist/index.mjs'), 'utf8'),
    'export const ok = true\n',
  )
  assert.equal(
    readFileSync(path.join(root, 'dist/nested/cli.mjs'), 'utf8'),
    '#!/usr/bin/env node\n',
  )
  assert.deepEqual(
    readFileSync(path.join(root, 'standalone.bin')),
    Buffer.from([1, 2, 3, 4]),
  )
  assert.equal(
    statSync(path.join(root, 'dist/nested/cli.mjs')).mode & 0o777,
    0o755,
  )
  assert.equal(statSync(path.join(root, 'standalone.bin')).mode & 0o777, 0o750)
})

test('fails when source git revision or workflow bindings are unavailable', t => {
  const { root, artifact } = createTempFixture(t, 'vowen-build-art-env-')
  withWorkflowEnv(t, { runId: undefined, runAttempt: undefined })

  writeCoverageArtifactsConfig(root, ['dist'])
  writeRepoFile(root, 'dist/a.js', 'a')

  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact source revision is unavailable\./,
  )
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact source revision is unavailable\./,
  )

  initGitRepo(root)
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact workflow binding is unavailable: GITHUB_RUN_ID\./,
  )

  withWorkflowEnv(t, { runId: 'abc', runAttempt: '1' })
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact workflow binding is unavailable: GITHUB_RUN_ID\./,
  )

  withWorkflowEnv(t, { runId: '100', runAttempt: 'bad' })
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact workflow binding is unavailable: GITHUB_RUN_ATTEMPT\./,
  )
})

test('rejects missing paths, symlinks, non-regular files, and overlapping roots', t => {
  const { base, root, artifact } = createTempFixture(t, 'vowen-build-art-fs-')
  initGitRepo(root)
  withWorkflowEnv(t, { runId: '1', runAttempt: '1' })

  writeCoverageArtifactsConfig(root, ['dist/missing.js'])
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact is missing: dist\/missing\.js\./,
  )

  const linkRoot = path.join(base, 'root-symlink')
  symlinkSync(root, linkRoot)
  writeCoverageArtifactsConfig(root, ['dist/file.js'])
  writeRepoFile(root, 'dist/file.js', 'x')
  assert.throws(
    () => createCoverageBuildArtifact(linkRoot, artifact),
    /Coverage build artifact root contains a symlink:/,
  )

  const realTarget = writeRepoFile(root, 'real.txt', 'hello')
  mkdirSync(path.join(root, 'dist/sub'), { recursive: true })
  symlinkSync(path.join(root, 'dist/sub'), path.join(root, 'dist/linkdir'))
  writeRepoFile(root, 'dist/sub/inner.txt', 'inner')
  writeCoverageArtifactsConfig(root, ['dist/linkdir/inner.txt'])
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact path contains a symlink: dist\/linkdir\/inner\.txt\./,
  )

  symlinkSync(realTarget, path.join(root, 'dist/entry-link'))
  writeCoverageArtifactsConfig(root, ['dist/entry-link'])
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact contains a symlink: dist\/entry-link\./,
  )
  rmSync(path.join(root, 'dist/entry-link'))

  writeCoverageArtifactsConfig(root, ['dist'])
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact contains a symlink: dist\/linkdir\./,
  )

  rmSync(path.join(root, 'dist/linkdir'))

  const fifoPath = path.join(root, 'dist/pipe')
  const mkfifo = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' })
  if (mkfifo.status === 0) {
    writeCoverageArtifactsConfig(root, ['dist/pipe'])
    assert.throws(
      () => createCoverageBuildArtifact(root, artifact),
      /Coverage build artifact root is not a file or directory: dist\/pipe\./,
    )
    rmSync(fifoPath)
  }

  writeCoverageArtifactsConfig(root, ['dist', 'dist/file.js'])
  assert.throws(
    () => createCoverageBuildArtifact(root, artifact),
    /Coverage build artifact paths overlap\./,
  )

  writeCoverageArtifactsConfig(root, ['dist'])
  assert.equal(createCoverageBuildArtifact(root, artifact), true)
  writeCoverageArtifactsConfig(root, ['dist', 'dist/file.js'])
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact paths overlap\./,
  )
})

test('restoreCoverageBuildArtifact validates manifest schema, entries, mismatches, and target safety', t => {
  const { root, artifact } = createTempFixture(t, 'vowen-build-art-restore-')
  const sha = initGitRepo(root)
  withWorkflowEnv(t, { runId: '77', runAttempt: '3' })

  writeCoverageArtifactsConfig(root, ['dist'])
  writeRepoFile(root, 'dist/app.js', 'console.log(1)\n', 0o644)
  assert.equal(createCoverageBuildArtifact(root, artifact), true)
  rmSync(path.join(root, 'dist'), { recursive: true, force: true })

  const manifestPath = path.join(artifact, 'manifest.json')
  const validManifest = JSON.parse(
    readFileSync(manifestPath, 'utf8'),
  ) as CoverageBuildArtifactManifest

  const writeManifest = (data: unknown) => {
    writeFileSync(manifestPath, JSON.stringify(data))
  }

  // Malformed top-level manifest cases
  for (const badManifest of [
    { ...validManifest, version: 2 },
    { ...validManifest, sourceSha: 'not-a-sha' },
    { ...validManifest, platform: 123 },
    { ...validManifest, arch: null },
    { ...validManifest, node: 42 },
    { ...validManifest, files: [] },
  ]) {
    writeManifest(badManifest)
    assert.throws(
      () => restoreCoverageBuildArtifact(root, artifact),
      /Coverage build artifact manifest is malformed\./,
    )
  }

  // Malformed workflow binding cases
  for (const badWorkflow of [
    { ...validManifest, runId: undefined },
    { ...validManifest, runAttempt: undefined },
    { ...validManifest, runId: 'x', runAttempt: '1' },
    { ...validManifest, runId: '1', runAttempt: 'x' },
  ]) {
    writeManifest(badWorkflow)
    assert.throws(
      () => restoreCoverageBuildArtifact(root, artifact),
      /Coverage build artifact workflow binding is malformed\./,
    )
  }

  // Invalid file entries
  const validEntry = validManifest.files[0]!
  for (const badEntry of [
    null,
    { ...validEntry, path: 123 },
    { ...validEntry, sha256: 'short' },
    { ...validEntry, size: -1 },
    { ...validEntry, size: 1.5 },
    { ...validEntry, mode: -1 },
    { ...validEntry, mode: 0o1_0000 },
  ]) {
    writeManifest({ ...validManifest, files: [badEntry] })
    assert.throws(
      () => restoreCoverageBuildArtifact(root, artifact),
      /Coverage build artifact manifest contains an invalid file entry\./,
    )
  }

  writeManifest({
    ...validManifest,
    files: [{ ...validEntry, path: '../escape.js' }],
  })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact path is unsafe:/,
  )

  // Source revision mismatch
  writeManifest({
    ...validManifest,
    sourceSha: sha === '0'.repeat(40) ? '1'.repeat(40) : '0'.repeat(40),
  })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact source revision mismatch\./,
  )

  // Platform and arch mismatch
  writeManifest(validManifest)
  mockProcessProp(
    t,
    'platform',
    process.platform === 'linux' ? 'darwin' : 'linux',
  )
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact platform mismatch\./,
  )
  mockProcessProp(t, 'platform', validManifest.platform)
  mockProcessProp(t, 'arch', process.arch === 'x64' ? 'arm64' : 'x64')
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact platform mismatch\./,
  )
  mockProcessProp(t, 'arch', validManifest.arch)

  // Inventory mismatch: duplicate entry, wrong path, and trailing-slash configured root
  writeManifest({
    ...validManifest,
    files: [validEntry, validEntry],
  })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact inventory does not match member configuration\./,
  )

  writeManifest({
    ...validManifest,
    files: [{ ...validEntry, path: 'dist/other.js' }],
  })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact inventory does not match member configuration\./,
  )

  writeManifest(validManifest)
  writeCoverageArtifactsConfig(root, ['dist/'])
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact inventory does not match member configuration\./,
  )
  writeCoverageArtifactsConfig(root, ['dist'])

  // Runtime binding mismatches
  withWorkflowEnv(t, { runId: '999', runAttempt: '3' })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact runtime binding mismatch\./,
  )
  withWorkflowEnv(t, { runId: '77', runAttempt: '9' })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact runtime binding mismatch\./,
  )
  withWorkflowEnv(t, { runId: '77', runAttempt: '3' })
  mockProcessProp(t, 'version', 'v0.0.0-mismatch')
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact runtime binding mismatch\./,
  )
  mockProcessProp(t, 'version', validManifest.node)

  // Size mismatch in artifact file
  const artifactFile = path.join(artifact, 'dist/app.js')
  writeFileSync(artifactFile, 'console.log(123)\n')
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact file is missing or changed: dist\/app\.js\./,
  )

  // Hash mismatch (same length, different content)
  writeFileSync(artifactFile, 'console.log(2)\n')
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact hash mismatch: dist\/app\.js\./,
  )

  // Restore valid artifact file contents
  writeFileSync(artifactFile, 'console.log(1)\n')

  // Target in root is a directory, not a regular file
  mkdirSync(path.join(root, 'dist/app.js'), { recursive: true })
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact target is not a regular file: dist\/app\.js\./,
  )
  rmSync(path.join(root, 'dist/app.js'), { recursive: true, force: true })

  // Target in root is tracked by git (stage without committing so HEAD stays equal)
  writeRepoFile(root, 'dist/app.js', 'tracked')
  runGit(root, ['add', '-f', 'dist/app.js'])
  assert.throws(
    () => restoreCoverageBuildArtifact(root, artifact),
    /Coverage build artifact cannot overwrite a tracked file: dist\/app\.js\./,
  )
})

test('covers fileEntry non-file race and git ls-files unexpected exit status via registerHooks', t => {
  const { base, root, artifact } = createTempFixture(
    t,
    'vowen-build-art-hooks-',
  )
  const sha = initGitRepo(root)
  const moduleUrl = pathToFileURL(
    path.resolve('.vowen/scripts/cover/build-artifact.mts'),
  ).href
  const hookScript = path.join(base, 'hooks.mjs')
  const driverScript = path.join(base, 'driver.mjs')

  writeCoverageArtifactsConfig(root, ['dist'])
  writeRepoFile(root, 'dist/item.js', 'x')

  writeFileSync(
    hookScript,
    `
import { registerHooks } from 'node:module'
import * as realFs from 'node:fs'

let lstatCalls = 0
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { lstatSync as realLstat } from 'node:fs';
          export * from 'node:fs';
          let calls = 0;
          export function lstatSync(p, opts) {
            if (globalThis.__MOCK_MODE__ === 'fileEntry' && String(p).endsWith('item.js')) {
              calls += 1;
              if (calls === 2) {
                return undefined;
              }
            }
            return realLstat(p, opts);
          }
        \`,
      }
    }
    if (url === 'mock:git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function gitSync(args) {
            if (args[0] === 'rev-parse') {
              return { status: 0, stdout: ${JSON.stringify(sha)}, stderr: '' };
            }
            return { status: 2, stdout: '', stderr: 'unexpected git error' };
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(moduleUrl)}) {
      if (specifier === 'node:fs') {
        return { url: 'mock:fs', shortCircuit: true }
      }
      if (specifier === '../git/exec.mts') {
        return { url: 'mock:git', shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  writeFileSync(
    driverScript,
    `
import assert from 'node:assert/strict'
import { createCoverageBuildArtifact, restoreCoverageBuildArtifact } from ${JSON.stringify(moduleUrl)}

const root = ${JSON.stringify(root)}
const artifact = ${JSON.stringify(artifact)}

globalThis.__MOCK_MODE__ = 'normal'
assert.equal(createCoverageBuildArtifact(root, artifact), true)

globalThis.__MOCK_MODE__ = 'fileEntry'
assert.throws(
  () => createCoverageBuildArtifact(root, artifact + '-2'),
  /Coverage build artifact is not a regular file: dist\\/item\\.js\\./,
)

globalThis.__MOCK_MODE__ = 'normal'
assert.throws(
  () => restoreCoverageBuildArtifact(root, artifact),
  /Coverage build artifact tracked-file check failed: dist\\/item\\.js\\./,
)
`,
  )

  const res = spawnSync(
    process.execPath,
    ['--import', hookScript, driverScript],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_RUN_ID: '10',
        GITHUB_RUN_ATTEMPT: '1',
      },
    },
  )
  assert.equal(
    res.status,
    0,
    `subprocess failed:\n${res.stdout}\n${res.stderr}`,
  )
})
