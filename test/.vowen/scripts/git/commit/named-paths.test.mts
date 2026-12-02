import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  affectsVowenFilesManifest,
  parseCommitPathsArgs,
  parseManifestCommitInspection,
  prepareGeneratedCommitPaths,
  resolveMessage,
  selectionPreservesVowenManifestImports,
  signFlagFor,
} from '../../../../../.vowen/scripts/git/commit/named-paths.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)
const NAMED_PATHS_SCRIPT = path.join(
  REPO_ROOT,
  '.vowen/scripts/git/commit/named-paths.mts',
)

test('parseCommitPathsArgs parses -m, --message, -F, --file, and positional paths while ignoring unknown flags', () => {
  assert.deepEqual(
    parseCommitPathsArgs([
      '-m',
      'hello',
      '--json',
      'src/a.ts',
      '-x',
      'src/b.ts',
    ]),
    {
      message: 'hello',
      messageFile: undefined,
      paths: ['src/a.ts', 'src/b.ts'],
    },
  )
  assert.deepEqual(
    parseCommitPathsArgs(['--message', 'msg', '--file', 'msg.txt', 'a.ts']),
    {
      message: 'msg',
      messageFile: 'msg.txt',
      paths: ['a.ts'],
    },
  )
  assert.deepEqual(parseCommitPathsArgs(['-F', '-', 'x.ts']), {
    message: undefined,
    messageFile: '-',
    paths: ['x.ts'],
  })
})

test('affectsVowenFilesManifest and selectionPreservesVowenManifestImports classify manifest-impacting paths', () => {
  assert.equal(affectsVowenFilesManifest(['src/index.ts']), false)
  assert.equal(affectsVowenFilesManifest(['template']), true)
  assert.equal(affectsVowenFilesManifest(['./template/a.ts']), true)
  assert.equal(
    affectsVowenFilesManifest([
      'scripts/repo/commit-sync/manifest/bundle.json',
    ]),
    true,
  )
  assert.equal(
    affectsVowenFilesManifest(['scripts/repo/commit-sync/manifest/files.mts']),
    true,
  )
  assert.equal(
    affectsVowenFilesManifest([
      'scripts/repo/commit-sync/manifest/identical-files.mts',
    ]),
    true,
  )

  assert.equal(selectionPreservesVowenManifestImports([], []), false)
  assert.equal(selectionPreservesVowenManifestImports(['src/a.md'], []), false)
  assert.equal(
    selectionPreservesVowenManifestImports(
      ['./template/README.md', 'template/guide.mdx'],
      [],
    ),
    true,
  )
  assert.equal(
    selectionPreservesVowenManifestImports(
      ['template/code.ts'],
      ['template/code.ts'],
    ),
    true,
  )
  assert.equal(
    selectionPreservesVowenManifestImports(['template/code.ts'], []),
    false,
  )
})

test('prepareGeneratedCommitPaths handles non-manifest, neutral, dirty-unnamed, failing generator, and clean generation', () => {
  let generated = false
  assert.deepEqual(
    prepareGeneratedCommitPaths({
      paths: ['src/app.ts'],
      dirtyInputs: [],
      generate: () => {
        generated = true
        return true
      },
    }),
    ['src/app.ts'],
  )
  assert.equal(generated, false)

  // Preserved neutral imports via default inspectInputs fallback
  assert.deepEqual(
    prepareGeneratedCommitPaths({
      paths: ['template/notes.md'],
      dirtyInputs: [],
      generate: () => {
        generated = true
        return true
      },
    }),
    ['template/notes.md'],
  )
  assert.equal(generated, false)

  // Unnamed dirty inputs before generate
  assert.throws(
    () =>
      prepareGeneratedCommitPaths({
        paths: ['template/a.ts'],
        dirtyInputs: ['scripts/repo/commit-sync/manifest/bundle.json'],
        generate: () => true,
      }),
    /Saw unnamed dirty input\(s\): scripts\/repo\/commit-sync\/manifest\/bundle\.json/,
  )

  // Covered by directory path and neutralInputs, but generator fails
  assert.throws(
    () =>
      prepareGeneratedCommitPaths({
        paths: ['template/a.ts', 'scripts/repo/commit-sync/manifest'],
        dirtyInputs: [],
        inspectInputs: () => ({
          dirtyInputs: [
            'scripts/repo/commit-sync/manifest/bundle.json',
            'template/ignored.ts',
          ],
          neutralInputs: ['template/ignored.ts'],
        }),
        generate: () => false,
      }),
    /Saw the generator exit nonzero/,
  )

  // Generator succeeds, post-generate inspection still finds unnamed dirty input
  let call = 0
  assert.throws(
    () =>
      prepareGeneratedCommitPaths({
        paths: ['template/a.ts'],
        dirtyInputs: [],
        inspectInputs: () => {
          call += 1
          return call === 1
            ? { dirtyInputs: [], neutralInputs: [] }
            : {
                dirtyInputs: ['scripts/repo/commit-sync/manifest/files.mts'],
                neutralInputs: [],
              }
        },
        generate: () => true,
      }),
    /Saw unnamed dirty input\(s\): scripts\/repo\/commit-sync\/manifest\/files\.mts/,
  )

  // Clean generation appends manifest path once
  assert.deepEqual(
    prepareGeneratedCommitPaths({
      paths: ['template/a.ts'],
      dirtyInputs: [],
      inspectInputs: () => ({ dirtyInputs: [], neutralInputs: [] }),
      generate: () => true,
    }),
    ['template/a.ts', 'scripts/repo/commit-sync/manifest/vowen-files.json'],
  )
})

