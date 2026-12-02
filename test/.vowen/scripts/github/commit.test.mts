import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface GitCall {
  args: readonly string[]
  options: Record<string, unknown>
}

interface CommitMockState {
  commitApiResult: string
  commitApiCalls: Array<Record<string, unknown>>
  envValues: Record<string, string | undefined>
  ghToken: string | undefined
  gitCalls: GitCall[]
  gitHandler: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { stdout: string | Buffer }
  repoRoot: string
}

const STATE_SYMBOL = Symbol.for('vowen.test.githubCommit.state')
const globals = globalThis as Record<symbol, unknown>

const PARENT_SHA = '1'.repeat(40)
const PREV_HEAD_SHA = '2'.repeat(40)
const BASE_TREE_SHA = '3'.repeat(40)
const EXPECTED_TREE_SHA = '4'.repeat(40)
const NEW_COMMIT_SHA = '5'.repeat(40)
const BLOB_SHA = '6'.repeat(40)
const SUBMODULE_SHA = '7'.repeat(40)

const state: CommitMockState = {
  commitApiResult: NEW_COMMIT_SHA,
  commitApiCalls: [],
  envValues: {},
  ghToken: 'ghs_test_token',
  gitCalls: [],
  gitHandler: () => ({ stdout: '' }),
  repoRoot: '/tmp/fake-repo',
}
globals[STATE_SYMBOL] = state

const envGithubMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCommit.state')
export function getGhToken() {
  return globalThis[sym].ghToken
}
`)}`

const envRewireMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCommit.state')
export function getEnvValue(name) {
  return globalThis[sym].envValues[name]
}
export function safeProcessEnv() {
  return { ...globalThis[sym].envValues }
}
`)}`

const gitExecMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCommit.state')
export async function gitSpawn(args, options = {}) {
  globalThis[sym].gitCalls.push({ args, options })
  return globalThis[sym].gitHandler(args, options)
}
`)}`

const commitApiMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCommit.state')
export async function commitViaGithubApi(config) {
  globalThis[sym].commitApiCalls.push(config)
  return globalThis[sym].commitApiResult
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCommit.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/github/commit.mts')) {
      if (specifier === '../env/github.mts') {
        return { shortCircuit: true, url: envGithubMockUrl }
      }
      if (specifier === '../env/rewire.mts') {
        return { shortCircuit: true, url: envRewireMockUrl }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: gitExecMockUrl }
      }
      if (specifier === '../lib/commit-via-github-api.mts') {
        return { shortCircuit: true, url: commitApiMockUrl }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

const { commitStagedGithubChanges, main, parseStagedGithubChanges } =
  await import('../../../../.vowen/scripts/github/commit.mts')

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/github/commit.mts', import.meta.url),
)

function defaultGitHandler(
  overrides: {
    diffRaw?: string
    diffTreeRaw?: string
    expectedTreeSha?: string
    fetchedTreeSha?: string
    postWriteTreeSha?: string
  } = {},
): (args: readonly string[]) => { stdout: string | Buffer } {
  const expected = overrides.expectedTreeSha ?? EXPECTED_TREE_SHA
  const fetched = overrides.fetchedTreeSha ?? expected
  const postWrite = overrides.postWriteTreeSha ?? expected
  const revParseMap: Record<string, string> = {
    [`${PARENT_SHA}^{commit}`]: PARENT_SHA,
    'HEAD^{commit}': PARENT_SHA,
    HEAD: PREV_HEAD_SHA,
    [`${PARENT_SHA}^{tree}`]: BASE_TREE_SHA,
    [`${NEW_COMMIT_SHA}^{tree}`]: fetched,
  }
  let writeTreeCalls = 0
  return args => {
    const command = args[0]
    if (command === 'rev-parse') {
      const resolved = revParseMap[args.at(-1) ?? '']
      return { stdout: resolved ? `${resolved}\n` : '' }
    }
    if (command === 'write-tree') {
      writeTreeCalls += 1
      return { stdout: `${writeTreeCalls === 1 ? expected : postWrite}\n` }
    }
    if (command === 'diff') {
      return { stdout: overrides.diffRaw ?? '' }
    }
    if (command === 'diff-tree') {
      return { stdout: overrides.diffTreeRaw ?? '' }
    }
    if (command === 'cat-file') {
      return { stdout: Buffer.from('hello world\n') }
    }
    return { stdout: '' }
  }
}

