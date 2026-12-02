import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  COLLISION_WINDOW_MS,
  LEDGER_TTL_MS,
  ledgerFilePath,
  normalizeForLedger,
  resolveStoreRoot,
  writeActorLedger,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/active-edits-ledger.mts'
import { getDefaultLogger } from '../../../.vowen/scripts/logger/default.mts'
import {
  attributeDirtyPaths,
  classifyWork,
  currentIdentityEmail,
  formatDirtyReport,
  formatIndexLockReport,
  formatReport,
  localAheadCommits,
  main,
  parseCommitLog,
  resolveBaseRef,
} from '../../../.vowen/scripts/whose-work.mts'
import type {
  DirtyVerdict,
  WorkCommit,
} from '../../../.vowen/scripts/whose-work.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/whose-work.mts', import.meta.url),
)

const FIELD_SEP = String.fromCharCode(0x1f)

function makeIsolatedGitEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
}

function runGit(
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = makeIsolatedGitEnv(),
): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env,
  })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`,
  )
  return String(result.stdout).trim()
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function initRepo(
  cwd: string,
  branch = 'main',
  identity?: { email: string; name: string },
): void {
  runGit(cwd, ['init', '--initial-branch', branch])
  runGit(cwd, ['config', 'user.email', identity?.email ?? 'me@example.com'])
  runGit(cwd, ['config', 'user.name', identity?.name ?? 'Me'])
}

function commitFile(
  cwd: string,
  relPath: string,
  content: string,
  message: string,
  author?: { email: string; name: string },
): string {
  const abs = path.join(cwd, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  runGit(cwd, ['add', relPath])
  const env = author
    ? {
        ...makeIsolatedGitEnv(),
        GIT_AUTHOR_EMAIL: author.email,
        GIT_AUTHOR_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
      }
    : makeIsolatedGitEnv()
  runGit(cwd, ['commit', '-m', message], env)
  return runGit(cwd, ['rev-parse', 'HEAD'])
}

function withIsolatedGitConfig(t: test.TestContext): void {
  const prevGlobal = process.env['GIT_CONFIG_GLOBAL']
  const prevNoSystem = process.env['GIT_CONFIG_NOSYSTEM']
  process.env['GIT_CONFIG_GLOBAL'] = '/dev/null'
  process.env['GIT_CONFIG_NOSYSTEM'] = '1'
  t.after(() => {
    if (prevGlobal === undefined) {
      delete process.env['GIT_CONFIG_GLOBAL']
    } else {
      process.env['GIT_CONFIG_GLOBAL'] = prevGlobal
    }
    if (prevNoSystem === undefined) {
      delete process.env['GIT_CONFIG_NOSYSTEM']
    } else {
      process.env['GIT_CONFIG_NOSYSTEM'] = prevNoSystem
    }
  })
}

function makeCommits(
  count: number,
  authorEmail = 'me@example.com',
  prefix = 'feat',
): WorkCommit[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1
    return {
      authorEmail,
      authorName: 'Author',
      isoDate: `2026-11-28T10:0${n % 10}:00Z`,
      sha: `${String(n).padStart(4, '0')}abcdef1234567890`,
      subject: `${prefix}: change ${n}`,
    }
  })
}

test('parseCommitLog parses valid lines and skips blank or malformed lines', () => {
  const valid1 = [
    '1111111111111111',
    'a@example.com',
    'Alice',
    '2026-11-28T01:02:03Z',
    'first commit',
  ].join(FIELD_SEP)
  const valid2 = [
    '2222222222222222',
    'b@example.com',
    'Bob',
    '2026-11-28T04:05:06Z',
    'second: with punctuation!',
  ].join(FIELD_SEP)
  const malformed = ['333333', 'c@example.com', 'Carol'].join(FIELD_SEP)

  const raw = `\n  \t  \r\n${valid1}\r\n${malformed}\n${valid2}\n`
  assert.deepEqual(parseCommitLog(raw), [
    {
      authorEmail: 'a@example.com',
      authorName: 'Alice',
      isoDate: '2026-11-28T01:02:03Z',
      sha: '1111111111111111',
      subject: 'first commit',
    },
    {
      authorEmail: 'b@example.com',
      authorName: 'Bob',
      isoDate: '2026-11-28T04:05:06Z',
      sha: '2222222222222222',
      subject: 'second: with punctuation!',
    },
  ])
  assert.deepEqual(parseCommitLog(''), [])
})

test('classifyWork splits commits by current email and treats unset email as otherIdentity', () => {
  const mine = makeCommits(1, 'me@example.com', 'mine')
  const other = makeCommits(1, 'bot@example.com', 'bot')
  const mixed = [...mine, ...other]

  assert.deepEqual(
    classifyWork({ commits: mixed, myEmail: 'me@example.com' }),
    {
      mine,
      otherIdentity: other,
    },
  )
  assert.deepEqual(classifyWork({ commits: mixed, myEmail: undefined }), {
    mine: [],
    otherIdentity: mixed,
  })
})

test('formatReport handles missing baseRef, zero ahead, truncation, unset identity, and other identities', () => {
  const noBase = formatReport({
    baseRef: undefined,
    classification: { mine: [], otherIdentity: [] },
    myEmail: 'me@example.com',
  })
  assert.match(noBase, /No upstream\/default base resolved/)

  const zeroAhead = formatReport({
    baseRef: 'origin/main',
    classification: { mine: [], otherIdentity: [] },
    myEmail: 'me@example.com',
  })
  assert.match(zeroAhead, /0 local-ahead commit\(s\) vs origin\/main/)
  assert.match(zeroAhead, /Nothing local-ahead/)

  const manyMine = makeCommits(17, 'me@example.com', 'mine')
  const manyOther = makeCommits(12, 'bot@example.com', 'bot')
  const full = formatReport({
    baseRef: 'origin/main',
    classification: { mine: manyMine, otherIdentity: manyOther },
    myEmail: undefined,
  })
  assert.match(full, /29 local-ahead commit\(s\) vs origin\/main/)
  assert.match(full, /17 commit\(s\) by \(identity unset\):/)
  assert.match(full, /\.\.\. and 2 more/)
  assert.match(full, /Other identity — 12 commit\(s\)/)
  assert.match(full, /0001abcde  me@example\.com|0001abcde  2026-11-28/)
  assert.match(full, /bot: change 10/)
  assert.doesNotMatch(full, /bot: change 11/)
  assert.match(full, /Verdict: local-ahead commits/)

  const smallMine = makeCommits(2, 'me@example.com', 'small')
  const smallReport = formatReport({
    baseRef: 'main',
    classification: { mine: smallMine, otherIdentity: [] },
    myEmail: 'me@example.com',
  })
  assert.match(smallReport, /2 commit\(s\) by me@example\.com:/)
  assert.doesNotMatch(smallReport, /\.\.\. and \d+ more/)
  assert.doesNotMatch(smallReport, /Other identity/)
})

test('formatDirtyReport renders clean and attributed dirty verdicts', () => {
  assert.equal(
    formatDirtyReport([]),
    'Working tree clean — no dirty paths to attribute.',
  )

  const verdicts: DirtyVerdict[] = [
    {
      actorId: 'actor1 (session-1, pid 42)',
      ageMinutes: 0,
      path: 'src/a.ts',
      verdict: 'LIVE-ACTOR',
      via: 'bash',
    },
    {
      actorId: 'actor2',
      ageMinutes: 7,
      path: 'src/b.ts',
      verdict: 'STALE-ACTOR',
    },
    { path: 'pnpm-lock.yaml', verdict: 'SHARED-ARTIFACT' },
    { path: 'src/c.ts', verdict: 'UNATTRIBUTED' },
  ]
  const report = formatDirtyReport(verdicts)
  const expectedWindow = Math.round(COLLISION_WINDOW_MS / 60_000)
  assert.match(report, /Dirty paths \(4\) — ledger attribution:/)
  assert.match(
    report,
    /LIVE-ACTOR\s+src\/a\.ts\s+actor actor1 \(session-1, pid 42\)\s+0m ago\s+\(via bash\)/,
  )
  assert.match(report, /STALE-ACTOR\s+src\/b\.ts\s+actor actor2\s+7m ago/)
  assert.match(report, /SHARED-ARTIFACT\s+pnpm-lock\.yaml/)
  assert.match(report, /UNATTRIBUTED\s+src\/c\.ts/)
  assert.match(
    report,
    new RegExp(`${expectedWindow}m collision window applies`),
  )
})

test('resolveBaseRef resolves upstream, origin/HEAD, fallback branch names, and undefined', t => {
  withIsolatedGitConfig(t)

  const nonGit = makeTempDir(t, 'vowen-ww-nongit-')
  assert.equal(resolveBaseRef(nonGit), undefined)

  const emptyRepo = makeTempDir(t, 'vowen-ww-empty-')
  initRepo(emptyRepo, 'unborn')
  assert.equal(resolveBaseRef(emptyRepo), undefined)

  const masterRepo = makeTempDir(t, 'vowen-ww-master-')
  initRepo(masterRepo, 'master')
  commitFile(masterRepo, 'README.md', 'hi\n', 'init master')
  assert.equal(resolveBaseRef(masterRepo), 'master')

  const mainRepo = makeTempDir(t, 'vowen-ww-main-')
  initRepo(mainRepo, 'main')
  commitFile(mainRepo, 'README.md', 'hi\n', 'init main')
  assert.equal(resolveBaseRef(mainRepo), 'main')

  // Bare remote with master branch -> clone/fetch creates origin/master without origin/HEAD
  const bareMaster = makeTempDir(t, 'vowen-ww-bare-master-')
  runGit(bareMaster, ['init', '--bare', '--initial-branch', 'master'])
  const seedMaster = makeTempDir(t, 'vowen-ww-seed-master-')
  initRepo(seedMaster, 'master')
  commitFile(seedMaster, 'a.txt', '1\n', 'seed master')
  runGit(seedMaster, ['remote', 'add', 'origin', bareMaster])
  runGit(seedMaster, ['push', 'origin', 'master'])

  const workMaster = makeTempDir(t, 'vowen-ww-work-master-')
  initRepo(workMaster, 'feature')
  runGit(workMaster, ['remote', 'add', 'origin', bareMaster])
  runGit(workMaster, ['fetch', 'origin'])
  assert.equal(resolveBaseRef(workMaster), 'origin/master')

  // Bare remote with main + develop -> test origin/main, origin/HEAD, and @{u}
  const bareMain = makeTempDir(t, 'vowen-ww-bare-main-')
  runGit(bareMain, ['init', '--bare', '--initial-branch', 'main'])
  const seedMain = makeTempDir(t, 'vowen-ww-seed-main-')
  initRepo(seedMain, 'main')
  commitFile(seedMain, 'a.txt', '1\n', 'seed main')
  runGit(seedMain, ['checkout', '-b', 'develop'])
  commitFile(seedMain, 'b.txt', '2\n', 'seed develop')
  runGit(seedMain, ['remote', 'add', 'origin', bareMain])
  runGit(seedMain, ['push', 'origin', 'main', 'develop'])

  const workMain = makeTempDir(t, 'vowen-ww-work-main-')
  initRepo(workMain, 'local-topic')
  runGit(workMain, ['remote', 'add', 'origin', bareMain])
  runGit(workMain, ['fetch', 'origin'])
  runGit(workMain, ['checkout', '-b', 'topic', 'origin/main'])
  // Remove automatic upstream first to check origin/main fallback
  runGit(workMain, ['branch', '--unset-upstream'])
  assert.equal(resolveBaseRef(workMain), 'origin/main')

  // Point refs/remotes/origin/HEAD to refs/remotes/origin/develop
  runGit(workMain, [
    'symbolic-ref',
    'refs/remotes/origin/HEAD',
    'refs/remotes/origin/develop',
  ])
  assert.equal(resolveBaseRef(workMain), 'origin/develop')

  // Set explicit tracking upstream @{u} -> takes precedence over origin/HEAD
  runGit(workMain, ['branch', '--set-upstream-to=origin/main'])
  assert.equal(resolveBaseRef(workMain), 'origin/main')
})

test('localAheadCommits and currentIdentityEmail inspect git commits and config', t => {
  withIsolatedGitConfig(t)

  const repo = makeTempDir(t, 'vowen-ww-commits-')
  initRepo(repo, 'main')
  assert.equal(currentIdentityEmail(repo), 'me@example.com')

  runGit(repo, ['config', '--unset', 'user.email'])
  assert.equal(currentIdentityEmail(repo), undefined)

  runGit(repo, ['config', 'user.email', ''])
  assert.equal(currentIdentityEmail(repo), undefined)

  runGit(repo, ['config', 'user.email', 'dev@example.com'])
  assert.equal(currentIdentityEmail(repo), 'dev@example.com')

  commitFile(repo, 'base.txt', 'base\n', 'base commit')
  assert.deepEqual(localAheadCommits(repo, 'main'), [])
  assert.deepEqual(localAheadCommits(repo, 'refs/heads/nonexistent'), [])

  runGit(repo, ['checkout', '-b', 'topic'])
  const sha1 = commitFile(repo, 'one.txt', '1\n', 'first local', {
    email: 'dev@example.com',
    name: 'Dev',
  })
  const sha2 = commitFile(repo, 'two.txt', '2\n', 'second local', {
    email: 'bot@example.com',
    name: 'Bot',
  })

  const commits = localAheadCommits(repo, 'main')
  assert.equal(commits.length, 2)
  assert.equal(commits[0]?.sha, sha2)
  assert.equal(commits[0]?.authorEmail, 'bot@example.com')
  assert.equal(commits[0]?.subject, 'second local')
  assert.equal(commits[1]?.sha, sha1)
  assert.equal(commits[1]?.authorEmail, 'dev@example.com')
  assert.equal(commits[1]?.subject, 'first local')
})

test('attributeDirtyPaths attributes generated, live, stale, and unattributed dirty files', t => {
  withIsolatedGitConfig(t)

  const nonGit = makeTempDir(t, 'vowen-ww-dirty-nongit-')
  assert.deepEqual(attributeDirtyPaths(nonGit), [])

  const repo = makeTempDir(t, 'vowen-ww-dirty-')
  initRepo(repo, 'main')
  commitFile(repo, 'src/tracked.ts', 'export const x = 1\n', 'init')
  assert.deepEqual(attributeDirtyPaths(repo), [])

  // Unstaged modification exercises ` M <path>` leading-space slicing
  writeFileSync(
    path.join(repo, 'src/tracked.ts'),
    'export const x = 2\n',
    'utf8',
  )
  writeFileSync(
    path.join(repo, 'pnpm-lock.yaml'),
    'lockfileVersion: 9.0\n',
    'utf8',
  )
  writeFileSync(path.join(repo, 'src/live-no-pid.ts'), 'export {}\n', 'utf8')
  writeFileSync(path.join(repo, 'src/live-no-label.ts'), 'export {}\n', 'utf8')
  writeFileSync(path.join(repo, 'src/stale.ts'), 'export {}\n', 'utf8')
  writeFileSync(path.join(repo, 'src/unattributed.ts'), 'export {}\n', 'utf8')

  const fixedNow = 1_800_000_000_000
  t.mock.method(Date, 'now', () => fixedNow)

  const storeRoot = resolveStoreRoot(repo)
  const trackedNorm = normalizeForLedger(path.join(repo, 'src/tracked.ts'))
  const noPidNorm = normalizeForLedger(path.join(repo, 'src/live-no-pid.ts'))
  const noLabelNorm = normalizeForLedger(
    path.join(repo, 'src/live-no-label.ts'),
  )
  const staleNorm = normalizeForLedger(path.join(repo, 'src/stale.ts'))

  writeActorLedger(ledgerFilePath(storeRoot, 'actor-live-pid'), {
    actorId: 'actor-live-pid',
    label: 'main-session',
    paths: { [trackedNorm]: fixedNow - 120_000 },
    pid: process.pid,
    updatedAt: fixedNow - 1000,
    via: { [trackedNorm]: 'bash' },
  })
  writeActorLedger(ledgerFilePath(storeRoot, 'actor-live-nopid'), {
    actorId: 'actor-live-nopid',
    label: 'sub-session',
    paths: { [noPidNorm]: fixedNow },
    updatedAt: fixedNow,
  })
  writeActorLedger(ledgerFilePath(storeRoot, 'actor-live-nolabel'), {
    actorId: 'actor-live-nolabel',
    paths: { [noLabelNorm]: fixedNow - 60_000 },
    updatedAt: fixedNow,
  })
  writeActorLedger(ledgerFilePath(storeRoot, 'actor-stale'), {
    actorId: 'actor-stale',
    label: 'old-session',
    paths: { [staleNorm]: fixedNow - LEDGER_TTL_MS - 120_000 },
    updatedAt: fixedNow - LEDGER_TTL_MS - 60_000,
  })

  const verdicts = attributeDirtyPaths(repo)
  const byPath = new Map(verdicts.map(v => [v.path, v]))

  assert.deepEqual(byPath.get('pnpm-lock.yaml'), {
    path: 'pnpm-lock.yaml',
    verdict: 'SHARED-ARTIFACT',
  })
  assert.deepEqual(byPath.get('src/tracked.ts'), {
    actorId: `actor-live-pid (main-session, pid ${process.pid})`,
    ageMinutes: 2,
    path: 'src/tracked.ts',
    verdict: 'LIVE-ACTOR',
    via: 'bash',
  })
  assert.deepEqual(byPath.get('src/live-no-pid.ts'), {
    actorId: 'actor-live-nopid (sub-session)',
    ageMinutes: undefined,
    path: 'src/live-no-pid.ts',
    verdict: 'LIVE-ACTOR',
    via: undefined,
  })
  assert.deepEqual(byPath.get('src/live-no-label.ts'), {
    actorId: 'actor-live-nolabel',
    ageMinutes: 1,
    path: 'src/live-no-label.ts',
    verdict: 'LIVE-ACTOR',
    via: undefined,
  })
  assert.deepEqual(byPath.get('src/stale.ts'), {
    actorId: 'actor-stale (old-session)',
    ageMinutes: Math.round((LEDGER_TTL_MS + 120_000) / 60_000),
    path: 'src/stale.ts',
    verdict: 'STALE-ACTOR',
    via: undefined,
  })
  assert.deepEqual(byPath.get('src/unattributed.ts'), {
    path: 'src/unattributed.ts',
    verdict: 'UNATTRIBUTED',
  })
})

test('formatIndexLockReport detects absent, fresh, and stale index.lock files', t => {
  const repo = makeTempDir(t, 'vowen-ww-lock-')
  mkdirSync(path.join(repo, '.git'), { recursive: true })

  assert.equal(formatIndexLockReport(repo), undefined)

  const fixedNow = 1_800_000_000_000
  t.mock.method(Date, 'now', () => fixedNow)

  const lockPath = path.join(repo, '.git', 'index.lock')
  writeFileSync(lockPath, '', 'utf8')
  utimesSync(lockPath, (fixedNow - 10_000) / 1000, (fixedNow - 10_000) / 1000)
  assert.equal(
    formatIndexLockReport(repo),
    '.git/index.lock present (10s old) — an in-flight git operation; retry shortly rather than removing it.',
  )

  utimesSync(lockPath, (fixedNow - 300_000) / 1000, (fixedNow - 300_000) / 1000)
  assert.equal(
    formatIndexLockReport(repo),
    '.git/index.lock present (300s old) — older than any normal operation; likely orphaned by a crashed process.',
  )
})

test('main prints human and JSON reports and includes index.lock notice when present', t => {
  withIsolatedGitConfig(t)

  const logger = getDefaultLogger()
  const logged: string[] = []
  t.mock.method(logger, 'log', (msg: unknown) => {
    logged.push(String(msg))
    return logger
  })
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  // Unborn repo (baseRef undefined, clean tree, no lock)
  const emptyRepo = makeTempDir(t, 'vowen-ww-main-empty-')
  initRepo(emptyRepo, 'main')
  process.argv = [process.execPath, SCRIPT_PATH]
  assert.equal(main(emptyRepo), 0)
  assert.equal(logged.length, 3)
  assert.match(logged[0]!, /No upstream\/default base resolved/)
  assert.equal(logged[1], '')
  assert.match(logged[2]!, /Working tree clean/)

  // Repo with baseRef, local-ahead commit, dirty file, and index.lock
  logged.length = 0
  const activeRepo = makeTempDir(t, 'vowen-ww-main-active-')
  initRepo(activeRepo, 'main')
  commitFile(activeRepo, 'base.txt', 'base\n', 'base')
  runGit(activeRepo, ['checkout', '-b', 'topic'])
  commitFile(activeRepo, 'ahead.txt', 'ahead\n', 'ahead commit')
  writeFileSync(path.join(activeRepo, 'dirty.txt'), 'dirty\n', 'utf8')
  writeFileSync(path.join(activeRepo, '.git', 'index.lock'), '', 'utf8')

  process.argv = [process.execPath, SCRIPT_PATH]
  assert.equal(main(activeRepo), 0)
  assert.equal(logged.length, 5)
  assert.match(logged[0]!, /1 local-ahead commit\(s\) vs main/)
  assert.equal(logged[1], '')
  assert.match(logged[2]!, /Dirty paths \(1\) — ledger attribution:/)
  assert.equal(logged[3], '')
  assert.match(logged[4]!, /\.git\/index\.lock present/)

  // --json mode
  logged.length = 0
  process.argv = [process.execPath, SCRIPT_PATH, '--json']
  assert.equal(main(activeRepo), 0)
  assert.equal(logged.length, 1)
  const parsed = JSON.parse(logged[0]!) as {
    baseRef: string
    dirty: DirtyVerdict[]
    mine: WorkCommit[]
    myEmail: string
    otherIdentity: WorkCommit[]
  }
  assert.equal(parsed.baseRef, 'main')
  assert.equal(parsed.myEmail, 'me@example.com')
  assert.equal(parsed.mine.length, 1)
  assert.equal(parsed.otherIdentity.length, 0)
  assert.deepEqual(parsed.dirty, [
    { path: 'dirty.txt', verdict: 'UNATTRIBUTED' },
  ])
})

test('CLI entrypoint supports --describe, --help, text mode, and --json with mocked REPO_ROOT', t => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /classifies local unpushed commits/)

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/whose-work\.mts/,
  )

  const tmpdir = makeTempDir(t, 'vowen-ww-cli-')
  const fakeRepo = path.join(tmpdir, 'repo')
  mkdirSync(fakeRepo, { recursive: true })
  initRepo(fakeRepo, 'main')
  commitFile(fakeRepo, 'init.txt', 'hello\n', 'initial')
  runGit(fakeRepo, ['checkout', '-b', 'feature'])
  commitFile(fakeRepo, 'work.txt', 'work\n', 'feature work')

  const pathsMock = path.join(tmpdir, 'paths-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')
  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(fakeRepo)}\n`,
    'utf8',
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/whose-work.mts') &&
      specifier === './paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(pathsMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    'utf8',
  )

  const cliEnv = makeIsolatedGitEnv()
  const jsonRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--json'],
    { encoding: 'utf8', env: cliEnv },
  )
  assert.equal(jsonRun.status, 0, jsonRun.stderr)
  const payload = JSON.parse(jsonRun.stdout) as {
    baseRef: string
    mine: WorkCommit[]
  }
  assert.equal(payload.baseRef, 'main')
  assert.equal(payload.mine.length, 1)

  const textRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH],
    { encoding: 'utf8', env: cliEnv },
  )
  assert.equal(textRun.status, 0, textRun.stderr)
  assert.match(textRun.stdout, /1 local-ahead commit\(s\) vs main/)
  assert.match(textRun.stdout, /Working tree clean/)
})
