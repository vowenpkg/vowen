import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Alias } from 'yaml'

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  errorMessages: string[]
  failMessages: string[]
  isConsumer: boolean
  isProducer: boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: ((next: string) => void) | undefined
}

const MOCK_KEY = Symbol.for(
  'vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(
    SCRIPTS_DIR,
    'check/vowen-pack-workflow-payloads-are-fetchable.mts',
  ),
).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpwpf-init-'))
const originalArgv = [...process.argv]

const mockState: MockState = {
  debugCalls: [],
  errorMessages: [],
  failMessages: [],
  isConsumer: true,
  isProducer: false,
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vpwpf-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = next => { REPO_ROOT = next }
        `,
      }
    }
    if (url === 'mock:vpwpf-membership') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks')]
          export function isVowenPackProducer() {
            return state.isProducer
          }
        `,
      }
    }
    if (url === 'mock:vpwpf-roster') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks')]
          export function isVowenPackConsumer() {
            return state.isConsumer
          }
        `,
      }
    }
    if (url === 'mock:vpwpf-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:vpwpf-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:vpwpf-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:vpwpf-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-workflow-payloads-are-fetchable.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:vpwpf-paths' }
      }
      if (specifier === '../member/vowen-membership.mts') {
        return { shortCircuit: true, url: 'mock:vpwpf-membership' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
      ) {
        return { shortCircuit: true, url: 'mock:vpwpf-roster' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:vpwpf-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:vpwpf-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:vpwpf-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:vpwpf-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  PAYLOAD_FETCHING_COMPOSITES,
  PAYLOAD_KEY_INPUT,
  PAYLOAD_TOKEN_INPUT,
  findUnwiredSteps,
  main,
} =
  await import('../../../../.vowen/scripts/check/vowen-pack-workflow-payloads-are-fetchable.mts')

function setupWorkflowRepo(
  t: { after: (fn: () => void) => void },
  files: Record<string, string>,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpwpf-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const workflowsDir = path.join(dir, '.github/workflows')
  mkdirSync(workflowsDir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(workflowsDir, name)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  mockState.setRepoRoot?.(dir)
  return dir
}

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errorMessages.length = 0
  mockState.failMessages.length = 0
  mockState.isConsumer = true
  mockState.isProducer = false
  mockState.setRepoRoot?.(initialRepo)
  process.argv = [...originalArgv]
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('vowen-pack-workflow-payloads-are-fetchable', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    mockState.isConsumer = false
    mockState.isProducer = true
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
  })

  it('flags invalid YAML and malformed or ambiguous YAML aliases', () => {
    assert.deepEqual(findUnwiredSteps('jobs:\n  build: [unclosed', 'bad.yml'), [
      { composite: 'invalid workflow YAML', line: 1, workflow: 'bad.yml' },
    ])

    assert.deepEqual(
      findUnwiredSteps('a: &dup 1\nb: &dup 2\n', 'dup-anchor.yml'),
      [
        {
          composite: 'malformed or ambiguous YAML alias',
          line: 2,
          workflow: 'dup-anchor.yml',
        },
      ],
    )

    assert.deepEqual(findUnwiredSteps('a: *missing\n', 'missing-alias.yml'), [
      {
        composite: 'malformed or ambiguous YAML alias',
        line: 1,
        workflow: 'missing-alias.yml',
      },
    ])

    assert.deepEqual(
      findUnwiredSteps('a: &k foo\nmap:\n  ? *k\n  : bar\n', 'alias-key.yml'),
      [
        {
          composite: 'malformed or ambiguous YAML alias',
          line: 3,
          workflow: 'alias-key.yml',
        },
      ],
    )

    assert.deepEqual(
      findUnwiredSteps('base: &b\n  x: 1\nchild:\n  <<: *b\n', 'merge-key.yml'),
      [
        {
          composite: 'malformed or ambiguous YAML alias',
          line: 4,
          workflow: 'merge-key.yml',
        },
      ],
    )

    assert.deepEqual(
      findUnwiredSteps('items:\n  - *missing\n  - ok\n', 'after-problem.yml'),
      [
        {
          composite: 'malformed or ambiguous YAML alias',
          line: 2,
          workflow: 'after-problem.yml',
        },
      ],
    )

    assert.deepEqual(findUnwiredSteps('', 'empty.yml'), [])
  })

  it('handles alias resolution cycles and resolver errors defensively', t => {
    t.mock.method(Alias.prototype, 'resolve', function (this: Alias) {
      return this
    })
    assert.deepEqual(findUnwiredSteps('a: &x 1\nb: *x\n', 'cycle.yml'), [
      {
        composite: 'malformed or ambiguous YAML alias',
        line: 2,
        workflow: 'cycle.yml',
      },
    ])

    t.mock.reset()
    t.mock.method(Alias.prototype, 'resolve', () => {
      throw new Error('resolver failed')
    })
    assert.deepEqual(findUnwiredSteps('a: &x 1\nb: *x\n', 'throw.yml'), [
      {
        composite: 'malformed or ambiguous YAML alias',
        line: 2,
        workflow: 'throw.yml',
      },
    ])
  })

  it('detects obsolete payload token/key inputs and invalid uses values across steps', () => {
    const yaml = [
      'x-shared-step: &shared_step',
      `  uses: ${PAYLOAD_FETCHING_COMPOSITES[0]}`,
      '  with:',
      `    ${PAYLOAD_TOKEN_INPUT}: client-id`,
      'jobs:',
      '  build:',
      '    steps:',
      '      - uses: actions/checkout@v4',
      `      - uses: ${PAYLOAD_FETCHING_COMPOSITES[0]}`,
      `      - uses: ${PAYLOAD_FETCHING_COMPOSITES[1]}`,
      '        with:',
      '          node-version: 26',
      '      - *shared_step',
      `      - uses: ${PAYLOAD_FETCHING_COMPOSITES[1]}`,
      '        with:',
      `          ${PAYLOAD_KEY_INPUT}: pem`,
      '      - uses: { not: a-scalar }',
    ].join('\n')

    assert.deepEqual(findUnwiredSteps(yaml, 'ci.yml'), [
      {
        composite: PAYLOAD_FETCHING_COMPOSITES[0]!,
        line: 2,
        workflow: 'ci.yml',
      },
      {
        composite: PAYLOAD_FETCHING_COMPOSITES[1]!,
        line: 14,
        workflow: 'ci.yml',
      },
      {
        composite: 'invalid workflow uses value',
        line: 17,
        workflow: 'ci.yml',
      },
    ])
  })

  it('handles self-referential anchor cycles without infinite recursion', () => {
    const yaml = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - &self',
      '        uses: actions/checkout@v4',
      '        with:',
      '          next: *self',
    ].join('\n')

    assert.deepEqual(findUnwiredSteps(yaml, 'clean.yml'), [])
  })

  it('returns 0 for producer (with and without --quiet) and 1 for unrecognized checkouts', () => {
    mockState.isConsumer = false
    mockState.isProducer = true

    process.argv = ['node', 'script.mts']
    assert.equal(main(), 0)
    assert.equal(mockState.debugCalls.length, 1)

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.deepEqual(mockState.debugCalls, [])

    mockState.isProducer = false
    assert.equal(main(), 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.equal(mockState.errorMessages.length, 1)
  })

  it('ignores symlinked .github or .github/workflows directories', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpwpf-sym-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const targetDir = path.join(dir, 'real-workflows')
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(
      path.join(targetDir, 'bad.yml'),
      `steps:\n  - uses: ${PAYLOAD_FETCHING_COMPOSITES[0]}\n    with:\n      ${PAYLOAD_TOKEN_INPUT}: x\n`,
      'utf8',
    )
    mkdirSync(path.join(dir, '.github'), { recursive: true })
    symlinkSync(targetDir, path.join(dir, '.github/workflows'))
    mockState.setRepoRoot?.(dir)

    assert.equal(main(), 0)

    const dir2 = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpwpf-sym2-'))
    t.after(() => rmSync(dir2, { recursive: true, force: true }))
    const realGithub = path.join(dir2, 'real-github')
    mkdirSync(path.join(realGithub, 'workflows'), { recursive: true })
    writeFileSync(
      path.join(realGithub, 'workflows/bad.yml'),
      `steps:\n  - uses: ${PAYLOAD_FETCHING_COMPOSITES[0]}\n    with:\n      ${PAYLOAD_TOKEN_INPUT}: x\n`,
      'utf8',
    )
    symlinkSync(realGithub, path.join(dir2, '.github'))
    mockState.setRepoRoot?.(dir2)

    assert.equal(main(), 0)
  })

  it('passes for clean consumer workflows (honoring --quiet) and skips unreadable or non-yaml entries', t => {
    const dir = setupWorkflowRepo(t, {
      'a.yaml':
        'jobs:\n  ci:\n    steps:\n      - uses: ./.github/actions/vowen/checkout\n',
      'notes.txt': 'ignored',
      'subdir/nested.yml': 'ignored',
      'unreadable.yml': 'ignored',
    })
    const unreadable = path.join(dir, '.github/workflows/unreadable.yml')
    chmodSync(unreadable, 0o000)

    try {
      process.argv = ['node', 'script.mts']
      assert.equal(main(), 0)
      assert.equal(mockState.debugCalls.length, 1)
      assert.match(
        String(mockState.debugCalls[0]!.args[0]),
        /across 2 workflow/,
      )

      mockState.debugCalls.length = 0
      process.argv = ['node', 'script.mts', '--quiet']
      assert.equal(main(), 0)
      assert.deepEqual(mockState.debugCalls, [])
    } finally {
      chmodSync(unreadable, 0o644)
    }
  })

  it('returns 0 when .github/workflows directory is missing', t => {
    const emptyRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpwpf-empty-'))
    t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))
    mockState.setRepoRoot?.(emptyRepo)

    assert.equal(main(), 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(String(mockState.debugCalls[0]!.args[0]), /across 0 workflow/)
  })

  it('fails with exit 1 and lists all unwired workflow steps', t => {
    setupWorkflowRepo(t, {
      'release.yml': [
        'jobs:',
        '  release:',
        '    steps:',
        `      - uses: ${PAYLOAD_FETCHING_COMPOSITES[0]}`,
        '        with:',
        `          ${PAYLOAD_TOKEN_INPUT}: x`,
      ].join('\n'),
    })

    assert.equal(main(), 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.ok(
      mockState.errorMessages.some(msg => msg.includes('release.yml:4')),
    )
  })
})
