import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  checkCrossRowConsistency,
  checkFeatureParity,
  checkFileFork,
  checkLangParity,
  checkSpecConformance,
  checkVersionPin,
  duplicateRowIdError,
  inspectVersionPinCheckout,
  langParityPortErrors,
  recordUpstreamDriftSincePin,
  resolveOriginDriftRef,
  shallowVersionPinDrift,
  sparseConeMissingError,
  unknownUpstreamAliasError,
  versionPinShaMismatchMessage,
} from '../../../../.vowen/scripts/lockstep/checks.mts'
import type {
  FeatureParityRow,
  FileForkRow,
  LangParityRow,
  SpecConformanceRow,
  VersionPinRow,
} from '../../../../.vowen/scripts/lockstep/schema.mts'
import type {
  Manifest,
  VersionPinReport,
} from '../../../../.vowen/scripts/lockstep/types.mts'

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function makeTempDir(t: test.TestContext, prefix = 'vowen-lockstep-checks-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const GIT_TEST_ENV = {
  ...process.env,
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_AUTHOR_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: GIT_TEST_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function initRepo(dir: string, branch = 'main'): void {
  mkdirSync(dir, { recursive: true })
  runGit(dir, ['init', '-b', branch])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
  runGit(dir, ['config', 'tag.gpgsign', 'false'])
}

function commitFile(
  dir: string,
  relPath: string,
  content: string,
  message: string,
): string {
  const fullPath = path.join(dir, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
  runGit(dir, ['add', relPath])
  runGit(dir, ['commit', '-m', message])
  return runGit(dir, ['rev-parse', 'HEAD'])
}

function writeGitmodules(
  rootDir: string,
  entries: Array<{ name: string; path: string; ref?: string | undefined }>,
): void {
  const lines: string[] = []
  for (const entry of entries) {
    lines.push(`[submodule "${entry.name}"]`)
    lines.push(`\tpath = ${entry.path}`)
    lines.push(`\turl = https://github.com/example/${entry.name}.git`)
    if (entry.ref) {
      lines.push(`\tref = ${entry.ref}`)
    }
  }
  writeFileSync(path.join(rootDir, '.gitmodules'), `${lines.join('\n')}\n`)
}

function makeManifest(overrides?: Partial<Manifest>): Manifest {
  return {
    upstreams: {
      up: {
        repo: 'https://github.com/example/up',
        submodule: 'vendor/up',
      },
    },
    sites: {
      js: { path: 'packages/js', language: 'typescript' },
      rs: { path: 'crates/rs', language: 'rust' },
    },
    rows: [],
    ...overrides,
  }
}

function makeVersionPinReport(
  overrides?: Partial<VersionPinReport>,
): VersionPinReport {
  return {
    area: 'core',
    drift_count: 0,
    head_sha: SHA_A,
    id: 'pin-up',
    kind: 'version-pin',
    messages: [],
    pinned_sha: SHA_A,
    pinned_tag: 'v1.0.0',
    severity: 'ok',
    upgrade_policy: 'track-latest',
    upstream: 'up',
    ...overrides,
  }
}

/**
 * Install a fake `git` binary in a temp dir prepended to `PATH` so git error
 * paths and remote responses can be tested deterministically without network.
 */
function withFakeGit(
  t: test.TestContext,
  dir: string,
  scriptBody: string,
): void {
  const binDir = path.join(dir, 'fake-bin')
  mkdirSync(binDir, { recursive: true })
  const helperPath = path.join(binDir, 'fake-git.mjs')
  writeFileSync(helperPath, scriptBody, 'utf8')
  const gitWrapper = path.join(binDir, 'git')
  writeFileSync(
    gitWrapper,
    `#!/bin/sh\nexec "${process.execPath}" "${helperPath}" "$@"\n`,
    'utf8',
  )
  chmodSync(gitWrapper, 0o755)
  const prevPath = process.env['PATH']
  process.env['PATH'] = `${binDir}${path.delimiter}${prevPath ?? ''}`
  t.after(() => {
    if (prevPath === undefined) {
      delete process.env['PATH']
    } else {
      process.env['PATH'] = prevPath
    }
  })
}

test('checkFileFork reports unknown upstream, missing files, unreachable sha, ok, and drift', t => {
  const rootDir = makeTempDir(t)
  const manifest = makeManifest()
  const baseRow: FileForkRow = {
    deviations: ['adapted for vowen'],
    forked_at_sha: SHA_A,
    id: 'fork-util',
    kind: 'file-fork',
    local: 'src/util.ts',
    upstream: 'missing-up',
    upstream_path: 'lib/util.ts',
  }

  const unknownRes = checkFileFork(baseRow, manifest, 'core', rootDir)
  assert.equal(unknownRes.severity, 'error')
  assert.match(unknownRes.messages[0]!, /unknown upstream alias 'missing-up'/)

  const subDir = path.join(rootDir, 'vendor/up')
  initRepo(subDir)
  const firstSha = commitFile(subDir, 'lib/util.ts', 'v1\n', 'initial util')

  const missingAll = checkFileFork(
    { ...baseRow, upstream: 'up', forked_at_sha: SHA_B },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(missingAll.severity, 'error')
  assert.equal(missingAll.messages.length, 2)
  assert.match(missingAll.messages[0]!, /local file missing: src\/util\.ts/)
  assert.match(missingAll.messages[1]!, /forked_at_sha unreachable/)

  const missingUpstreamFile = checkFileFork(
    {
      ...baseRow,
      forked_at_sha: firstSha,
      upstream: 'up',
      upstream_path: 'lib/nope.ts',
    },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(missingUpstreamFile.severity, 'error')
  assert.ok(
    missingUpstreamFile.messages.some(m => m.includes('upstream file missing')),
  )

  mkdirSync(path.join(rootDir, 'src'), { recursive: true })
  writeFileSync(path.join(rootDir, 'src/util.ts'), 'local\n', 'utf8')

  const cleanRes = checkFileFork(
    { ...baseRow, forked_at_sha: firstSha, upstream: 'up' },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(cleanRes.severity, 'ok')
  assert.deepEqual(cleanRes.drift, [])
  assert.deepEqual(cleanRes.messages, [])

  commitFile(subDir, 'lib/other.ts', 'unrelated\n', 'touch other file')
  const stillClean = checkFileFork(
    { ...baseRow, forked_at_sha: firstSha, upstream: 'up' },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(stillClean.severity, 'ok')
  assert.deepEqual(stillClean.drift, [])

  const driftSha = commitFile(subDir, 'lib/util.ts', 'v2\n', 'fix bug in util')
  const driftRes = checkFileFork(
    { ...baseRow, forked_at_sha: firstSha, upstream: 'up' },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(driftRes.severity, 'drift')
  assert.equal(driftRes.drift.length, 1)
  assert.equal(driftRes.drift[0]?.sha, driftSha)
  assert.equal(driftRes.drift[0]?.summary, 'fix bug in util')
  assert.match(driftRes.messages[0]!, /1 upstream commit\(s\) since fork/)
})

test('versionPinShaMismatchMessage detects stale stored pinned_sha', () => {
  const rowNoSha: VersionPinRow = {
    id: 'pin-up',
    kind: 'version-pin',
    upgrade_policy: 'track-latest',
    upstream: 'up',
  }
  assert.equal(versionPinShaMismatchMessage(rowNoSha, SHA_A), undefined)
  assert.equal(
    versionPinShaMismatchMessage({ ...rowNoSha, pinned_sha: SHA_A }, undefined),
    undefined,
  )
  assert.equal(
    versionPinShaMismatchMessage({ ...rowNoSha, pinned_sha: SHA_A }, SHA_A),
    undefined,
  )
  const mismatch = versionPinShaMismatchMessage(
    { ...rowNoSha, pinned_sha: SHA_A },
    SHA_B,
  )
  assert.match(mismatch ?? '', /disagrees with authoritative \.gitmodules ref/)
})

test('inspectVersionPinCheckout handles missing dir, unreachable sha, annotated tags, mismatch, and git errors', t => {
  const rootDir = makeTempDir(t)
  const subDir = path.join(rootDir, 'vendor/up')

  const missing = inspectVersionPinCheckout('vendor/up', subDir, SHA_A)
  assert.equal(missing.headSha, undefined)
  assert.match(missing.fault ?? '', /submodule not checked out/)

  initRepo(subDir)
  const c1 = commitFile(subDir, 'a.txt', '1\n', 'first')
  runGit(subDir, ['tag', '-a', 'v1.0.0', '-m', 'release 1.0.0'])
  const tagSha = runGit(subDir, ['rev-parse', 'v1.0.0'])
  assert.notEqual(tagSha, c1)

  const unreachable = inspectVersionPinCheckout('vendor/up', subDir, SHA_B)
  assert.equal(unreachable.headSha, undefined)
  assert.match(unreachable.fault ?? '', /pinned_sha unreachable/)

  const annotatedOk = inspectVersionPinCheckout('vendor/up', subDir, tagSha)
  assert.equal(annotatedOk.fault, undefined)
  assert.equal(annotatedOk.headSha, c1)

  const c2 = commitFile(subDir, 'a.txt', '2\n', 'second')
  const mismatch = inspectVersionPinCheckout('vendor/up', subDir, c1)
  assert.equal(mismatch.headSha, c2)
  assert.match(mismatch.fault ?? '', /does not match \.gitmodules ref/)

  const fakeDir = makeTempDir(t, 'vowen-fake-inspect-')
  mkdirSync(path.join(fakeDir, 'sub'), { recursive: true })
  withFakeGit(
    t,
    fakeDir,
    `
const args = process.argv.slice(2);
const subArgs = args[0] === '-C' ? args.slice(2) : args;
const cmd = subArgs[0];
if (cmd === 'cat-file') process.exit(0);
if (cmd === 'rev-parse' && subArgs[1] === 'HEAD') {
  if (process.env.TEST_FAIL_HEAD === '1') {
    process.stderr.write('bad head');
    process.exit(128);
  }
  process.stdout.write('${SHA_A}\\n');
  process.exit(0);
}
if (cmd === 'rev-parse') {
  process.stderr.write('deref failed');
  process.exit(128);
}
process.exit(1);
`,
  )

  process.env['TEST_FAIL_HEAD'] = '1'
  t.after(() => delete process.env['TEST_FAIL_HEAD'])
  const badHead = inspectVersionPinCheckout(
    'sub',
    path.join(fakeDir, 'sub'),
    SHA_A,
  )
  assert.equal(badHead.headSha, undefined)
  assert.equal(badHead.fault, 'could not read submodule HEAD')

  delete process.env['TEST_FAIL_HEAD']
  const derefFallback = inspectVersionPinCheckout(
    'sub',
    path.join(fakeDir, 'sub'),
    SHA_A,
  )
  assert.equal(derefFallback.fault, undefined)
  assert.equal(derefFallback.headSha, SHA_A)
})

test('resolveOriginDriftRef honors HEAD > main > master preference and handles failures', t => {
  const dir = makeTempDir(t)
  withFakeGit(
    t,
    dir,
    `
const mode = process.env.TEST_REFS_MODE;
if (mode === 'throw') {
  process.stderr.write('for-each-ref failed');
  process.exit(128);
}
if (mode === 'all') {
  process.stdout.write('refs/remotes/origin/master\\nrefs/remotes/origin/main\\nrefs/remotes/origin/HEAD\\n');
} else if (mode === 'main') {
  process.stdout.write('refs/remotes/origin/master\\nrefs/remotes/origin/main\\n');
} else if (mode === 'master') {
  process.stdout.write('refs/remotes/origin/master\\nrefs/remotes/origin/dev\\n');
} else if (mode === 'other') {
  process.stdout.write('refs/remotes/origin/dev\\n');
}
`,
  )
  t.after(() => delete process.env['TEST_REFS_MODE'])

  process.env['TEST_REFS_MODE'] = 'throw'
  assert.equal(resolveOriginDriftRef(dir), '')

  process.env['TEST_REFS_MODE'] = 'all'
  assert.equal(resolveOriginDriftRef(dir), 'refs/remotes/origin/HEAD')

  process.env['TEST_REFS_MODE'] = 'main'
  assert.equal(resolveOriginDriftRef(dir), 'refs/remotes/origin/main')

  process.env['TEST_REFS_MODE'] = 'master'
  assert.equal(resolveOriginDriftRef(dir), 'refs/remotes/origin/master')

  process.env['TEST_REFS_MODE'] = 'other'
  assert.equal(resolveOriginDriftRef(dir), '')
})

test('recordUpstreamDriftSincePin handles full, sparse, zero, NaN, and throwing rev-list', t => {
  const dir = makeTempDir(t)
  const capturedArgsFile = path.join(dir, 'args.json')
  withFakeGit(
    t,
    dir,
    `
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(capturedArgsFile)}, JSON.stringify(args));
const mode = process.env.TEST_REVLIST_MODE;
if (mode === 'throw') {
  process.stderr.write('bad revision');
  process.exit(128);
}
if (mode === 'zero') process.stdout.write('0\\n');
else if (mode === 'nan') process.stdout.write('not-a-number\\n');
else process.stdout.write('7\\n');
`,
  )
  t.after(() => delete process.env['TEST_REVLIST_MODE'])

  const baseRow: VersionPinRow = {
    id: 'pin-up',
    kind: 'version-pin',
    upgrade_policy: 'track-latest',
    upstream: 'up',
  }

  process.env['TEST_REVLIST_MODE'] = 'throw'
  const rThrow = makeVersionPinReport()
  recordUpstreamDriftSincePin(
    rThrow,
    baseRow,
    dir,
    SHA_A,
    'refs/remotes/origin/main',
  )
  assert.equal(rThrow.severity, 'ok')
  assert.equal(rThrow.drift_count, 0)

  process.env['TEST_REVLIST_MODE'] = 'zero'
  const rZero = makeVersionPinReport()
  recordUpstreamDriftSincePin(
    rZero,
    baseRow,
    dir,
    SHA_A,
    'refs/remotes/origin/main',
  )
  assert.equal(rZero.severity, 'ok')
  assert.equal(rZero.drift_count, 0)

  process.env['TEST_REVLIST_MODE'] = 'nan'
  const rNan = makeVersionPinReport()
  recordUpstreamDriftSincePin(
    rNan,
    baseRow,
    dir,
    SHA_A,
    'refs/remotes/origin/main',
  )
  assert.equal(rNan.severity, 'ok')

  process.env['TEST_REVLIST_MODE'] = 'count'
  const rFullNoTag = makeVersionPinReport({ pinned_tag: undefined })
  recordUpstreamDriftSincePin(
    rFullNoTag,
    baseRow,
    dir,
    SHA_A,
    'refs/remotes/origin/main',
  )
  assert.equal(rFullNoTag.severity, 'drift')
  assert.equal(rFullNoTag.drift_count, 7)
  assert.equal(
    rFullNoTag.messages[0],
    '7 upstream commit(s) since pin on origin/main',
  )

  const rSparse = makeVersionPinReport()
  recordUpstreamDriftSincePin(
    rSparse,
    {
      ...baseRow,
      materialization: 'sparse',
      pinned_tag: 'v1.0.0',
      sparse_cone: ['pkg/a', 'pkg/b'],
    },
    dir,
    SHA_A,
    'refs/remotes/origin/HEAD',
  )
  assert.equal(rSparse.severity, 'drift')
  assert.equal(
    rSparse.messages[0],
    '7 upstream commit(s) since pin (from v1.0.0) on origin/HEAD (sparse: within pkg/a, pkg/b)',
  )

  const rSparseNoCone = makeVersionPinReport()
  recordUpstreamDriftSincePin(
    rSparseNoCone,
    {
      ...baseRow,
      materialization: 'sparse',
    },
    dir,
    SHA_A,
    'refs/remotes/origin/main',
  )
  assert.equal(rSparseNoCone.severity, 'drift')
  assert.equal(
    rSparseNoCone.messages[0],
    '7 upstream commit(s) since pin on origin/main',
  )
})

test('shallowVersionPinDrift covers fetch failure, tag drift, ambiguous/unparseable tags, ls-remote head, and ok', t => {
  const dir = makeTempDir(t)
  const baseRow: VersionPinRow = {
    id: 'pin-up',
    kind: 'version-pin',
    pinned_tag: 'v1.0.0',
    upgrade_policy: 'track-latest',
    upstream: 'up',
  }

  // Default options (tagsFetched = false)
  const notFetched = shallowVersionPinDrift(
    makeVersionPinReport(),
    baseRow,
    SHA_A,
    'vendor/up',
    dir,
  )
  assert.equal(notFetched.severity, 'error')
  assert.match(notFetched.messages[0]!, /tag fetch failed/)

  withFakeGit(
    t,
    dir,
    `
const args = process.argv.slice(2);
const subArgs = args[0] === '-C' ? args.slice(2) : args;
const cmd = subArgs[0];
if (cmd === 'tag') {
  const mode = process.env.TEST_TAGS_MODE;
  if (mode === 'throw') {
    process.stderr.write('tag error');
    process.exit(128);
  }
  if (mode === 'newer') process.stdout.write('v1.0.0\\nv1.2.0\\n');
  else if (mode === 'ambiguous') process.stdout.write('v1.0.0\\npkg-2.0.0\\n');
  else if (mode === 'same') process.stdout.write('v1.0.0\\n');
  else process.stdout.write('');
  process.exit(0);
}
if (cmd === 'ls-remote') {
  const head = process.env.TEST_REMOTE_HEAD;
  if (head === 'fail') {
    process.stderr.write('offline');
    process.exit(128);
  }
  process.stdout.write(head + '\\tHEAD\\n');
  process.exit(0);
}
process.exit(0);
`,
  )
  t.after(() => {
    delete process.env['TEST_TAGS_MODE']
    delete process.env['TEST_REMOTE_HEAD']
  })

  // Newer stable tag with pinned_tag
  process.env['TEST_TAGS_MODE'] = 'newer'
  const newerTag = shallowVersionPinDrift(
    makeVersionPinReport(),
    baseRow,
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(newerTag.severity, 'drift')
  assert.match(
    newerTag.messages[0]!,
    /newer stable tag v1\.2\.0 \(pinned v1\.0\.0\)/,
  )

  // Newer stable tag without pinned_tag (uses effectivePin prefix)
  const newerTagNoPinnedTag = shallowVersionPinDrift(
    makeVersionPinReport({ pinned_tag: undefined }),
    { ...baseRow, pinned_tag: undefined },
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(newerTagNoPinnedTag.severity, 'drift')
  assert.match(
    newerTagNoPinnedTag.messages[0]!,
    new RegExp(
      `newer stable tag v1\\.2\\.0 \\(pinned ${SHA_A.slice(0, 12)}\\)`,
    ),
  )

  // Unparseable pinned_tag -> error
  process.env['TEST_TAGS_MODE'] = 'same'
  const badPinnedTag = shallowVersionPinDrift(
    makeVersionPinReport({ pinned_tag: 'not-semver' }),
    { ...baseRow, pinned_tag: 'not-semver' },
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(badPinnedTag.severity, 'error')
  assert.match(badPinnedTag.messages[0]!, /does not parse/)

  // Ambiguous tag schemes for sha-pinned row -> error
  process.env['TEST_TAGS_MODE'] = 'ambiguous'
  const ambiguous = shallowVersionPinDrift(
    makeVersionPinReport({ pinned_tag: undefined }),
    { ...baseRow, pinned_tag: undefined },
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(ambiguous.severity, 'error')
  assert.match(ambiguous.messages[0]!, /tag schemes/)

  // tag --list throws -> falls through to ls-remote HEAD -> ls-remote fails
  process.env['TEST_TAGS_MODE'] = 'throw'
  process.env['TEST_REMOTE_HEAD'] = 'fail'
  const remoteFail = shallowVersionPinDrift(
    makeVersionPinReport(),
    baseRow,
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(remoteFail.severity, 'error')
  assert.match(remoteFail.messages[0]!, /git ls-remote origin HEAD.*failed/)

  // Remote HEAD moved (with pinned_tag and without pinned_tag)
  process.env['TEST_TAGS_MODE'] = 'same'
  process.env['TEST_REMOTE_HEAD'] = SHA_B
  const headMovedWithTag = shallowVersionPinDrift(
    makeVersionPinReport(),
    baseRow,
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(headMovedWithTag.severity, 'drift')
  assert.match(headMovedWithTag.messages[0]!, /, tag v1\.0\.0\)/)

  const headMovedNoTag = shallowVersionPinDrift(
    makeVersionPinReport({ pinned_tag: undefined }),
    { ...baseRow, pinned_tag: undefined },
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(headMovedNoTag.severity, 'drift')
  assert.doesNotMatch(headMovedNoTag.messages[0]!, /, tag /)

  // Remote HEAD matches effectivePin -> ok
  process.env['TEST_REMOTE_HEAD'] = SHA_A
  const okRes = shallowVersionPinDrift(
    makeVersionPinReport(),
    baseRow,
    SHA_A,
    'vendor/up',
    dir,
    { tagsFetched: true },
  )
  assert.equal(okRes.severity, 'ok')
  assert.deepEqual(okRes.messages, [])
})

test('checkVersionPin covers upstream/pin errors, shallow clones, missing origin ref, and real git drift', t => {
  const rootDir = makeTempDir(t)
  const manifest = makeManifest()
  const baseRow: VersionPinRow = {
    id: 'pin-up',
    kind: 'version-pin',
    upgrade_policy: 'track-latest',
    upstream: 'up',
  }

  // 1. Unknown upstream
  const noUp = checkVersionPin(
    { ...baseRow, upstream: 'missing' },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(noUp.severity, 'error')
  assert.match(noUp.messages[0]!, /unknown upstream alias/)

  // 2. No pinned_sha and no .gitmodules ref
  const noPin = checkVersionPin(baseRow, manifest, 'core', rootDir)
  assert.equal(noPin.severity, 'error')
  assert.match(noPin.messages[0]!, /no pinned_sha and no `ref =`/)

  // 3. Stored pinned_sha disagrees with .gitmodules ref
  writeGitmodules(rootDir, [{ name: 'up', path: 'vendor/up', ref: SHA_B }])
  const mismatch = checkVersionPin(
    { ...baseRow, pinned_sha: SHA_A },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(mismatch.severity, 'error')
  assert.match(mismatch.messages[0]!, /disagrees with authoritative/)

  // 4. Checkout fault (submodule directory missing)
  const missingSub = checkVersionPin(baseRow, manifest, 'core', rootDir)
  assert.equal(missingSub.severity, 'error')
  assert.equal(missingSub.pinned_sha, SHA_B)
  assert.match(missingSub.messages[0]!, /submodule not checked out/)

  // 5. Real full local repo with no origin remote -> drift unknown
  const subDir = path.join(rootDir, 'vendor/up')
  initRepo(subDir)
  const sha1 = commitFile(subDir, 'index.js', '1\n', 'v1')
  writeGitmodules(rootDir, [{ name: 'up', path: 'vendor/up', ref: sha1 }])
  const noDriftRef = checkVersionPin(baseRow, manifest, 'core', rootDir)
  assert.equal(noDriftRef.severity, 'error')
  assert.equal(noDriftRef.head_sha, sha1)
  assert.match(noDriftRef.messages[0]!, /no origin remote ref\/tags fetched/)

  // 6. Real bare remote + local clone (full) -> ok at pin, then drift after upstream commit
  const remoteDir = path.join(rootDir, 'remote.git')
  initRepo(remoteDir, 'main')
  runGit(remoteDir, ['config', 'receive.denyCurrentBranch', 'ignore'])
  const bareDir = path.join(rootDir, 'bare.git')
  execFileSync('git', ['clone', '--bare', remoteDir, bareDir], {
    env: GIT_TEST_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const workOrigin = path.join(rootDir, 'work-origin')
  execFileSync('git', ['clone', bareDir, workOrigin], {
    env: GIT_TEST_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  runGit(workOrigin, ['config', 'user.email', 'test@example.com'])
  runGit(workOrigin, ['config', 'user.name', 'Test User'])
  runGit(workOrigin, ['config', 'commit.gpgsign', 'false'])
  runGit(workOrigin, ['config', 'tag.gpgsign', 'false'])
  runGit(workOrigin, ['checkout', '-b', 'main'])
  const pinSha = commitFile(workOrigin, 'pkg/a.ts', 'v1\n', 'initial')
  runGit(workOrigin, ['tag', 'v1.0.0'])
  runGit(workOrigin, ['push', '-u', 'origin', 'main', '--tags'])
  runGit(bareDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])

  const fullCloneDir = path.join(rootDir, 'vendor/full-up')
  execFileSync('git', ['clone', `file://${bareDir}`, fullCloneDir], {
    env: GIT_TEST_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const fullManifest = makeManifest({
    upstreams: {
      up: {
        repo: 'https://github.com/example/up',
        submodule: 'vendor/full-up',
      },
    },
  })
  writeGitmodules(rootDir, [
    { name: 'full-up', path: 'vendor/full-up', ref: pinSha },
  ])

  const fullOk = checkVersionPin(baseRow, fullManifest, 'core', rootDir)
  assert.equal(fullOk.severity, 'ok')
  assert.equal(fullOk.drift_count, 0)

  // Push a new commit to bare remote and update origin/main in fullCloneDir
  commitFile(workOrigin, 'pkg/a.ts', 'v2\n', 'upstream update')
  runGit(workOrigin, ['push', 'origin', 'main'])
  runGit(fullCloneDir, ['fetch', 'origin'])

  const fullDrift = checkVersionPin(
    { ...baseRow, pinned_tag: 'v1.0.0' },
    fullManifest,
    'core',
    rootDir,
  )
  assert.equal(fullDrift.severity, 'drift')
  assert.equal(fullDrift.drift_count, 1)
  assert.match(fullDrift.messages[0]!, /1 upstream commit\(s\) since pin/)

  // 7. Real shallow clone (`--depth=1`) -> delegates to shallowVersionPinDrift
  commitFile(workOrigin, 'pkg/a.ts', 'v3\n', 'v2 release')
  runGit(workOrigin, ['tag', 'v2.0.0'])
  runGit(workOrigin, ['push', 'origin', 'main', '--tags'])

  const shallowCloneDir = path.join(rootDir, 'vendor/shallow-up')
  execFileSync(
    'git',
    [
      'clone',
      '--depth=1',
      '--branch',
      'v1.0.0',
      `file://${bareDir}`,
      shallowCloneDir,
    ],
    {
      env: GIT_TEST_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const shallowManifest = makeManifest({
    upstreams: {
      up: {
        repo: 'https://github.com/example/up',
        submodule: 'vendor/shallow-up',
      },
    },
  })
  writeGitmodules(rootDir, [
    { name: 'shallow-up', path: 'vendor/shallow-up', ref: pinSha },
  ])

  const shallowRes = checkVersionPin(
    { ...baseRow, pinned_tag: 'v1.0.0' },
    shallowManifest,
    'core',
    rootDir,
  )
  assert.equal(shallowRes.severity, 'drift')
  assert.match(shallowRes.messages[0]!, /newer stable tag v2\.0\.0/)
})

test('checkFeatureParity scores code, test, fixture pillars and applies criticality floor', t => {
  const rootDir = makeTempDir(t)
  const manifest = makeManifest()
  const baseRow: FeatureParityRow = {
    criticality: 8,
    id: 'parity-parser',
    kind: 'feature-parity',
    local_area: 'src/parser',
    upstream: 'up',
  }

  // Missing local_area
  const missingLocal = checkFeatureParity(baseRow, manifest, 'core', rootDir)
  assert.equal(missingLocal.severity, 'error')
  assert.match(missingLocal.messages[0]!, /local_area path missing/)

  // Populate local_area with production and test files
  mkdirSync(path.join(rootDir, 'src/parser/__tests__'), { recursive: true })
  writeFileSync(
    path.join(rootDir, 'src/parser/index.mts'),
    'export function parseInput() {}\n',
    'utf8',
  )
  writeFileSync(
    path.join(rootDir, 'src/parser/__tests__/index.test.mts'),
    'test("parseInput", () => {})\n',
    'utf8',
  )

  // Empty patterns and no fixture_check -> all 1.0
  const allDefaults = checkFeatureParity(baseRow, manifest, 'core', rootDir)
  assert.equal(allDefaults.severity, 'ok')
  assert.equal(allDefaults.code_score, 1)
  assert.equal(allDefaults.test_score, 1)
  assert.equal(allDefaults.fixture_score, 1)
  assert.equal(allDefaults.total_score, 1)

  // Missing fixture_path -> fixture_score 0, total 0.6 < 0.8 -> drift
  const missingFixture = checkFeatureParity(
    {
      ...baseRow,
      code_patterns: ['function parseInput', 'function missingSym'],
      fixture_check: {
        fixture_path: 'fixtures/input.json',
      },
      test_patterns: ['parseInput'],
    },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(missingFixture.code_score, 0.5)
  assert.equal(missingFixture.test_score, 1)
  assert.equal(missingFixture.fixture_score, 0)
  assert.equal(missingFixture.total_score, 0.45)
  assert.equal(missingFixture.severity, 'drift')
  assert.ok(
    missingFixture.messages.some(m =>
      m.includes('fixture not found: fixtures/input.json'),
    ),
  )
  assert.ok(
    missingFixture.messages.some(m =>
      m.includes('parity score 0.45 below floor 0.8 (criticality 8)'),
    ),
  )

  // Existing fixture_path without snapshot_path -> fixture_score 1
  mkdirSync(path.join(rootDir, 'fixtures'), { recursive: true })
  writeFileSync(path.join(rootDir, 'fixtures/input.json'), '{}', 'utf8')
  const fixtureNoSnap = checkFeatureParity(
    {
      ...baseRow,
      code_patterns: ['function parseInput'],
      criticality: 10,
      fixture_check: {
        fixture_path: 'fixtures/input.json',
      },
      test_patterns: ['parseInput'],
    },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(fixtureNoSnap.severity, 'ok')
  assert.equal(fixtureNoSnap.fixture_score, 1)
  assert.equal(fixtureNoSnap.total_score, 1)

  // Missing snapshot_path -> fixture_score 0, criticality 10 caps floor at 0.85
  const missingSnap = checkFeatureParity(
    {
      ...baseRow,
      code_patterns: ['function parseInput'],
      criticality: 10,
      fixture_check: {
        fixture_path: 'fixtures/input.json',
        snapshot_path: 'fixtures/snap.txt',
      },
      test_patterns: ['parseInput'],
    },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(missingSnap.fixture_score, 0)
  assert.equal(missingSnap.total_score, 0.6)
  assert.equal(missingSnap.severity, 'drift')
  assert.ok(
    missingSnap.messages.some(m =>
      m.includes('snapshot not found: fixtures/snap.txt'),
    ),
  )
  assert.ok(
    missingSnap.messages.some(m =>
      m.includes('parity score 0.6 below floor 0.85 (criticality 10)'),
    ),
  )

  // Separate test_area + existing snapshot_path -> ok
  mkdirSync(path.join(rootDir, 'external-tests'), { recursive: true })
  writeFileSync(
    path.join(rootDir, 'external-tests/helper.mts'),
    'const externalOnly = true\n',
    'utf8',
  )
  writeFileSync(path.join(rootDir, 'fixtures/snap.txt'), 'ok', 'utf8')
  const separateTestArea = checkFeatureParity(
    {
      ...baseRow,
      code_patterns: ['function parseInput'],
      criticality: 10,
      fixture_check: {
        fixture_path: 'fixtures/input.json',
        snapshot_path: 'fixtures/snap.txt',
      },
      test_area: 'external-tests',
      test_patterns: ['externalOnly'],
    },
    manifest,
    'core',
    rootDir,
  )
  assert.equal(separateTestArea.severity, 'ok')
  assert.equal(separateTestArea.total_score, 1)
})

test('checkSpecConformance checks upstream, local_impl, and optional spec_path', t => {
  const rootDir = makeTempDir(t)
  const manifest = makeManifest()
  const baseRow: SpecConformanceRow = {
    id: 'spec-http',
    kind: 'spec-conformance',
    local_impl: 'src/http.mts',
    spec_version: 'RFC-9110',
    upstream: 'up',
  }

  const badUp = checkSpecConformance(
    { ...baseRow, upstream: 'nope' },
    manifest,
    'net',
    rootDir,
  )
  assert.equal(badUp.severity, 'error')
  assert.match(badUp.messages[0]!, /unknown upstream alias/)

  const missingImpl = checkSpecConformance(baseRow, manifest, 'net', rootDir)
  assert.equal(missingImpl.severity, 'error')
  assert.match(missingImpl.messages[0]!, /local_impl missing/)

  mkdirSync(path.join(rootDir, 'src'), { recursive: true })
  writeFileSync(path.join(rootDir, 'src/http.mts'), 'export {}\n', 'utf8')

  const okNoSpecPath = checkSpecConformance(baseRow, manifest, 'net', rootDir)
  assert.equal(okNoSpecPath.severity, 'ok')
  assert.equal(okNoSpecPath.spec_path, undefined)

  const missingSpecPath = checkSpecConformance(
    { ...baseRow, spec_path: 'docs/spec.md' },
    manifest,
    'net',
    rootDir,
  )
  assert.equal(missingSpecPath.severity, 'error')
  assert.match(
    missingSpecPath.messages[0]!,
    /spec_path missing in upstream submodule/,
  )

  mkdirSync(path.join(rootDir, 'vendor/up/docs'), { recursive: true })
  writeFileSync(path.join(rootDir, 'vendor/up/docs/spec.md'), '# Spec\n')
  const okWithSpecPath = checkSpecConformance(
    { ...baseRow, spec_path: 'docs/spec.md' },
    manifest,
    'net',
    rootDir,
  )
  assert.equal(okWithSpecPath.severity, 'ok')
  assert.equal(okWithSpecPath.spec_path, 'docs/spec.md')
})

test('checkLangParity validates sites map, port parity, opt-out reasons, and rejected category', () => {
  const baseRow: LangParityRow = {
    category: 'parser',
    description: 'Parses ranges',
    id: 'lang-range',
    kind: 'lang-parity',
    name: 'Range parsing',
    ports: {
      js: { status: 'implemented' },
      rs: { reason: 'not needed', status: 'opt-out' },
    },
  }

  const noSites = checkLangParity(
    baseRow,
    makeManifest({ sites: undefined }),
    'core',
  )
  assert.equal(noSites.severity, 'error')
  assert.match(noSites.messages[0]!, /no top-level 'sites' map/)

  const emptySites = checkLangParity(
    baseRow,
    makeManifest({ sites: {} }),
    'core',
  )
  assert.equal(emptySites.severity, 'error')

  const manifest = makeManifest()
  assert.equal(checkLangParity(baseRow, manifest, 'core').severity, 'ok')

  const mismatchPorts = checkLangParity(
    {
      ...baseRow,
      ports: {
        go: { reason: '   ', status: 'opt-out' },
        js: { status: 'opt-out' },
      },
    },
    manifest,
    'core',
  )
  assert.equal(mismatchPorts.severity, 'error')
  assert.ok(
    mismatchPorts.messages.some(m =>
      m.includes("port 'rs' missing (declared in sites)"),
    ),
  )
  assert.ok(
    mismatchPorts.messages.some(m => m.includes("port 'go' not in sites map")),
  )
  assert.ok(
    mismatchPorts.messages.some(m =>
      m.includes("port 'go' is opt-out without a reason"),
    ),
  )
  assert.ok(
    mismatchPorts.messages.some(m =>
      m.includes("port 'js' is opt-out without a reason"),
    ),
  )

  const rejectedDrift = checkLangParity(
    { ...baseRow, category: 'rejected' },
    manifest,
    'core',
  )
  assert.equal(rejectedDrift.severity, 'drift')
  assert.match(
    rejectedDrift.messages[0]!,
    /REJECTED anti-pattern reintroduced: port 'js' is 'implemented'/,
  )

  const rejectedOk = checkLangParity(
    {
      ...baseRow,
      category: 'rejected',
      ports: {
        js: { reason: 'explicitly banned', status: 'opt-out' },
        rs: { reason: 'explicitly banned', status: 'opt-out' },
      },
    },
    manifest,
    'core',
  )
  assert.equal(rejectedOk.severity, 'ok')
})

test('cross-row consistency helpers and checkCrossRowConsistency validate ids, upstreams, sparse cones, and ports', () => {
  const versionPinFull: VersionPinRow = {
    id: 'row-1',
    kind: 'version-pin',
    upgrade_policy: 'track-latest',
    upstream: 'up',
  }
  const versionPinSparseMissing: VersionPinRow = {
    id: 'row-1',
    kind: 'version-pin',
    materialization: 'sparse',
    upgrade_policy: 'track-latest',
    upstream: 'unknown',
  }
  const langRow: LangParityRow = {
    category: 'parser',
    description: 'desc',
    id: 'lang-1',
    kind: 'lang-parity',
    name: 'Lang',
    ports: {
      extra: { status: 'implemented' },
      js: { status: 'implemented' },
    },
  }

  const seen = new Map<string, Set<string>>()
  assert.equal(
    duplicateRowIdError(versionPinFull, 'a', '[a/row-1]', seen),
    undefined,
  )
  assert.equal(
    duplicateRowIdError(versionPinFull, 'b', '[b/row-1]', seen),
    undefined,
  )
  assert.equal(
    duplicateRowIdError(versionPinFull, 'a', '[a/row-1]', seen),
    '[a/row-1] duplicate id within area',
  )

  assert.equal(
    unknownUpstreamAliasError(langRow, '[a/lang-1]', new Set(['up'])),
    undefined,
  )
  assert.equal(
    unknownUpstreamAliasError(versionPinFull, '[a/row-1]', new Set(['up'])),
    undefined,
  )
  assert.equal(
    unknownUpstreamAliasError(versionPinSparseMissing, '[a/row-1]', new Set()),
    "[a/row-1] upstream 'unknown' not in upstreams map (known: (none))",
  )

  assert.equal(sparseConeMissingError(langRow, '[a/lang-1]'), undefined)
  assert.equal(sparseConeMissingError(versionPinFull, '[a/row-1]'), undefined)
  assert.equal(
    sparseConeMissingError(
      { ...versionPinSparseMissing, sparse_cone: ['src'] },
      '[a/row-1]',
    ),
    undefined,
  )
  assert.match(
    sparseConeMissingError(
      { ...versionPinSparseMissing, sparse_cone: [] },
      '[a/row-1]',
    ) ?? '',
    /requires a non-empty sparse_cone/,
  )

  assert.deepEqual(
    langParityPortErrors(versionPinFull, '[a/row-1]', new Set(['js'])),
    [],
  )
  assert.deepEqual(
    langParityPortErrors(langRow, '[a/lang-1]', new Set(['js'])),
    ["[a/lang-1] port 'extra' not in sites map (known: js)"],
  )
  assert.deepEqual(langParityPortErrors(langRow, '[a/lang-1]', new Set()), [
    "[a/lang-1] port 'extra' not in sites map (known: (none))",
    "[a/lang-1] port 'js' not in sites map (known: (none))",
  ])

  const errors = checkCrossRowConsistency(
    [
      { area: 'a', row: versionPinFull },
      { area: 'a', row: versionPinSparseMissing },
      { area: 'a', row: langRow },
    ],
    makeManifest(),
  )
  assert.deepEqual(errors, [
    '[a/row-1] duplicate id within area',
    "[a/row-1] upstream 'unknown' not in upstreams map (known: up)",
    "[a/row-1] materialization 'sparse' requires a non-empty sparse_cone (the upstream paths the adapt-step consumes)",
    "[a/lang-1] port 'extra' not in sites map (known: js, rs)",
  ])

  assert.deepEqual(
    checkCrossRowConsistency(
      [{ area: 'a', row: versionPinSparseMissing }],
      makeManifest({ sites: undefined, upstreams: undefined }),
    ),
    [
      "[a/row-1] upstream 'unknown' not in upstreams map (known: (none))",
      "[a/row-1] materialization 'sparse' requires a non-empty sparse_cone (the upstream paths the adapt-step consumes)",
    ],
  )
})
