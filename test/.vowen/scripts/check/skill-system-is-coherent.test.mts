import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  SKILL_HANDOFFS,
  VOWEN_ONLY_SKILLS,
  VOWEN_SKILL_CATALOG,
} from '../../../../.vowen/scripts/lib/skill-system.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  ownsRelocatedTests: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setOwnsRelocatedTests?: (value: boolean) => void
  setRepoRoot?: (value: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.skillSystemIsCoherent')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-skill-system-'))

const state: MockState = {
  debugCalls: [],
  ownsRelocatedTests: true,
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/skill-system-is-coherent.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?skill-system-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.skillSystemIsCoherent')]
          export let REPO_ROOT = s.repoRoot
          export let OWNS_RELOCATED_TESTS = s.ownsRelocatedTests
          s.setRepoRoot = value => { REPO_ROOT = value }
          s.setOwnsRelocatedTests = value => { OWNS_RELOCATED_TESTS = value }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.skillSystemIsCoherent')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.skillSystemIsCoherent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findSkillSystemDefects, main } =
  await import('../../../../.vowen/scripts/check/skill-system-is-coherent.mts')

function buildCoherentSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const name of Object.keys(VOWEN_SKILL_CATALOG)) {
    const targets = SKILL_HANDOFFS[name] ?? []
    sources[name] = targets.map(target => `${target}/SKILL.md`).join('\n')
  }
  return sources
}

function writeSkillTree(
  root: string,
  sources: Readonly<Record<string, string>>,
): void {
  const skillsRoot = path.join(root, '.claude', 'skills', 'vowen')
  mkdirSync(path.join(skillsRoot, '_shared'), { recursive: true })
  for (const [name, content] of Object.entries(sources)) {
    const skillDir = path.join(skillsRoot, name)
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf8')
  }
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('skill-system-is-coherent', () => {
  afterEach(() => {
    state.debugCalls.length = 0
    state.setRepoRoot?.(tempRoot)
    state.setOwnsRelocatedTests?.(true)
    process.exitCode = undefined
  })

  it('finds no defects for coherent catalog and handoffs in vowen and member modes', () => {
    const allNames = Object.keys(VOWEN_SKILL_CATALOG)
    const sources = buildCoherentSources()

    assert.deepEqual(findSkillSystemDefects(allNames, sources, true), [])

    const memberNames = allNames.filter(
      name => !VOWEN_ONLY_SKILLS.includes(name),
    )
    assert.deepEqual(findSkillSystemDefects(memberNames, sources, false), [])
    assert.deepEqual(findSkillSystemDefects(allNames, sources, false), [])
  })

  it('reports sorted uncatalogued, missing skill, and missing handoff defects', () => {
    const allNames = Object.keys(VOWEN_SKILL_CATALOG)
    const missingSkill = allNames.find(
      name => !VOWEN_ONLY_SKILLS.includes(name),
    )
    assert.ok(missingSkill)

    const names = [
      ...allNames.filter(name => name !== missingSkill),
      'z-extra-skill',
      'a-extra-skill',
    ]
    const sources = buildCoherentSources()
    const [handoffSource, handoffTargets] = Object.entries(SKILL_HANDOFFS)[0]!
    sources[handoffSource] = ''

    const defects = findSkillSystemDefects(names, sources, true)
    assert.deepEqual(
      defects,
      [
        `missing handoff: ${handoffSource} → ${handoffTargets[0]}`,
        `missing skill: ${missingSkill}`,
        'uncatalogued skill: a-extra-skill',
        'uncatalogued skill: z-extra-skill',
      ].toSorted(),
    )
  })

  it('main logs debug on coherent tree and errors with exitCode 1 on defects', async t => {
    const okRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sys-ok-'))
    t.after(() => rmSync(okRoot, { recursive: true, force: true }))
    writeSkillTree(okRoot, buildCoherentSources())
    state.setRepoRoot?.(okRoot)

    assert.equal(state.runMainCalls.length, 1)
    assert.match(state.runMainCalls[0]!.meta.describe, /skill catalog/)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.ns, 'vowen:check')
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /catalog and handoff graph are coherent/,
    )

    const badRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sys-bad-'))
    t.after(() => rmSync(badRoot, { recursive: true, force: true }))
    const badSources = buildCoherentSources()
    const [handoffSource] = Object.entries(SKILL_HANDOFFS)[0]!
    delete badSources[handoffSource]
    writeSkillTree(badRoot, badSources)
    mkdirSync(path.join(badRoot, '.claude', 'skills', 'vowen', handoffSource), {
      recursive: true,
    })
    mkdirSync(
      path.join(badRoot, '.claude', 'skills', 'vowen', 'mystery-skill'),
      { recursive: true },
    )
    state.setRepoRoot?.(badRoot)

    const stderrChunks: string[] = []
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )
    try {
      await main()
    } finally {
      stderrMock.mock.restore()
    }

    assert.equal(process.exitCode, 1)
    const stderr = stderrChunks.join('')
    assert.match(stderr, /vowen skill-system defects:/)
    assert.match(stderr, /uncatalogued skill: mystery-skill/)
    assert.match(stderr, new RegExp(`missing handoff: ${handoffSource}`))
  })
})