test('parseManifestCommitInspection validates inspection receipts', () => {
  assert.deepEqual(
    parseManifestCommitInspection({
      ok: true,
      exitCode: 0,
      data: { dirtyInputs: ['a'], neutralInputs: ['b'] },
    }),
    { dirtyInputs: ['a'], neutralInputs: ['b'] },
  )

  const invalidReceipts: unknown[] = [
    null,
    'bad',
    { ok: false, exitCode: 0, data: { dirtyInputs: [], neutralInputs: [] } },
    { ok: true, exitCode: 1, data: { dirtyInputs: [], neutralInputs: [] } },
    { ok: true, exitCode: 0, data: null },
    {
      ok: true,
      exitCode: 0,
      data: { dirtyInputs: 'not-array', neutralInputs: [] },
    },
    { ok: true, exitCode: 0, data: { dirtyInputs: [123], neutralInputs: [] } },
  ]
  for (const receipt of invalidReceipts) {
    assert.throws(
      () => parseManifestCommitInspection(receipt),
      /Cannot inspect manifest inputs\./,
    )
  }
})

test('resolveMessage and signFlagFor handle inline messages, files, undefined, and gpgsign config', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-named-msg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const msgPath = path.join(dir, 'COMMIT_MSG')
  writeFileSync(msgPath, 'from file\n')

  assert.equal(
    resolveMessage({ message: 'inline', messageFile: msgPath, paths: [] }),
    'inline',
  )
  assert.equal(
    resolveMessage({ message: undefined, messageFile: msgPath, paths: [] }),
    'from file\n',
  )
  assert.equal(
    resolveMessage({ message: undefined, messageFile: undefined, paths: [] }),
    undefined,
  )

  assert.deepEqual(signFlagFor({ status: 1, stdout: 'true' }), [])
  assert.deepEqual(signFlagFor({ status: 0, stdout: 'true\n' }), ['-S'])
  assert.deepEqual(signFlagFor({ status: 0, stdout: 'false\n' }), [])
})

