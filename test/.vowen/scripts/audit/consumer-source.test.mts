import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/audit/consumer-source.mts',
    import.meta.url,
  ),
)

interface GitSyncCall {
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface GitSyncStubResult {
  status: number
  stdout: string
}

interface ConsumerSourceMockState {
  cacheDir: string
  gitCalls: GitSyncCall[]
  gitHandler: (
    args: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => GitSyncStubResult
  membershipHandler: (dir: string) => {
    member: boolean
    originUrl: string | undefined
    slug: string | undefined
  }
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.consumerSourceMocks')

const defaultRoot = os.tmpdir()
const mockState: ConsumerSourceMockState = {
  cacheDir: path.join(defaultRoot, '.cache', 'vowen'),
  gitCalls: [],
  gitHandler: () => ({ status: 1, stdout: '' }),
  membershipHandler: () => ({
    member: false,
    originUrl: undefined,
    slug: undefined,
  }),
  repoRoot: defaultRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:consumer-source-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumerSourceMocks')]
          export let REPO_ROOT = state.repoRoot
          export let VOWEN_CACHE_DIR = state.cacheDir
          export function syncMockPaths() {
            REPO_ROOT = state.repoRoot
            VOWEN_CACHE_DIR = state.cacheDir
          }
        `,
      }
    }
    if (url === 'mock:consumer-source-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumerSourceMocks')]
          export function gitSync(args, options) {
            state.gitCalls.push({ args, options })
            return state.gitHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:consumer-source-membership') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumerSourceMocks')]
          export function probeMembership(dir) {
            return state.membershipHandler(dir)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/audit/consumer-source.mts')
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:consumer-source-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:consumer-source-git' }
      }
      if (specifier === '../member/vowen-membership.mts') {
        return { shortCircuit: true, url: 'mock:consumer-source-membership' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { captureConsumerSource, main } =
  await import('../../../../.vowen/scripts/audit/consumer-source.mts')
const { syncMockPaths } = (await import(
  'mock:consumer-source-paths' as string
)) as { syncMockPaths: () => void }

function setupTempRepo(t: test.TestContext): {
  cacheDir: string
  outsideDir: string
  repoRoot: string
} {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-consumer-src-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  const repoRoot = path.join(baseDir, 'repo')
  const cacheDir = path.join(repoRoot, '.cache', 'vowen')
  const outsideDir = path.join(baseDir, 'outside')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  mockState.repoRoot = repoRoot
  mockState.cacheDir = cacheDir
  mockState.gitCalls = []
  syncMockPaths()

  return { cacheDir, outsideDir, repoRoot }
}

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'

test('captureConsumerSource rejects unverified or slugless membership', t => {
  const { repoRoot } = setupTempRepo(t)
  let seenDir = ''
  mockState.membershipHandler = dir => {
    seenDir = dir
    return {
      member: false,
      originUrl: 'https://github.com/other/repo.git',
      slug: 'other/repo',
    }
  }

  assert.throws(
    () => captureConsumerSource(),
    /Consumer identity is unverified/,
  )
  assert.equal(seenDir, repoRoot)

  mockState.membershipHandler = () => ({
    member: true,
    originUrl: undefined,
    slug: undefined,
  })
  assert.throws(
    () => captureConsumerSource(),
    /Consumer identity is unverified/,
  )
})

test('captureConsumerSource rejects git failures and invalid HEAD revisions', t => {
  setupTempRepo(t)
  mockState.membershipHandler = () => ({
    member: true,
    originUrl: 'git@github.com:example-org/vowen-cli.git',
    slug: 'example-org/vowen-cli',
  })

  mockState.gitHandler = () => ({ status: 128, stdout: '' })
  assert.throws(() => captureConsumerSource(), /Consumer capture failed/)

  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: 'not-a-40-char-sha\n' }
    }
    return { status: 1, stdout: '' }
  }
  assert.throws(() => captureConsumerSource(), /Consumer revision is invalid/)
})

test('captureConsumerSource rejects non-regular committed source entries', t => {
  setupTempRepo(t)
  mockState.membershipHandler = () => ({
    member: true,
    originUrl: 'git@github.com:example-org/vowen-cli.git',
    slug: 'example-org/vowen-cli',
  })

  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: `${VALID_SHA}\n` }
    }
    if (args[0] === 'ls-tree') {
      return {
        status: 0,
        stdout: `120000 blob ${VALID_SHA}\tsymlink-source.mts\0`,
      }
    }
    return { status: 1, stdout: '' }
  }

  assert.throws(
    () => captureConsumerSource(),
    /Consumer source is not a regular committed file: symlink-source\.mts/,
  )
})

test('captureConsumerSource filters source extensions and reads committed files', t => {
  const { repoRoot } = setupTempRepo(t)
  mockState.membershipHandler = () => ({
    member: true,
    originUrl: 'git@github.com:example-org/vowen-cli.git',
    slug: 'example-org/vowen-cli',
  })

  const treeEntries = [
    `100644 blob ${VALID_SHA}\tREADME.md`,
    `100644 blob ${VALID_SHA}\tpackage.json`,
    `100644 blob ${VALID_SHA}\tsrc/index.mts`,
    `100755 blob ${VALID_SHA}\tbin/cli.mjs`,
    `100644 blob ${VALID_SHA}\tsrc/legacy.cjs`,
    `100644 blob ${VALID_SHA}\tsrc/types.cts`,
    `100644 blob ${VALID_SHA}\tsrc/app.jsx`,
    `100644 blob ${VALID_SHA}\tsrc/view.tsx`,
    `100644 blob ${VALID_SHA}\tsrc/util.ts`,
    `100644 blob ${VALID_SHA}\tsrc/plain.js`,
    `120000 blob ${VALID_SHA}\tignored-symlink.txt`,
  ].join('\0')

  const fileContents: Record<string, string> = {
    'bin/cli.mjs': '#!/usr/bin/env node\nconsole.log(1)\n',
    'src/app.jsx': 'export const App = () => <div />\n',
    'src/index.mts': 'export const x: number = 1\n',
    'src/legacy.cjs': 'module.exports = 1\n',
    'src/plain.js': 'export const p = 1\n',
    'src/types.cts': 'export type T = string\n',
    'src/util.ts': 'export const u = 1\n',
    'src/view.tsx': 'export const View = () => <span />\n',
  }

  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: `${VALID_SHA}\n` }
    }
    if (args[0] === 'ls-tree') {
      return { status: 0, stdout: `${treeEntries}\0` }
    }
    if (args[0] === 'show') {
      const spec = args[1] ?? ''
      const filePath = spec.slice(`${VALID_SHA}:`.length)
      return { status: 0, stdout: fileContents[filePath] ?? '' }
    }
    return { status: 1, stdout: '' }
  }

  const snapshot = captureConsumerSource()
  assert.equal(snapshot.schemaVersion, 1)
  assert.equal(snapshot.repo, 'vowen-cli')
  assert.equal(snapshot.slug, 'example-org/vowen-cli')
  assert.equal(snapshot.revision, VALID_SHA)
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.files.length, 8)
  assert.deepEqual(
    snapshot.files.map(f => f.path),
    [
      'src/index.mts',
      'bin/cli.mjs',
      'src/legacy.cjs',
      'src/types.cts',
      'src/app.jsx',
      'src/view.tsx',
      'src/util.ts',
      'src/plain.js',
    ],
  )
  assert.equal(snapshot.files[0]!.text, 'export const x: number = 1\n')
  assert.equal(Object.getPrototypeOf(snapshot.files[0]), null)
  assert.equal(mockState.gitCalls[0]!.options?.['cwd'], repoRoot)
  assert.equal(mockState.gitCalls[0]!.options?.['maxBuffer'], 64 * 1024 * 1024)
})

test('main writes snapshot inside repo cache and rejects escaping cache symlink', t => {
  const { cacheDir, outsideDir, repoRoot } = setupTempRepo(t)
  mockState.membershipHandler = () => ({
    member: true,
    originUrl: 'git@github.com:example-org/vowen-cli.git',
    slug: 'example-org/vowen-cli',
  })
  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: `${VALID_SHA}\n` }
    }
    if (args[0] === 'ls-tree') {
      return { status: 0, stdout: `100644 blob ${VALID_SHA}\tsrc/a.mts\0` }
    }
    if (args[0] === 'show') {
      return { status: 0, stdout: 'export const a = 1\n' }
    }
    return { status: 1, stdout: '' }
  }

  main()
  const outPath = path.join(cacheDir, 'consumer-evidence', 'vowen-cli.json')
  assert.equal(existsSync(outPath), true)
  const written = readFileSync(outPath, 'utf8')
  assert.equal(written.endsWith('\n'), true)
  const parsed = JSON.parse(written) as Record<string, unknown>
  assert.equal(parsed['repo'], 'vowen-cli')
  assert.equal(parsed['revision'], VALID_SHA)

  // Replace cache dir with a symlink escaping the repository.
  rmSync(cacheDir, { recursive: true, force: true })
  mkdirSync(path.dirname(cacheDir), { recursive: true })
  symlinkSync(outsideDir, cacheDir)
  assert.ok(repoRoot.length > 0)

  assert.throws(() => main(), /Consumer output escapes the repository/)
})

test('CLI entrypoint responds to --describe, --help, --json, and fails soft on error', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-consumer-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repoRoot = path.join(dir, 'repo')
  const cacheDir = path.join(repoRoot, '.cache', 'vowen')
  mkdirSync(repoRoot, { recursive: true })

  const pathsMock = path.join(dir, 'paths.mjs')
  const gitMock = path.join(dir, 'git.mjs')
  const membershipMock = path.join(dir, 'membership.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(repoRoot)}
export const VOWEN_CACHE_DIR = ${JSON.stringify(cacheDir)}
`,
  )
  writeFileSync(
    gitMock,
    `export function gitSync(args) {
  if (args[0] === 'rev-parse') {
    return { status: 0, stdout: ${JSON.stringify(`${VALID_SHA}\n`)} }
  }
  if (args[0] === 'ls-tree') {
    return { status: 0, stdout: ${JSON.stringify(`100644 blob ${VALID_SHA}\\tsrc/entry.mts\\0`)} }
  }
  if (args[0] === 'show') {
    return { status: 0, stdout: 'export const entry = true\\n' }
  }
  return { status: 1, stdout: '' }
}
`,
  )
  writeFileSync(
    membershipMock,
    `export function probeMembership() {
  if (process.env.TEST_MEMBER === '0') {
    return { member: false, originUrl: undefined, slug: undefined }
  }
  return {
    member: true,
    originUrl: 'git@github.com:example-org/vowen-cli.git',
    slug: 'example-org/vowen-cli',
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/audit/consumer-source.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(gitMock).href)} }
      }
      if (specifier === '../member/vowen-membership.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(membershipMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const desc = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(desc.status, 0, desc.stderr)
  assert.match(desc.stdout, /captures committed consumer source/)

  const help = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /Usage: pnpm run audit:consumer-source/)

  const okRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_MEMBER: '1' },
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  const resultJson = JSON.parse(okRun.stdout) as Record<string, unknown>
  assert.equal(resultJson['ok'], true)
  assert.equal(resultJson['exitCode'], 0)
  assert.equal(
    existsSync(path.join(cacheDir, 'consumer-evidence', 'vowen-cli.json')),
    true,
  )

  const failRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_MEMBER: '0' },
    },
  )
  assert.equal(failRun.status, 1)
  assert.match(failRun.stderr, /Consumer identity is unverified/)
})

test.after(() => {
  hooks.deregister()
})
