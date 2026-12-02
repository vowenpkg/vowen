import assert from 'node:assert/strict'
import {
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

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MatchVowenMockState {
  debugs: Array<[string, string]>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsMatchVowen')
const state: MatchVowenMockState = {
  debugs: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/external-tools-match-vowen.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:match-vowen-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:match-vowen-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:match-vowen-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:match-vowen-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:match-vowen-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:match-vowen-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsMatchVowen')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:match-vowen-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsMatchVowen')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              error: () => {},
              warn: () => {},
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:match-vowen-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsMatchVowen')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:match-vowen-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.externalToolsMatchVowen')].isMain
          }
        `,
      }
    }
    if (url === 'mock:match-vowen-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsMatchVowen')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  checkExternalTools,
  driftedSharedTools,
  findLegacyCopy,
  findReferenceCopy,
  main,
  parseTools,
} =
  await import('../../../../.vowen/scripts/check/external-tools-match-vowen.mts')

const REF_REL = '.vowen/scripts/setup/external-tools.json'
const MEMBER_REL = '.config/repo/external-tools.json'

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-match-vowen-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('external-tools-match-vowen', () => {
  const originalArgv = [...process.argv]

  afterEach(() => {
    state.debugs = []
    state.fails = []
    process.argv = [...originalArgv]
  })

  it('parseTools parses tools maps and rejects malformed or non-object tools', () => {
    assert.deepEqual(parseTools('{"tools":{"node":{"version":"22"}}}'), {
      node: { version: '22' },
    })
    assert.equal(parseTools('{bad json'), undefined)
    assert.equal(parseTools('{}'), undefined)
    assert.equal(parseTools('{"tools":null}'), undefined)
    assert.equal(parseTools('{"tools":[]}'), undefined)
  })

  it('driftedSharedTools compares only shared keys in sorted order', () => {
    const member = {
      repoOnly: { version: '9.9.9' },
      alpha: { version: '1.0.0' },
      zeta: { version: '1.0.0' },
    }
    const vowen = {
      vowenOnly: { version: '3.0.0' },
      zeta: { version: '2.0.0' },
      alpha: { version: '1.0.0' },
    }
    assert.deepEqual(driftedSharedTools(member, vowen), ['zeta'])
    assert.deepEqual(
      driftedSharedTools({ alpha: { version: '1.0.0' } }, vowen),
      [],
    )
  })

  it('findReferenceCopy and findLegacyCopy resolve canonical and legacy paths safely', t => {
    const repoRoot = makeTempDir(t)
    const outside = makeTempDir(t)

    assert.equal(findReferenceCopy(repoRoot), undefined)
    assert.equal(findLegacyCopy(repoRoot), undefined)

    writeText(path.join(repoRoot, 'external-tools.json'), '{"tools":{}}')
    assert.equal(
      findLegacyCopy(repoRoot),
      path.join(repoRoot, 'external-tools.json'),
    )

    writeText(path.join(repoRoot, MEMBER_REL), '{"tools":{}}')
    assert.equal(findLegacyCopy(repoRoot), undefined)

    const outsideRef = path.join(outside, 'external-tools.json')
    writeText(outsideRef, '{"tools":{}}')
    const linkRef = path.join(repoRoot, REF_REL)
    mkdirSync(path.dirname(linkRef), { recursive: true })
    symlinkSync(outsideRef, linkRef)
    assert.equal(findReferenceCopy(repoRoot), undefined)

    rmSync(linkRef)
    writeText(linkRef, '{"tools":{}}')
    assert.equal(findReferenceCopy(repoRoot), linkRef)
  })

  it('checkExternalTools handles legacy, minimal, ref-only, missing-ref, symlink-escape, malformed, drifted, and matching states', t => {
    // 1. Legacy copy fails.
    const legacyRoot = makeTempDir(t)
    writeText(path.join(legacyRoot, 'external-tools.json'), '{"tools":{}}')
    assert.equal(checkExternalTools(legacyRoot), 1)
    assert.match(state.fails[0]!, /unsupported location/)

    // 2. Empty repo without member, ref, or setup action passes.
    state.fails = []
    const bareRoot = makeTempDir(t)
    assert.equal(checkExternalTools(bareRoot), 0)

    // 3. Ref-only repo: valid ref passes, malformed ref fails.
    const refOnlyRoot = makeTempDir(t)
    writeText(path.join(refOnlyRoot, REF_REL), '{"tools":{"node":{"v":"1"}}}')
    assert.equal(checkExternalTools(refOnlyRoot), 0)

    writeText(path.join(refOnlyRoot, REF_REL), '{malformed')
    assert.equal(checkExternalTools(refOnlyRoot), 1)
    assert.match(state.fails[0]!, /registry is malformed/)

    // 4. Missing ref when setup action exists (or member exists) fails.
    state.fails = []
    const setupOnlyRoot = makeTempDir(t)
    writeText(
      path.join(setupOnlyRoot, '.github/actions/setup/action.yml'),
      'name: setup\n',
    )
    assert.equal(checkExternalTools(setupOnlyRoot), 1)
    assert.match(state.fails[0]!, /configuration is unavailable/)

    // 5. Member symlink escaping repo fails even with valid ref.
    state.fails = []
    const escapeRoot = makeTempDir(t)
    const outside = makeTempDir(t)
    const outsideMember = path.join(outside, 'member.json')
    writeText(outsideMember, '{"tools":{}}')
    writeText(path.join(escapeRoot, REF_REL), '{"tools":{}}')
    mkdirSync(path.dirname(path.join(escapeRoot, MEMBER_REL)), {
      recursive: true,
    })
    symlinkSync(outsideMember, path.join(escapeRoot, MEMBER_REL))
    assert.equal(checkExternalTools(escapeRoot), 1)
    assert.match(state.fails[0]!, /remove external symlinks/)

    // 6. Malformed member or malformed ref when both exist fails.
    state.fails = []
    const malformedRoot = makeTempDir(t)
    writeText(path.join(malformedRoot, REF_REL), '{"tools":{}}')
    writeText(path.join(malformedRoot, MEMBER_REL), '{bad')
    assert.equal(checkExternalTools(malformedRoot), 1)
    assert.match(state.fails[0]!, /configuration is malformed/)
    assert.ok(state.fails[0]!.includes(MEMBER_REL))

    state.fails = []
    writeText(path.join(malformedRoot, MEMBER_REL), '{"tools":{}}')
    writeText(path.join(malformedRoot, REF_REL), '{"tools":[]}')
    assert.equal(checkExternalTools(malformedRoot), 1)
    assert.match(state.fails[0]!, /configuration is malformed/)
    assert.ok(state.fails[0]!.includes(REF_REL))

    // 7. Drifted shared tool fails.
    state.fails = []
    const driftedRoot = makeTempDir(t)
    writeText(
      path.join(driftedRoot, REF_REL),
      JSON.stringify({ tools: { pnpm: { version: '11.17.0' } } }),
    )
    writeText(
      path.join(driftedRoot, MEMBER_REL),
      JSON.stringify({ tools: { pnpm: { version: '11.8.0' } } }),
    )
    assert.equal(checkExternalTools(driftedRoot), 1)
    assert.match(state.fails[0]!, /External tools differ/)
    assert.match(state.fails[0]!, /pnpm/)

    // 8. Matching shared tools pass and respect --quiet.
    state.fails = []
    writeText(
      path.join(driftedRoot, MEMBER_REL),
      JSON.stringify({
        tools: {
          localOnly: { version: '0.1.0' },
          pnpm: { version: '11.17.0' },
        },
      }),
    )
    process.argv = ['node', 'external-tools-match-vowen.mts']
    assert.equal(checkExternalTools(driftedRoot), 0)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(state.debugs[0]![1], /shared tools match/)

    state.debugs = []
    process.argv = ['node', 'external-tools-match-vowen.mts', '--quiet']
    assert.equal(checkExternalTools(driftedRoot), 0)
    assert.equal(state.debugs.length, 0)
  })

  it('wires runMain and main() delegates to checkExternalTools(REPO_ROOT)', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const repoRoot = makeTempDir(t)
    writeText(
      path.join(repoRoot, REF_REL),
      JSON.stringify({ tools: { node: { version: '22' } } }),
    )
    writeText(
      path.join(repoRoot, MEMBER_REL),
      JSON.stringify({ tools: { node: { version: '22' } } }),
    )
    state.setRepoRoot!(repoRoot)
    process.argv = ['node', 'external-tools-match-vowen.mts', '--quiet']

    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.equal(main(), 0)
  })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})