test('refreshSharedIndex retries lock failures with backoff and stops on non-lock errors or budget exhaustion', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-index-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const runnerPath = path.join(dir, 'runner.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/git/exec.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function withIsolatedIndex(fn) { return fn() }
          export function gitSync() {
            const handler = globalThis.__refreshHandler
            return handler()
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )
  writeFileSync(
    runnerPath,
    `import assert from 'node:assert/strict'
import { refreshSharedIndex } from ${JSON.stringify(NAMED_PATHS_SCRIPT)}

const waits = []
const sleep = async ms => { waits.push(ms) }

// 1. Immediate success
globalThis.__refreshHandler = () => ({ status: 0, stdout: '', stderr: '' })
assert.equal(await refreshSharedIndex(['a.txt'], sleep), true)
assert.equal(waits.length, 0)

// 2. Non-lock status failure
globalThis.__refreshHandler = () => ({ status: 128, stdout: '', stderr: 'fatal: corrupt index' })
assert.equal(await refreshSharedIndex(['a.txt'], sleep), false)
assert.equal(waits.length, 0)

// 3. Thrown lock error twice, then success
let calls = 0
globalThis.__refreshHandler = () => {
  calls += 1
  if (calls <= 2) {
    throw new Error('Unable to create .git/index.lock: File exists')
  }
  return { status: 0, stdout: '', stderr: '' }
}
assert.equal(await refreshSharedIndex(['a.txt'], sleep), true)
assert.deepEqual(waits, [250, 500])

// 4. Exhaust all 8 attempts
waits.length = 0
globalThis.__refreshHandler = () => ({ status: 128, stdout: '', stderr: 'index.lock exists' })
assert.equal(await refreshSharedIndex(['a.txt'], sleep), false)
assert.equal(waits.length, 8)
`,
  )

  const result = spawnSync(
    process.execPath,
    ['--import', hookPath, runnerPath],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})

test('CLI supports --describe and --help without side effects', () => {
  const describe = spawnSync(
    process.execPath,
    [NAMED_PATHS_SCRIPT, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describe.status, 0, describe.stderr)
  assert.match(describe.stdout, /isolated index/)

  const help = spawnSync(process.execPath, [NAMED_PATHS_SCRIPT, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(
    help.stdout,
    /Usage: node \.vowen\/scripts\/git\/commit\/named-paths\.mts/,
  )
})

test('CLI main handles validation, manifest inspector/generator, git errors, noop commit, and real temp repo commit', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-named-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fakeRoot = path.join(dir, 'repo')
  const manifestDir = path.join(fakeRoot, 'scripts/repo/commit-sync/manifest')
  mkdirSync(manifestDir, { recursive: true })
  const generatorPath = path.join(manifestDir, 'emit-vowen-files.mts')
  const inspectorPath = path.join(manifestDir, 'unchanged-imports.mts')
  writeFileSync(
    inspectorPath,
    `import process from 'node:process'
if (process.env.TEST_INSPECT_FAIL === '1') process.exit(2)
process.stdout.write(JSON.stringify({ ok: true, exitCode: 0, data: { dirtyInputs: [], neutralInputs: [] } }))
`,
  )
  writeFileSync(
    generatorPath,
    `import { writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
writeFileSync(path.join(process.cwd(), 'scripts/repo/commit-sync/manifest/vowen-files.json'), '{"ok":true}\\n')
`,
  )

  const hookPath = path.join(dir, 'cli-hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
import process from 'node:process'
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/paths.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export const REPO_ROOT = ${JSON.stringify(fakeRoot)}\n\`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/script-output.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import process from 'node:process'
          export function getScriptArgs() { return process.argv.slice(2).filter(a => a !== '--json') }
          export function getScriptLogger() {
            const out = m => process.stdout.write(m + '\\\\n')
            const err = m => process.stderr.write(m + '\\\\n')
            return { info: out, log: out, success: out, warn: err, error: err, fail: err }
          }
        \`,
      }
    }
    if (process.env.TEST_MOCK_GIT === '1' && url.endsWith('/.vowen/scripts/git/exec.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import process from 'node:process'
          export function withIsolatedIndex(fn) {
            globalThis.__inIsolated = true
            try {
              return fn()
            } finally {
              globalThis.__inIsolated = false
            }
          }
          export function gitSync(args) {
            const cmd = args[0]
            if (cmd === 'rev-parse') {
              if (process.env.TEST_REV_PARSE_FAIL === '1') return { status: 128, stdout: '', stderr: 'not a git repo' }
              return { status: 0, stdout: args[1] === '--abbrev-ref' ? 'main\\\\n' : '1'.repeat(40) + '\\\\n', stderr: '' }
            }
            if (cmd === 'config') return { status: 0, stdout: 'false\\\\n', stderr: '' }
            if (cmd === 'read-tree' || cmd === 'update-index' || cmd === 'update-ref') {
              if (cmd === 'update-index' && args.includes('--add') && process.env.TEST_REFRESH_FAIL === '1') {
                // Only fail the post-commit shared-index refresh (outside withIsolatedIndex)
                if (!globalThis.__inIsolated) {
                  return { status: 1, stdout: '', stderr: 'fatal: refresh error' }
                }
              }
              return { status: 0, stdout: '', stderr: '' }
            }
            if (cmd === 'write-tree') return { status: 0, stdout: '2'.repeat(40) + '\\\\n', stderr: '' }
            if (cmd === 'commit-tree') {
              if (process.env.TEST_COMMIT_TREE_FAIL === '1') return { status: 1, stdout: '', stderr: 'gpg failed' }
              if (process.env.TEST_COMMIT_NOOP === '1') return { status: 0, stdout: '1'.repeat(40) + '\\\\n', stderr: '' }
              return { status: 0, stdout: '3'.repeat(40) + '\\\\n', stderr: '' }
            }
            return { status: 0, stdout: '', stderr: '' }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runMockCli = (
    args: string[],
    env: Record<string, string> = {},
    input?: string,
  ) =>
    spawnSync(
      process.execPath,
      ['--import', hookPath, NAMED_PATHS_SCRIPT, ...args],
      {
        cwd: fakeRoot,
        encoding: 'utf8',
        env: { ...process.env, TEST_MOCK_GIT: '1', ...env },
        input,
      },
    )

  // Missing message
  const noMsg = runMockCli(['-m', '   ', 'a.txt'])
  assert.equal(noMsg.status, 1)
  assert.match(noMsg.stderr, /a message is required/)

  // Missing paths
  const noPaths = runMockCli(['-m', 'valid'])
  assert.equal(noPaths.status, 1)
  assert.match(noPaths.stderr, /name at least one path/)

  // Inspector nonzero failure
  const inspectFail = runMockCli(['-m', 'msg', 'template/app.ts'], {
    TEST_INSPECT_FAIL: '1',
  })
  assert.equal(inspectFail.status, 1)
  assert.match(inspectFail.stderr, /Saw the inspector exit nonzero/)

  // git() throwing on rev-parse failure
  const revFail = runMockCli(['-m', 'msg', 'src/a.ts'], {
    TEST_REV_PARSE_FAIL: '1',
  })
  assert.equal(revFail.status, 1)
  assert.match(revFail.stderr, /git rev-parse --abbrev-ref HEAD failed/)

  // commit-tree failure
  const commitFail = runMockCli(['-m', 'msg', 'src/a.ts'], {
    TEST_COMMIT_TREE_FAIL: '1',
  })
  assert.equal(commitFail.status, 1)
  assert.match(commitFail.stderr, /commit-tree failed: gpg failed/)

  // noop commit (sha === parent)
  const noop = runMockCli(['-m', 'msg', 'src/a.ts'], {
    TEST_COMMIT_NOOP: '1',
  })
  assert.equal(noop.status, 0, noop.stderr)
  assert.match(noop.stderr, /nothing to commit/)

  // Full manifest commit with refresh failure warning + stdin message (-F -)
  const refreshWarn = runMockCli(
    ['-F', '-', 'template/app.ts'],
    { TEST_REFRESH_FAIL: '1' },
    'stdin commit message\n',
  )
  assert.equal(refreshWarn.status, 0, refreshWarn.stderr)
  assert.match(
    refreshWarn.stdout,
    /commit-paths: 333333333 on main \(2 path\(s\)\)/,
  )
  assert.match(refreshWarn.stderr, /shared index is still locked/)

  // Real temp git repository commit (without TEST_MOCK_GIT)
  const gitInit = (args: string[]) =>
    spawnSync('git', args, { cwd: fakeRoot, encoding: 'utf8' })
  assert.equal(gitInit(['init', '-b', 'main']).status, 0)
  assert.equal(gitInit(['config', 'user.name', 'Test']).status, 0)
  assert.equal(gitInit(['config', 'user.email', 'test@example.com']).status, 0)
  assert.equal(gitInit(['config', 'commit.gpgsign', 'false']).status, 0)
  writeFileSync(path.join(fakeRoot, 'tracked.txt'), 'v1\n')
  writeFileSync(path.join(fakeRoot, 'other-staged.txt'), 'staged\n')
  assert.equal(gitInit(['add', 'tracked.txt']).status, 0)
  assert.equal(gitInit(['commit', '-m', 'init']).status, 0)
  // Stage other-staged.txt in the shared index to prove isolated commit does NOT sweep it in
  assert.equal(gitInit(['add', 'other-staged.txt']).status, 0)
  writeFileSync(path.join(fakeRoot, 'tracked.txt'), 'v2\n')

  const realCommit = spawnSync(
    process.execPath,
    [
      '--import',
      hookPath,
      NAMED_PATHS_SCRIPT,
      '-m',
      'isolated update',
      'tracked.txt',
    ],
    { cwd: fakeRoot, encoding: 'utf8' },
  )
  assert.equal(realCommit.status, 0, realCommit.stderr)
  assert.match(
    realCommit.stdout,
    /commit-paths: [0-9a-f]{9} on main \(1 path\(s\)\)/,
  )
  const committedFiles = gitInit([
    'show',
    '--name-only',
    '--format=',
    'HEAD',
  ]).stdout.trim()
  assert.equal(committedFiles, 'tracked.txt')
})
