import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface ShedMockState {
  logs: Array<{ level: 'log' | 'success' | 'warn'; message: string }>
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number; stdout?: string | undefined }>
  strictDeleteCalls: Array<{ target: string; options: Record<string, unknown> }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-wu-shed-'))
const MOCK_KEY = Symbol.for('vowen.weeklyUpdate.shed.test.mocks')

function createDefaultState(): ShedMockState {
  return {
    logs: [],
    spawnCalls: [],
    spawnImpl: async () => ({ code: 0, stdout: '' }),
    strictDeleteCalls: [],
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = fileURLToPath(
  new URL('../../../../.vowen/scripts', import.meta.url),
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/shed-out-of-surface.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/process.mts'),
).href
const STRICT_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'fs/strict.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'logger/default.mts'),
).href
const MOCK_PREFIX = 'mock:shed-out-of-surface/'

const MOCK_MODULES = new Map<string, { mockUrl: string; source: string }>([
  [
    PATHS_URL,
    {
      mockUrl: `${MOCK_PREFIX}paths`,
      source: `export const REPO_ROOT = ${JSON.stringify(tempRoot)}\n`,
    },
  ],
  [
    PROCESS_URL,
    {
      mockUrl: `${MOCK_PREFIX}process`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.shed.test.mocks')]
export function spawn(command, args = [], options = {}) {
  s().spawnCalls.push({ command, args, options })
  return s().spawnImpl(command, args, options)
}
`,
    },
  ],
  [
    STRICT_URL,
    {
      mockUrl: `${MOCK_PREFIX}strict`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.shed.test.mocks')]
export function strictDeleteSync(target, options = {}) {
  s().strictDeleteCalls.push({ target, options })
}
`,
    },
  ],
  [
    LOGGER_URL,
    {
      mockUrl: `${MOCK_PREFIX}logger`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.shed.test.mocks')]
export function getDefaultLogger() {
  return {
    log(message) {
      s().logs.push({ level: 'log', message: String(message) })
    },
    success(message) {
      s().logs.push({ level: 'success', message: String(message) })
    },
    warn(message) {
      s().logs.push({ level: 'warn', message: String(message) })
    },
  }
}
`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_MODULES.values()].map(entry => [entry.mockUrl, entry.source]),
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mocked = MOCK_MODULES.get(resolved.url)
      if (mocked !== undefined) {
        return { shortCircuit: true, url: mocked.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  outOfSurfacePaths,
  parseAllowedFileGlobs,
  shedOutOfSurface,
  surfaceGlobToRegExp,
} =
  await import('../../../../.vowen/scripts/weekly-update/shed-out-of-surface.mts')

function writeWorkflow(content: string): void {
  const dir = path.join(tempRoot, '.github', 'workflows')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'weekly-update.md'), content, 'utf8')
}

describe('weekly-update/shed-out-of-surface', () => {
  after(() => {
    hooks.deregister()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
    rmSync(path.join(tempRoot, '.github'), { recursive: true, force: true })
  })

  it('parseAllowedFileGlobs extracts allowed-files entries and stops after block ends', () => {
    const md = [
      '---',
      'safe-outputs:',
      '  create-pull-request:',
      '    allowed-files:',
      "      - 'package.json'",
      '      # comment inside list',
      '',
      "      - 'packages/*/package.json'",
      "      - '.vowen/**'",
      '    max: 1',
      "      - 'ignored/after.txt'",
      '---',
    ].join('\n')

    assert.deepEqual(parseAllowedFileGlobs(md), [
      'package.json',
      'packages/*/package.json',
      '.vowen/**',
    ])
    assert.deepEqual(parseAllowedFileGlobs('no allowed files here'), [])
  })

  it('surfaceGlobToRegExp and outOfSurfacePaths match glob dialects accurately', () => {
    const nested = surfaceGlobToRegExp('packages/**/package.json')
    assert.equal(nested.test('packages/package.json'), true)
    assert.equal(nested.test('packages/a/b/package.json'), true)
    assert.equal(nested.test('packages/a/other.json'), false)

    const trailing = surfaceGlobToRegExp('docs/**')
    assert.equal(trailing.test('docs/a/b.md'), true)

    const single = surfaceGlobToRegExp('src/*.mts?+[v1]')
    assert.equal(single.test('src/file.mts?+[v1]'), true)
    assert.equal(single.test('src/sub/file.mts?+[v1]'), false)

    assert.deepEqual(
      outOfSurfacePaths(
        ['package.json', 'packages/a/package.json', 'src/index.ts'],
        ['package.json', 'packages/*/package.json'],
      ),
      ['src/index.ts'],
    )
  })

  it('shedOutOfSurface throws when workflow source or allowed-files list is missing', async () => {
    await assert.rejects(shedOutOfSurface(), /workflow source not found/)

    writeWorkflow('title: empty\n')
    await assert.rejects(shedOutOfSurface(), /no allowed-files globs parsed/)
  })

  it('shedOutOfSurface succeeds quietly when all changes are in surface', async () => {
    writeWorkflow("allowed-files:\n  - 'package.json'\n  - 'pnpm-lock.yaml'\n")
    mockState.spawnImpl = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'merge-base') {
        return { code: 0, stdout: 'abc123\n' }
      }
      if (args[0] === 'diff') {
        return { code: 0, stdout: 'package.json\n' }
      }
      if (args[0] === 'status') {
        return { code: 0, stdout: 'M  pnpm-lock.yaml\n' }
      }
      return { code: 0, stdout: '' }
    }

    await shedOutOfSurface()
    assert.deepEqual(mockState.logs, [
      {
        level: 'success',
        message: 'shed-out-of-surface: every change is inside the PR surface.',
      },
    ])
  })

  it('shedOutOfSurface reverts committed, tracked, and untracked files and commits when staged', async () => {
    writeWorkflow("allowed-files:\n  - 'package.json'\n")
    mockState.spawnImpl = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        throw new Error('no symbolic ref')
      }
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: '' }
      }
      if (args[0] === 'merge-base') {
        return { code: 0, stdout: 'deadbeef\n' }
      }
      if (args[0] === 'diff' && args[1] === '--name-only') {
        return { code: 0, stdout: 'package.json\nsrc/at-base.ts\n' }
      }
      if (args[0] === 'status') {
        return {
          code: 0,
          stdout: 'A  src/indexed.ts\n?? src/untracked.ts\n',
        }
      }
      if (args[0] === 'cat-file') {
        if (args[2] === 'deadbeef:src/at-base.ts') {
          return { code: 0 }
        }
        throw new Error('not at base')
      }
      if (args[0] === 'ls-files') {
        if (args[2] === 'src/indexed.ts') {
          return { code: 0 }
        }
        throw new Error('not tracked')
      }
      if (args[0] === 'diff' && args[1] === '--cached') {
        throw new Error('staged changes exist')
      }
      return { code: 0, stdout: '' }
    }

    await shedOutOfSurface()

    assert.equal(
      mockState.spawnCalls.some(
        c =>
          c.args[0] === 'checkout' &&
          c.args[1] === 'deadbeef' &&
          c.args[3] === 'src/at-base.ts',
      ),
      true,
    )
    assert.equal(
      mockState.spawnCalls.some(
        c => c.args[0] === 'rm' && c.args[4] === 'src/indexed.ts',
      ),
      true,
    )
    assert.deepEqual(mockState.strictDeleteCalls, [
      {
        options: { where: 'weekly-update/shed-out-of-surface.mts' },
        target: path.join(tempRoot, 'src/untracked.ts'),
      },
    ])
    assert.equal(
      mockState.spawnCalls.some(c => c.args[0] === 'commit'),
      true,
    )
    assert.equal(mockState.logs[0]?.level, 'warn')
    assert.equal(mockState.logs.length, 4)
  })

  it('shedOutOfSurface falls back to origin/master and skips commit when nothing is staged', async () => {
    writeWorkflow("allowed-files:\n  - 'package.json'\n")
    mockState.spawnImpl = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: undefined }
      }
      if (args[0] === 'rev-parse') {
        throw new Error('no origin/main')
      }
      if (args[0] === 'merge-base') {
        assert.equal(args[2], 'refs/remotes/origin/master')
        return { code: 0, stdout: 'cafebabe' }
      }
      if (args[0] === 'diff' && args[1] === '--name-only') {
        return { code: 0, stdout: undefined }
      }
      if (args[0] === 'status') {
        return { code: 0, stdout: '?? stray.txt\n' }
      }
      if (args[0] === 'cat-file' || args[0] === 'ls-files') {
        throw new Error('missing')
      }
      if (args[0] === 'diff' && args[1] === '--cached') {
        return { code: 0 }
      }
      return { code: 0, stdout: '' }
    }

    await shedOutOfSurface()

    assert.equal(
      mockState.spawnCalls.some(c => c.args[0] === 'commit'),
      false,
    )
    assert.equal(mockState.strictDeleteCalls.length, 1)
    assert.equal(mockState.logs[0]?.level, 'warn')
  })
})
