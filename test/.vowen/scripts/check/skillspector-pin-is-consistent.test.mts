import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  repoRoot: string
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.skillspectorPinIsConsistent')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-skillspector-pin-'))

const state: MockState = {
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/skillspector-pin-is-consistent.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?skillspector-pin-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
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
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.skillspectorPinIsConsistent')].repoRoot`,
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
          const s = globalThis[Symbol.for('vowen.test.skillspectorPinIsConsistent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, readExternalToolsSha, readLockSha, readPyprojectRev, shaAgrees } =
  await import('../../../../.vowen/scripts/check/skillspector-pin-is-consistent.mts')

const SECURITY_DIR = path.join(tempRoot, '.vowen/scripts/setup/security')
const PROJECT_DIR = path.join(SECURITY_DIR, 'skillspector')
const PYPROJECT_PATH = path.join(PROJECT_DIR, 'pyproject.toml')
const UV_LOCK_PATH = path.join(PROJECT_DIR, 'uv.lock')
const EXTERNAL_TOOLS_PATH = path.join(SECURITY_DIR, 'external-tools.json')

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

function resetSecurityFiles(): void {
  rmSync(SECURITY_DIR, { recursive: true, force: true })
}

function writeSecurityFiles(opts: {
  externalTools?: string
  pyproject?: string
  uvLock?: string
}): void {
  resetSecurityFiles()
  mkdirSync(PROJECT_DIR, { recursive: true })
  if (opts.pyproject !== undefined) {
    writeFileSync(PYPROJECT_PATH, opts.pyproject, 'utf8')
  }
  if (opts.uvLock !== undefined) {
    writeFileSync(UV_LOCK_PATH, opts.uvLock, 'utf8')
  }
  if (opts.externalTools !== undefined) {
    writeFileSync(EXTERNAL_TOOLS_PATH, opts.externalTools, 'utf8')
  }
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('skillspector-pin-is-consistent', () => {
  afterEach(() => {
    resetSecurityFiles()
  })

  it('validates full 40-char lowercase hex SHAs in shaAgrees', () => {
    assert.equal(shaAgrees(SHA_A, SHA_A), true)
    assert.equal(shaAgrees(SHA_A, SHA_B), false)
    assert.equal(shaAgrees('a'.repeat(39), 'a'.repeat(39)), false)
    assert.equal(shaAgrees('A'.repeat(40), 'A'.repeat(40)), false)
  })

  it('parses SHAs from external-tools.json, pyproject.toml, and uv.lock', () => {
    assert.equal(
      readExternalToolsSha(
        JSON.stringify({ tools: { skillspector: { version: SHA_A } } }),
      ),
      SHA_A,
    )
    assert.equal(readExternalToolsSha('{}'), undefined)
    assert.equal(readExternalToolsSha('{not-json'), undefined)

    assert.equal(
      readPyprojectRev(
        `[tool.uv.sources]\nskillspector = { git = "https://example.com/repo.git", rev = "${SHA_A}" }\n`,
      ),
      SHA_A,
    )
    assert.equal(readPyprojectRev('[project]\nname = "demo"\n'), undefined)
    assert.equal(
      readPyprojectRev("skillspector = { git = 'x', rev = 'unquoted' }\n"),
      undefined,
    )

    assert.equal(
      readLockSha(
        [
          '[[package]]',
          'name = "other"',
          'source = { git = "https://example.com/other.git#1111" }',
          '[[package]]',
          'name = "skillspector"',
          `source = { git = "https://example.com/skillspector.git?rev=aaaa#${SHA_A}" }`,
        ].join('\n'),
      ),
      SHA_A,
    )
    assert.equal(
      readLockSha(
        [
          '[[package]]',
          'name = "skillspector"',
          '[[package]]',
          'name = "other"',
          `source = { git = "https://example.com/other.git#${SHA_B}" }`,
        ].join('\n'),
      ),
      undefined,
    )
  })

  it('main covers absent project, incomplete project, missing fields, mismatches, and consistent pass', t => {
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      assert.equal(state.runMainCalls.length, 1)
      assert.match(state.runMainCalls[0]!.meta.describe, /SkillSpector SHA pin/)
      assert.equal(state.runMainCalls[0]!.meta.json, 'result')

      // 1. No pyproject.toml -> vacuous pass via runMain entrypoint fn.
      assert.equal(state.runMainCalls[0]!.fn(), 0)
      assert.match(stdoutChunks.join(''), /no SkillSpector uv project \(n\/a\)/)

      // 2. Incomplete project: missing uv.lock, then missing external-tools.json.
      stdoutChunks.length = 0
      stderrChunks.length = 0
      writeSecurityFiles({ pyproject: 'skillspector = { rev = "x" }\n' })
      assert.equal(main(), 1)
      assert.match(stderrChunks.join(''), /project present but incomplete/)

      stderrChunks.length = 0
      writeSecurityFiles({
        pyproject: 'skillspector = { rev = "x" }\n',
        uvLock: '[[package]]\n',
      })
      assert.equal(main(), 1)
      assert.match(stderrChunks.join(''), /project present but incomplete/)

      // 3. Missing external-tools.json skillspector.version.
      stderrChunks.length = 0
      writeSecurityFiles({
        externalTools: '{}',
        pyproject: `skillspector = { rev = "${SHA_A}" }\n`,
        uvLock: `[[package]]\nname = "skillspector"\nsource = { git = "x#${SHA_A}" }\n`,
      })
      assert.equal(main(), 1)
      assert.match(stderrChunks.join(''), /has no skillspector\.version/)

      // 4. Missing pyproject.toml rev.
      stderrChunks.length = 0
      writeSecurityFiles({
        externalTools: JSON.stringify({
          tools: { skillspector: { version: SHA_A } },
        }),
        pyproject: '[project]\nname = "skillspector"\n',
        uvLock: `[[package]]\nname = "skillspector"\nsource = { git = "x#${SHA_A}" }\n`,
      })
      assert.equal(main(), 1)
      assert.match(stderrChunks.join(''), /has no skillspector rev/)

      // 5. Missing uv.lock resolved SHA.
      stderrChunks.length = 0
      writeSecurityFiles({
        externalTools: JSON.stringify({
          tools: { skillspector: { version: SHA_A } },
        }),
        pyproject: `skillspector = { rev = "${SHA_A}" }\n`,
        uvLock: '[[package]]\nname = "skillspector"\n',
      })
      assert.equal(main(), 1)
      assert.match(
        stderrChunks.join(''),
        /has no resolved skillspector git SHA/,
      )

      // 6. Divergent pyproject only.
      stderrChunks.length = 0
      writeSecurityFiles({
        externalTools: JSON.stringify({
          tools: { skillspector: { version: SHA_A } },
        }),
        pyproject: `skillspector = { rev = "${SHA_B}" }\n`,
        uvLock: `[[package]]\nname = "skillspector"\nsource = { git = "x#${SHA_A}" }\n`,
      })
      assert.equal(main(), 1)
      assert.match(
        stderrChunks.join(''),
        /pyproject\.toml\s+rev:\s+b{40}\s+← MISMATCH/,
      )
      assert.doesNotMatch(stderrChunks.join(''), /uv\.lock.*← MISMATCH/)

      // 7. Divergent uv.lock only.
      stderrChunks.length = 0
      writeSecurityFiles({
        externalTools: JSON.stringify({
          tools: { skillspector: { version: SHA_A } },
        }),
        pyproject: `skillspector = { rev = "${SHA_A}" }\n`,
        uvLock: `[[package]]\nname = "skillspector"\nsource = { git = "x#${SHA_C}" }\n`,
      })
      assert.equal(main(), 1)
      assert.doesNotMatch(stderrChunks.join(''), /pyproject\.toml.*← MISMATCH/)
      assert.match(
        stderrChunks.join(''),
        /uv\.lock\s+SHA:\s+c{40}\s+← MISMATCH/,
      )

      // 8. All three match -> pass.
      stdoutChunks.length = 0
      stderrChunks.length = 0
      writeSecurityFiles({
        externalTools: JSON.stringify({
          tools: { skillspector: { version: SHA_A } },
        }),
        pyproject: `skillspector = { rev = "${SHA_A}" }\n`,
        uvLock: `[[package]]\nname = "skillspector"\nsource = { git = "x#${SHA_A}" }\n`,
      })
      assert.equal(main(), 0)
      assert.match(
        stdoutChunks.join(''),
        new RegExp(`pin ${SHA_A} agrees across all three records`),
      )
      assert.equal(stderrChunks.length, 0)
    } finally {
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }
  })
})
