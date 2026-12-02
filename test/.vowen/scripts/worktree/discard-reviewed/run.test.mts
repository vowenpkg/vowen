import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  parseReviewedDiscardArgs,
  runReviewedDiscard,
} from '../../../../../.vowen/scripts/worktree/discard-reviewed/run.mts'
import type { WorktreeCommand } from '../../../../../.vowen/scripts/worktree/safety.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/worktree/discard-reviewed/run.mts',
    import.meta.url,
  ),
)

const SHA_MAIN = '1111111111111111111111111111111111111111'
const SHA_CAND = '2222222222222222222222222222222222222222'

function makePorcelain(
  entries: Array<{
    branch?: string | undefined
    head?: string | undefined
    locked?: boolean | undefined
    path: string
    prunable?: boolean | undefined
  }>,
): string {
  return entries
    .map(entry => {
      const lines = [`worktree ${entry.path}`]
      if (entry.head) {
        lines.push(`HEAD ${entry.head}`)
      }
      if (entry.branch) {
        lines.push(`branch refs/heads/${entry.branch}`)
      }
      if (entry.locked) {
        lines.push('locked')
      }
      if (entry.prunable) {
        lines.push('prunable')
      }
      return `${lines.join('\0')}\0`
    })
    .join('\0')
}

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-discard-reviewed-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('parseReviewedDiscardArgs parses valid flags and rejects invalid candidates', () => {
  assert.deepEqual(parseReviewedDiscardArgs(['/tmp/wt']), { fix: false })
  assert.deepEqual(parseReviewedDiscardArgs(['/tmp/wt', '--fix']), {
    fix: true,
  })
  assert.deepEqual(parseReviewedDiscardArgs(['--json', '--fix', '/tmp/wt']), {
    fix: true,
  })

  for (const bad of [[], ['/tmp/a', '/tmp/b'], ['   '], ['/tmp/a\0b']]) {
    assert.throws(
      () => parseReviewedDiscardArgs(bad),
      /Invalid reviewed-discard candidate/,
    )
  }

  assert.throws(() => parseReviewedDiscardArgs(['/tmp/wt', '--unknown']))
})

test('runReviewedDiscard handles preview, preserved-on-fix error, and successful removal', async t => {
  const dir = createTempDir(t)
  const primary = path.join(dir, 'primary')
  const candidate = path.join(dir, 'candidate')
  const locked = path.join(dir, 'locked')
  mkdirSync(path.join(primary, '.git'), { recursive: true })
  mkdirSync(path.join(candidate, '.git'), { recursive: true })
  mkdirSync(path.join(locked, '.git'), { recursive: true })

  const mockRun: WorktreeCommand = async (args, cwd) => {
    if (args[0] === 'worktree' && args[1] === 'list') {
      return {
        code: 0,
        stderr: '',
        stdout: makePorcelain([
          { branch: 'main', head: SHA_MAIN, path: primary },
          { branch: 'feat', head: SHA_CAND, path: candidate },
          { branch: 'locked-b', head: SHA_CAND, locked: true, path: locked },
        ]),
      }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stderr: '', stdout: 'origin/main\n' }
    }
    if (args[0] === 'rev-parse') {
      const sha = cwd === candidate || cwd === locked ? SHA_CAND : SHA_MAIN
      return { code: 0, stderr: '', stdout: `${sha}\n` }
    }
    if (args[0] === 'check-ref-format') {
      return { code: 0, stderr: '', stdout: 'main\n' }
    }
    if (args[0] === 'status') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (args[0] === 'merge-base') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (args[0] === 'log') {
      return { code: 0, stderr: '', stdout: '1\n' }
    }
    if (args[0] === 'rev-list') {
      return { code: 0, stderr: '', stdout: '0\n' }
    }
    if (args[0] === 'for-each-ref') {
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: `ok:${cwd}` }
  }

  // Preview on locked candidate: no preserved error pushed when fix is false
  const preview = await runReviewedDiscard(locked, {
    fix: false,
    repoRoot: primary,
    runtime: {
      inspect: async () => undefined,
      run: mockRun,
    },
  })
  assert.equal(preview.errors.length, 0)
  assert.equal(preview.verdicts[0]?.keep, 'locked')

  // Fix on locked candidate: pushes preserved error
  const preserved = await runReviewedDiscard(locked, {
    fix: true,
    repoRoot: primary,
    runtime: {
      inspect: async () => undefined,
      run: mockRun,
    },
  })
  assert.equal(preserved.errors.length, 1)
  assert.match(preserved.errors[0]!, /Reviewed worktree was preserved/)

  // Fix on removable candidate (omitting repoRoot exercises REPO_ROOT fallback without touching real repo)
  const removedPaths: string[] = []
  const removed = await runReviewedDiscard(candidate, {
    fix: true,
    runtime: {
      inspect: async () => undefined,
      remove: async ({ entry }) => {
        removedPaths.push(entry.path)
        return { detail: '', status: 'removed' }
      },
      run: mockRun,
    },
  })
  assert.deepEqual(removed.errors, [])
  assert.deepEqual(removedPaths, [candidate])
})

