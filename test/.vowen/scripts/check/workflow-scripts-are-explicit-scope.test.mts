import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  debugCalls: Array<{ message: string; namespace: string }>
  errorMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.workflow-scripts-are-explicit-scope.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workflow-scripts-are-explicit-scope.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-workflow-scope-init-'),
)
const mockState: MockState = {
  debugCalls: [],
  errorMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wsae-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-scripts-are-explicit-scope.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:wsae-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-scripts-are-explicit-scope.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:wsae-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-scripts-are-explicit-scope.test.mocks')]
          export function debugNs(namespace, message) {
            state.debugCalls.push({ message, namespace })
          }
        `,
      }
    }
    if (url === 'mock:wsae-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wsae-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-scripts-are-explicit-scope.test.mocks')]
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
        return { shortCircuit: true, url: 'mock:wsae-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wsae-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:wsae-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wsae-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wsae-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findImplicitScopeInvocations, main } =
  await import('../../../../.vowen/scripts/check/workflow-scripts-are-explicit-scope.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errorMessages.length = 0
  for (const entry of readdirSync(initialRepo)) {
    rmSync(path.join(initialRepo, entry), { recursive: true, force: true })
  }
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('workflow-scripts-are-explicit-scope', () => {
  it('registers entrypoint with runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(
      mockState.runMainCalls[0]?.meta.describe ?? '',
      /scope-mode vowen scripts/,
    )
    await mockState.runMainCalls[0]!.fn()
    assert.notEqual(process.exitCode, 1)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespace, 'vowen:check')
  })

  it('findImplicitScopeInvocations skips comments, non-invocations, and explicit scopes', () => {
    const yaml = [
      '# pnpm test',
      '  # node scripts/vowen/check.mts',
      'run: echo "hello"',
      'run: pnpm test:npm',
      'run: pnpm run lint:fix',
      'run: pnpm test --ci',
      'run: node scripts/vowen/test.mts --ci',
      'run: pnpm lint --all',
      'run: pnpm run check --modified',
      'run: pnpm test --staged',
      'run: node scripts/vowen/lint.mts packages/core/index.ts',
      'run: pnpm check .vowen/scripts',
    ].join('\r\n')
    assert.deepEqual(findImplicitScopeInvocations(yaml), [])
  })

  it('findImplicitScopeInvocations flags implicit-scope invocations including --ci on lint/check', () => {
    const yaml = [
      '      - run: pnpm test',
      '      - run: pnpm run lint',
      '      - run: pnpm check',
      '      - run: node scripts/vowen/test.mts',
      '      - run: node scripts/vowen/lint.mts --ci',
      '      - run: pnpm check --ci',
    ].join('\n')
    assert.deepEqual(findImplicitScopeInvocations(yaml), [
      { line: 1, text: '- run: pnpm test' },
      { line: 2, text: '- run: pnpm run lint' },
      { line: 3, text: '- run: pnpm check' },
      { line: 4, text: '- run: node scripts/vowen/test.mts' },
      { line: 5, text: '- run: node scripts/vowen/lint.mts --ci' },
      { line: 6, text: '- run: pnpm check --ci' },
    ])
  })

  it('main passes cleanly when workflow directories have only scoped commands or lock.yml files', async () => {
    const workflowsDir = path.join(initialRepo, '.github', 'workflows')
    const seedWorkflowsDir = path.join(
      initialRepo,
      'template',
      'base',
      'universal',
      '.github',
      'workflows',
    )
    mkdirSync(workflowsDir, { recursive: true })
    mkdirSync(seedWorkflowsDir, { recursive: true })

    writeFileSync(
      path.join(workflowsDir, 'ci.yml'),
      'steps:\n  - run: pnpm test --ci\n',
      'utf8',
    )
    writeFileSync(
      path.join(workflowsDir, 'generated.lock.yml'),
      'steps:\n  - run: pnpm test\n',
      'utf8',
    )
    writeFileSync(path.join(workflowsDir, 'README.md'), 'pnpm test\n', 'utf8')
    writeFileSync(
      path.join(seedWorkflowsDir, 'seed.yaml'),
      'steps:\n  - run: pnpm lint --all\n',
      'utf8',
    )

    await main()
    assert.notEqual(process.exitCode, 1)
    assert.equal(mockState.errorMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(mockState.debugCalls[0]!.message, /all name their scope/)
  })

  it('main fails with exitCode 1 and logs findings from repo and template workflows', async () => {
    const workflowsDir = path.join(initialRepo, '.github', 'workflows')
    const seedWorkflowsDir = path.join(
      initialRepo,
      'template',
      'base',
      'universal',
      '.github',
      'workflows',
    )
    mkdirSync(workflowsDir, { recursive: true })
    mkdirSync(seedWorkflowsDir, { recursive: true })

    writeFileSync(
      path.join(workflowsDir, 'b.yaml'),
      'steps:\n  - run: pnpm test\n',
      'utf8',
    )
    writeFileSync(
      path.join(workflowsDir, 'a.yml'),
      'steps:\n  - run: pnpm check\n',
      'utf8',
    )
    writeFileSync(
      path.join(seedWorkflowsDir, 'seed.yml'),
      'steps:\n  - run: pnpm lint\n',
      'utf8',
    )

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.debugCalls.length, 0)
    assert.match(mockState.errorMessages[0] ?? '', /3 finding\(s\):/)
    assert.ok(
      mockState.errorMessages.some(m =>
        m.includes('.github/workflows/a.yml:2'),
      ),
    )
    assert.ok(
      mockState.errorMessages.some(m =>
        m.includes('.github/workflows/b.yaml:2'),
      ),
    )
    assert.ok(
      mockState.errorMessages.some(m =>
        m.includes('template/base/universal/.github/workflows/seed.yml:2'),
      ),
    )
  })
})