beforeEach(() => {
  state.commitApiResult = NEW_COMMIT_SHA
  state.commitApiCalls = []
  state.envValues = {}
  state.ghToken = 'ghs_test_token'
  state.gitCalls = []
  state.gitHandler = defaultGitHandler()
  state.repoRoot = '/tmp/fake-repo'
})

test('parseStagedGithubChanges parses additions, deletions, symlinks, submodules, and rejects invalid inputs', () => {
  assert.deepEqual(parseStagedGithubChanges(''), [])

  const zeroSha = '0'.repeat(40)
  const raw = [
    `:000000 100644 ${zeroSha} ${BLOB_SHA} A\0src/app.ts\0`,
    `:100755 000000 ${BLOB_SHA} ${zeroSha} D\0bin/run.sh\0`,
    `:100644 120000 ${BLOB_SHA} ${BLOB_SHA} T\0link\0`,
    `:160000 160000 ${SUBMODULE_SHA} ${SUBMODULE_SHA} M\0vendor/sub\0`,
  ].join('')

  assert.deepEqual(parseStagedGithubChanges(raw), [
    { mode: '100644', path: 'src/app.ts', sha: BLOB_SHA },
    { mode: '100755', path: 'bin/run.sh', sha: null },
    { mode: '120000', path: 'link', sha: BLOB_SHA },
    { mode: '160000', path: 'vendor/sub', sha: SUBMODULE_SHA },
  ])

  assert.throws(
    () => parseStagedGithubChanges('missing-null'),
    /Staged Git changes are malformed/,
  )
  assert.throws(
    () =>
      parseStagedGithubChanges(
        `:000000 100644 ${zeroSha} ${BLOB_SHA} A\0only-one\0extra\0`,
      ),
    /Staged Git changes are malformed/,
  )
  assert.throws(
    () => parseStagedGithubChanges('bad-header\0file.txt\0'),
    /Unsupported staged Git entry/,
  )
  assert.throws(
    () =>
      parseStagedGithubChanges(`:000000 100644 ${zeroSha} ${BLOB_SHA} A\0\0`),
    /Unsupported staged Git entry/,
  )
  assert.throws(
    () =>
      parseStagedGithubChanges(
        `:000000 040000 ${zeroSha} ${BLOB_SHA} A\0dir\0`,
      ),
    /Unsupported staged Git file mode/,
  )
})

test('commitStagedGithubChanges validates repo/token and returns early when tree is unchanged', async () => {
  await assert.rejects(
    () =>
      commitStagedGithubChanges({
        cwd: '/tmp/repo',
        parent: 'HEAD',
        branch: 'main',
        repo: 'invalid-repo',
        message: 'msg',
        token: 'tok',
      }),
    /GitHub commit requires an owner\/repository and a GitHub App token/,
  )
  await assert.rejects(
    () =>
      commitStagedGithubChanges({
        cwd: '/tmp/repo',
        parent: 'HEAD',
        branch: 'main',
        repo: 'acme/vowen',
        message: 'msg',
        token: '',
      }),
    /GitHub commit requires an owner\/repository and a GitHub App token/,
  )

  state.gitHandler = defaultGitHandler({ expectedTreeSha: BASE_TREE_SHA })
  const unchanged = await commitStagedGithubChanges({
    cwd: '/tmp/repo',
    parent: 'HEAD',
    branch: 'main',
    repo: 'acme/vowen',
    message: 'no-op',
    token: 'tok',
  })
  assert.deepEqual(unchanged, { sha: PARENT_SHA, changed: false })
  assert.equal(state.commitApiCalls.length, 0)
})

