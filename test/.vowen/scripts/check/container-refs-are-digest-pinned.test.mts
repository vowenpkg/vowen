import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-container-refs-'))

const MOCK_KEY = Symbol.for('vowen.test.containerRefsMocks')
const mockState = {
  debugCalls: [] as Array<{ ns: string; msg: string }>,
  logs: {
    fail: [] as string[],
    error: [] as string[],
    substep: [] as string[],
  },
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
  spawnResult: {
    status: 0,
    stdout: '',
  } as { status: number | null; stdout: string | Buffer | undefined },
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:container-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.containerRefsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:container-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.containerRefsMocks')]
          export function spawnSync() { return state.spawnResult }
        `,
      }
    }
    if (url === 'mock:container-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.containerRefsMocks')]
          export function debugNs(ns, msg) { state.debugCalls.push({ ns, msg }) }
        `,
      }
    }
    if (url === 'mock:container-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.containerRefsMocks')]
          export function getScriptLogger() {
            return {
              fail: msg => state.logs.fail.push(msg),
              error: msg => state.logs.error.push(msg),
              substep: msg => state.logs.substep.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:container-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:container-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.containerRefsMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/container-refs-are-digest-pinned.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:container-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:container-child-process' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:container-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:container-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:container-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:container-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  findMutableRefs,
  isContentAddressedTag,
  isGeneratedSource,
  listContainerSources,
  main,
  parseImageRef,
} =
  await import('../../../../.vowen/scripts/check/container-refs-are-digest-pinned.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

function resetOutput(): void {
  mockState.debugCalls.length = 0
  mockState.logs.fail.length = 0
  mockState.logs.error.length = 0
  mockState.logs.substep.length = 0
}

describe('container-refs-are-digest-pinned', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('recognizes content-addressed tags only when the final segment is >= 7 lowercase hex chars', () => {
    assert.equal(isContentAddressedTag('vowen-pack-deadbeef'), true)
    assert.equal(isContentAddressedTag('build_0123456'), true)
    assert.equal(isContentAddressedTag('rel.abcdef9'), true)
    assert.equal(isContentAddressedTag('abcdef0'), true)
    assert.equal(isContentAddressedTag('vowen-deadbe'), false)
    assert.equal(isContentAddressedTag('vowen-DEADBEF'), false)
    assert.equal(isContentAddressedTag('v1.2.3'), false)
    assert.equal(isContentAddressedTag('latest'), false)
    assert.equal(isContentAddressedTag(''), false)
  })

  it('parses image references with registry hosts, tags, content hashes, and digests', () => {
    assert.equal(parseImageRef('node:22'), undefined)
    assert.equal(parseImageRef('/org/app:1'), undefined)
    assert.equal(parseImageRef('myorg/app:1'), undefined)
    assert.equal(parseImageRef('ghcr.io/org/app'), undefined)
    assert.equal(parseImageRef('ghcr.io/org/app:'), undefined)

    assert.deepEqual(parseImageRef('`ghcr.io/org/app:latest`,;\\'), {
      immutable: false,
      labeled: true,
      ref: 'ghcr.io/org/app:latest',
    })
    assert.deepEqual(parseImageRef("'ghcr.io/org/app:pack-abcdef0'"), {
      immutable: true,
      labeled: true,
      ref: 'ghcr.io/org/app:pack-abcdef0',
    })
    assert.deepEqual(
      parseImageRef(`"ghcr.io/org/app:v1.0.0@sha256:${'a'.repeat(64)}"`),
      {
        immutable: true,
        labeled: true,
        ref: `ghcr.io/org/app:v1.0.0@sha256:${'a'.repeat(64)}`,
      },
    )
    assert.deepEqual(
      parseImageRef(`ghcr.io/org/app@sha256:${'b'.repeat(64)}`),
      {
        immutable: true,
        labeled: false,
        ref: `ghcr.io/org/app@sha256:${'b'.repeat(64)}`,
      },
    )
  })

  it('finds mutable and unlabeled refs while ignoring labeled digests and content-addressed tags', () => {
    const text = [
      `FROM ghcr.io/org/base:22@sha256:${'c'.repeat(64)}`,
      'image: ghcr.io/org/tool:vowen-pack-1234567',
      'image: ghcr.io/org/mutable:v1.2.3\r',
      `FROM ghcr.io/org/unlabeled@sha256:${'d'.repeat(64)}`,
      'echo hello world',
    ].join('\n')

    assert.deepEqual(findMutableRefs(text, 'Dockerfile'), [
      {
        file: 'Dockerfile',
        kind: 'mutable',
        line: 3,
        ref: 'ghcr.io/org/mutable:v1.2.3',
      },
      {
        file: 'Dockerfile',
        kind: 'unlabeled',
        line: 4,
        ref: `ghcr.io/org/unlabeled@sha256:${'d'.repeat(64)}`,
      },
    ])
  })

  it('identifies generated *.lock.yml sources and lists tracked container sources', () => {
    assert.equal(isGeneratedSource('.github/workflows/ci.lock.yml'), true)
    assert.equal(isGeneratedSource('.github/workflows/ci.yml'), false)

    mockState.spawnResult = { status: 1, stdout: 'Dockerfile\n' }
    assert.deepEqual(listContainerSources(tmpRoot), [])

    mockState.spawnResult = {
      status: 0,
      stdout:
        'Dockerfile\r\n.github/workflows/ci.lock.yml\r\n.github/workflows/ci.yml\r\n\r\n',
    }
    assert.deepEqual(listContainerSources(tmpRoot), [
      'Dockerfile',
      '.github/workflows/ci.yml',
    ])

    mockState.spawnResult = { status: 0, stdout: undefined }
    assert.deepEqual(listContainerSources(tmpRoot), [])
  })

  it('runs main() for clean, --quiet, missing-file, mutable-only, unlabeled-only, and mixed violations', t => {
    const originalArgv = process.argv
    t.after(() => {
      process.argv = originalArgv
    })

    const workflowsDir = path.join(tmpRoot, '.github', 'workflows')
    const dockerfilePath = path.join(tmpRoot, 'Dockerfile')
    mkdirSync(workflowsDir, { recursive: true })
    t.after(() => {
      rmSync(path.join(tmpRoot, '.github'), { recursive: true, force: true })
      rmSync(dockerfilePath, { force: true })
    })
    writeFileSync(
      dockerfilePath,
      `FROM ghcr.io/org/base:22@sha256:${'e'.repeat(64)}\n`,
      'utf8',
    )
    writeFileSync(
      path.join(workflowsDir, 'mutable.yml'),
      'image: ghcr.io/org/app:latest\n',
      'utf8',
    )
    writeFileSync(
      path.join(workflowsDir, 'unlabeled.yml'),
      `image: ghcr.io/org/app@sha256:${'f'.repeat(64)}\n`,
      'utf8',
    )

    // Clean (no --quiet) + missing file skipped
    resetOutput()
    process.argv = ['node', 'script.mts']
    mockState.spawnResult = {
      status: 0,
      stdout: 'Dockerfile\nmissing.Dockerfile\n',
    }
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    // Clean (--quiet)
    resetOutput()
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(mockState.debugCalls.length, 0)

    // Mutable only
    resetOutput()
    process.argv = ['node', 'script.mts']
    mockState.spawnResult = {
      status: 0,
      stdout: '.github/workflows/mutable.yml\n',
    }
    assert.equal(main(), 1)
    assert.equal(mockState.logs.fail.length, 1)
    assert.equal(mockState.logs.substep.length, 1)
    assert.ok(mockState.logs.error.some(line => line.includes('plain TAG')))
    assert.ok(!mockState.logs.error.some(line => line.includes('human label')))

    // Unlabeled only
    resetOutput()
    mockState.spawnResult = {
      status: 0,
      stdout: '.github/workflows/unlabeled.yml\n',
    }
    assert.equal(main(), 1)
    assert.equal(mockState.logs.substep.length, 1)
    assert.ok(!mockState.logs.error.some(line => line.includes('plain TAG')))
    assert.ok(mockState.logs.error.some(line => line.includes('human label')))

    // Both mutable and unlabeled
    resetOutput()
    mockState.spawnResult = {
      status: 0,
      stdout:
        '.github/workflows/mutable.yml\n.github/workflows/unlabeled.yml\n',
    }
    assert.equal(main(), 1)
    assert.equal(mockState.logs.substep.length, 2)
    assert.ok(mockState.logs.error.some(line => line.includes('plain TAG')))
    assert.ok(mockState.logs.error.some(line => line.includes('human label')))
  })
})