test('CLI entrypoint and main() handle --help, missing arg, preview, preserved --fix, and successful --fix', t => {
  const dir = createTempDir(t)
  const repo = path.join(dir, 'repo')
  mkdirSync(repo, { recursive: true })

  const runGit = (args: string[], cwd = repo) => {
    const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
  }
  runGit(['init', '-b', 'main'])
  runGit(['config', 'user.email', 'test@example.com'])
  runGit(['config', 'user.name', 'Test User'])
  runGit(['config', 'commit.gpgsign', 'false'])
  runGit(['commit', '--allow-empty', '-m', 'init'])

  const wtRemovable = path.join(dir, 'wt-removable')
  const wtLocked = path.join(dir, 'wt-locked')
  runGit(['worktree', 'add', '-b', 'wt-removable', wtRemovable])
  runGit(['worktree', 'add', '-b', 'wt-locked', wtLocked])
  runGit(['worktree', 'lock', wtLocked])

  // Make commits old enough (no recent mtime issue) by setting mtime back 10 minutes
  const oldTime = new Date(Date.now() - 10 * 60_000)
  writeFileSync(path.join(wtRemovable, 'untracked.txt'), 'dirty')
  spawnSync('touch', [
    '-t',
    '202001010000',
    path.join(wtRemovable, 'untracked.txt'),
  ])
  assert.ok(oldTime.getTime() < Date.now())

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `import process from 'node:process'
export const REPO_ROOT = process.env.TEST_REPO_ROOT
export const SETTINGS_LOCAL_RELATIVE_PATH = '.claude/settings.local.json'
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const pathsUrl = ${JSON.stringify(pathToFileURL(pathsMock).href)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes('/.vowen/scripts/worktree') &&
      specifier.endsWith('/paths.mts')
    ) {
      return { shortCircuit: true, url: pathsUrl }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const runCli = (args: string[]) =>
    spawnSync(process.execPath, ['--import', preload, SCRIPT_PATH, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: repo },
    })

  const helpRes = runCli(['--help'])
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run worktree:discard-reviewed/)

  const missingArgRes = runCli([])
  assert.equal(missingArgRes.status, 1)
  assert.match(missingArgRes.stderr, /Supply one reviewed worktree path/)

  const previewRes = runCli([wtRemovable])
  assert.equal(previewRes.status, 0, previewRes.stderr)
  assert.ok(existsSync(wtRemovable))

  const lockedFixRes = runCli([wtLocked, '--fix'])
  assert.equal(lockedFixRes.status, 1)
  assert.match(lockedFixRes.stderr, /Reviewed worktree was preserved/)

  const fixRes = runCli([wtRemovable, '--fix', '--json'])
  assert.equal(fixRes.status, 0, fixRes.stderr)
  const parsed = JSON.parse(fixRes.stdout) as {
    data: {
      errors: string[]
      removed: string[]
    }
    exitCode: number
    ok: boolean
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.exitCode, 0)
  assert.deepEqual(parsed.data.errors, [])
  assert.deepEqual(parsed.data.removed, [wtRemovable])
  assert.ok(!existsSync(wtRemovable))
})
