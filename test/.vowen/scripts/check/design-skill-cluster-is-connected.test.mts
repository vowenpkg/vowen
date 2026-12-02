import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

interface DesignClusterMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.designSkillClusterMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-design-cluster-'))

const mockState: DesignClusterMockState = {
  debugCalls: [],
  errors: [],
  isMain: true,
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:design-cluster-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.designSkillClusterMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:design-cluster-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.designSkillClusterMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:design-cluster-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.designSkillClusterMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:design-cluster-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.designSkillClusterMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.errors.push(msg),
              log: msg => state.errors.push(msg),
              warn: msg => state.errors.push(msg),
              error: msg => state.errors.push(msg),
              fail: msg => state.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:design-cluster-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.designSkillClusterMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/design-skill-cluster-is-connected.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:design-cluster-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:design-cluster-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:design-cluster-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:design-cluster-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:design-cluster-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DESIGN_SKILL_CLUSTER,
  findMissingDesignSkillLinks,
  loadClusterSources,
  main,
} =
  await import('../../../../.vowen/scripts/check/design-skill-cluster-is-connected.mts')

function writeSkillCluster(
  repoRoot: string,
  overrides: Partial<Record<string, string | null>> = {},
): void {
  const skillsDir = path.join(repoRoot, '.claude', 'skills', 'vowen')
  for (const name of DESIGN_SKILL_CLUSTER) {
    const override = overrides[name]
    if (override === null) {
      continue
    }
    const dir = path.join(skillsDir, name)
    mkdirSync(dir, { recursive: true })
    const content =
      override ??
      DESIGN_SKILL_CLUSTER.filter(peer => peer !== name)
        .map(peer => `See ../${peer}/SKILL.md`)
        .join('\n')
    writeFileSync(path.join(dir, 'SKILL.md'), content, 'utf8')
  }
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('design-skill-cluster-is-connected', () => {
  beforeEach(() => {
    mockState.debugCalls.length = 0
    mockState.errors.length = 0
    process.exitCode = undefined
  })

  it('registers the entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(
      mockState.runMainCalls[0]?.meta.describe,
      'checks every interface-design cluster skill links to every peer skill',
    )
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('returns no missing links when every skill links to every peer', () => {
    const sources: Record<string, string> = {}
    for (const name of DESIGN_SKILL_CLUSTER) {
      sources[name] = DESIGN_SKILL_CLUSTER.filter(peer => peer !== name)
        .map(peer => `../${peer}/SKILL.md`)
        .join(' ')
    }
    assert.deepEqual(findMissingDesignSkillLinks(sources), [])
  })

  it('reports missing links for absent sources and incomplete custom clusters', () => {
    const cluster = ['alpha', 'beta', 'gamma'] as const
    const missing = findMissingDesignSkillLinks(
      {
        alpha: '../beta/SKILL.md',
        beta: '../alpha/SKILL.md ../gamma/SKILL.md',
      },
      cluster,
    )
    assert.deepEqual(missing, [
      { source: 'alpha', target: 'gamma' },
      { source: 'gamma', target: 'alpha' },
      { source: 'gamma', target: 'beta' },
    ])
  })

  it('loads present SKILL.md files and falls back to empty string for missing ones', t => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-design-load-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))

    writeSkillCluster(repo, {
      'designing-interfaces': '# Custom content',
      'testing-web-interfaces': null,
    })

    const loaded = loadClusterSources(repo)
    assert.equal(loaded['designing-interfaces'], '# Custom content')
    assert.equal(loaded['testing-web-interfaces'], '')
    assert.match(
      loaded['extracting-design-systems'] ?? '',
      /\.\.\/designing-interfaces\/SKILL\.md/,
    )
  })

  it('logs debug message and keeps exitCode unset when cluster is connected', async () => {
    rmSync(path.join(tempRoot, '.claude'), { recursive: true, force: true })
    writeSkillCluster(tempRoot)

    await mockState.runMainCalls[0]!.fn()

    assert.equal(mockState.errors.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.deepEqual(mockState.debugCalls[0], {
      ns: 'vowen:check',
      args: ['interface-design skill cluster is fully connected.'],
    })
    assert.equal(process.exitCode, undefined)
  })

  it('logs missing companion links and sets exitCode = 1 when cluster is disconnected', async () => {
    rmSync(path.join(tempRoot, '.claude'), { recursive: true, force: true })
    writeSkillCluster(tempRoot, {
      'designing-interfaces': 'No peer links here',
    })

    await main()

    assert.equal(process.exitCode, 1)
    assert.equal(
      mockState.errors[0],
      'interface-design skill cluster has missing companion links:',
    )
    assert.equal(mockState.errors.length, 6)
    assert.match(
      mockState.errors[1] ?? '',
      /designing-interfaces → extracting-design-systems: add \.\.\/extracting-design-systems\/SKILL\.md/,
    )
    process.exitCode = undefined
  })
})