test('commitStagedGithubChanges commits staged blobs, deletions, and submodules and verifies fetched tree', async () => {
  const zeroSha = '0'.repeat(40)
  const diffRaw = [
    `:000000 100644 ${zeroSha} ${BLOB_SHA} A\0README.md\0`,
    `:100644 000000 ${BLOB_SHA} ${zeroSha} D\0old.txt\0`,
    `:160000 160000 ${SUBMODULE_SHA} ${SUBMODULE_SHA} M\0vendor/sub\0`,
  ].join('')
  state.gitHandler = defaultGitHandler({ diffRaw })

  const result = await commitStagedGithubChanges({
    cwd: '/tmp/repo',
    parent: 'HEAD',
    branch: 'feat/test',
    repo: 'acme/vowen',
    message: 'signed commit',
    token: 'secret-token',
  })

  assert.deepEqual(result, { sha: NEW_COMMIT_SHA, changed: true })
  assert.equal(state.commitApiCalls.length, 1)
  const apiCall = state.commitApiCalls[0]!
  assert.equal(apiCall['expectedTreeSha'], EXPECTED_TREE_SHA)
  assert.equal(apiCall['baseTreeSha'], BASE_TREE_SHA)
  assert.equal(apiCall['parentSha'], PARENT_SHA)
  assert.equal(apiCall['advanceBranch'], false)

  const entries = apiCall['entries'] as Array<{
    path: string
    mode: string
    type: string
    content?: Buffer | null
    sha?: string
  }>
  assert.equal(entries.length, 3)
  assert.equal(entries[0]!.path, 'README.md')
  assert.equal(entries[0]!.type, 'blob')
  assert.ok(Buffer.isBuffer(entries[0]!.content))
  assert.equal(entries[0]!.content.toString(), 'hello world\n')
  assert.deepEqual(entries[1], {
    path: 'old.txt',
    mode: '100644',
    type: 'blob',
    content: null,
  })
  assert.deepEqual(entries[2], {
    path: 'vendor/sub',
    mode: '160000',
    type: 'commit',
    sha: SUBMODULE_SHA,
  })

  const fetchCall = state.gitCalls.find(call => call.args[0] === 'fetch')
  assert.ok(fetchCall)
  assert.deepEqual(fetchCall.args, [
    'fetch',
    '--no-tags',
    'https://github.com/acme/vowen.git',
    NEW_COMMIT_SHA,
  ])
  const fetchEnv = fetchCall.options['env'] as Record<string, string>
  assert.equal(fetchEnv['GIT_CONFIG_COUNT'], '1')
  assert.equal(
    fetchEnv['GIT_CONFIG_KEY_0'],
    'http.https://github.com/.extraheader',
  )
  assert.equal(
    fetchEnv['GIT_CONFIG_VALUE_0'],
    `AUTHORIZATION: basic ${Buffer.from('x-access-token:secret-token').toString('base64')}`,
  )

  const updateRefCall = state.gitCalls.find(
    call => call.args[0] === 'update-ref',
  )
  assert.deepEqual(updateRefCall?.args, [
    'update-ref',
    'HEAD',
    NEW_COMMIT_SHA,
    PREV_HEAD_SHA,
  ])
})

test('commitStagedGithubChanges supports verifiedEntries and validates entry invariants', async () => {
  const zeroSha = '0'.repeat(40)
  const diffTreeRaw = `:000000 100755 ${zeroSha} ${BLOB_SHA} A\0scripts/run.sh\0`
  state.gitHandler = defaultGitHandler({ diffTreeRaw })

  const result = await commitStagedGithubChanges({
    cwd: '/tmp/repo',
    parent: 'HEAD',
    branch: 'main',
    repo: 'acme/vowen',
    message: 'verified commit',
    token: 'tok',
    serverUrl: 'https://ghe.example.com',
    verifiedEntries: [
      { path: 'scripts/run.sh', mode: '100755', hash: BLOB_SHA },
      { path: 'removed.txt' },
    ],
  })
  assert.deepEqual(result, { sha: NEW_COMMIT_SHA, changed: true })
  assert.ok(
    state.gitCalls.some(
      call =>
        call.args[0] === 'update-index' &&
        call.args[1] === '--force-remove' &&
        call.args[3] === 'removed.txt',
    ),
  )
  assert.ok(
    state.gitCalls.some(
      call =>
        call.args[0] === 'update-index' &&
        call.args[1] === '--add' &&
        call.args[3] === `100755,${BLOB_SHA},scripts/run.sh`,
    ),
  )
  const fetchCall = state.gitCalls.find(call => call.args[0] === 'fetch')
  assert.equal(fetchCall?.args[2], 'https://ghe.example.com/acme/vowen.git')

  const invalidCases: Array<
    ReadonlyArray<{
      path: string
      mode?: string
      hash?: string
    }>
  > = [
    [{ path: '' }],
    [{ path: './a.txt' }],
    [{ path: '/abs.txt' }],
    [{ path: 'a\0b.txt' }],
    [{ path: 'a/../b.txt' }],
    [{ path: 'a.txt', hash: BLOB_SHA }],
    [{ path: 'a.txt', mode: '100644', hash: 'not-a-sha' }],
    [{ path: 'a.txt', mode: '120000', hash: BLOB_SHA }],
    [{ path: 'dup.txt' }, { path: 'dup.txt' }],
  ]
  for (const entries of invalidCases) {
    await assert.rejects(
      () =>
        commitStagedGithubChanges({
          cwd: '/tmp/repo',
          parent: 'HEAD',
          branch: 'main',
          repo: 'acme/vowen',
          message: 'bad',
          token: 'tok',
          verifiedEntries: entries,
        }),
      /Verified GitHub commit entries are invalid/,
    )
  }
})

test('commitStagedGithubChanges rejects invalid API commit IDs and tree mismatches', async () => {
  const zeroSha = '0'.repeat(40)
  const diffRaw = `:000000 100644 ${zeroSha} ${BLOB_SHA} A\0a.txt\0`

  state.gitHandler = defaultGitHandler({ diffRaw })
  state.commitApiResult = 'not-a-40-hex-sha'
  await assert.rejects(
    () =>
      commitStagedGithubChanges({
        cwd: '/tmp/repo',
        parent: 'HEAD',
        branch: 'main',
        repo: 'acme/vowen',
        message: 'bad sha',
        token: 'tok',
      }),
    /GitHub returned an invalid commit ID/,
  )

  state.commitApiResult = NEW_COMMIT_SHA
  state.gitHandler = defaultGitHandler({
    diffRaw,
    fetchedTreeSha: '9'.repeat(40),
  })
  await assert.rejects(
    () =>
      commitStagedGithubChanges({
        cwd: '/tmp/repo',
        parent: 'HEAD',
        branch: 'main',
        repo: 'acme/vowen',
        message: 'fetched mismatch',
        token: 'tok',
      }),
    /Signed commit does not match the staged tree/,
  )

  state.gitHandler = defaultGitHandler({
    diffRaw,
    postWriteTreeSha: '8'.repeat(40),
  })
  await assert.rejects(
    () =>
      commitStagedGithubChanges({
        cwd: '/tmp/repo',
        parent: 'HEAD',
        branch: 'main',
        repo: 'acme/vowen',
        message: 'current mismatch',
        token: 'tok',
      }),
    /Signed commit does not match the staged tree/,
  )
})

test('main validates required flags and forwards env configuration', async () => {
  await assert.rejects(
    () =>
      main(['--parent', 'HEAD', '--branch', 'main', '--repo', 'acme/vowen']),
    /GitHub commit requires --parent, --branch, --repo, and --message/,
  )

  state.ghToken = undefined
  await assert.rejects(
    () =>
      main([
        '--parent',
        'HEAD',
        '--branch',
        'main',
        '--repo',
        'acme/vowen',
        '--message',
        'commit msg',
      ]),
    /GitHub commit requires an owner\/repository and a GitHub App token/,
  )

  state.ghToken = 'ghs_env_token'
  state.envValues = {
    GITHUB_API_URL: 'https://api.ghe.example.com',
    GITHUB_SERVER_URL: 'https://ghe.example.com',
  }
  state.gitHandler = defaultGitHandler({ expectedTreeSha: BASE_TREE_SHA })

  const result = await main([
    '--parent',
    'HEAD',
    '--branch',
    'main',
    '--repo',
    'acme/vowen',
    '--message',
    'commit msg',
    '--json',
  ])
  assert.deepEqual(result, {
    exitCode: 0,
    data: { sha: PARENT_SHA, changed: false },
  })
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-github-commit-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/github\/commit\.mts/,
  )

  const envGithubMock = path.join(dir, 'env-github.mjs')
  const gitExecMock = path.join(dir, 'git-exec.mjs')
  const pathsMock = path.join(dir, 'paths.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    envGithubMock,
    "export function getGhToken() { return 'tok' }\n",
  )
  writeFileSync(
    gitExecMock,
    `export async function gitSpawn(args) {
  const target = args.at(-1)
  if (target === 'HEAD^{commit}') return { stdout: '${PARENT_SHA}\\n' }
  if (target === 'HEAD') return { stdout: '${PREV_HEAD_SHA}\\n' }
  if (target === '${PARENT_SHA}^{tree}') return { stdout: '${BASE_TREE_SHA}\\n' }
  if (args[0] === 'write-tree') return { stdout: '${BASE_TREE_SHA}\\n' }
  return { stdout: '' }
}
`,
  )
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(dir)}\n`)
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/github/commit.mts')) {
      if (specifier === '../env/github.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(envGithubMock).href)} }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(gitExecMock).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--parent',
      'HEAD',
      '--branch',
      'main',
      '--repo',
      'acme/vowen',
      '--message',
      'cli test',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.deepEqual(JSON.parse(cliRes.stdout), {
    ok: true,
    exitCode: 0,
    data: {
      sha: PARENT_SHA,
      changed: false,
    },
  })
})
