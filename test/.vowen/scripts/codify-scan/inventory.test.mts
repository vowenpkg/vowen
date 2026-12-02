import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildInventory,
  main,
  splitHooks,
} from '../../../../.vowen/scripts/codify-scan/inventory.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/codify-scan/inventory.mts',
    import.meta.url,
  ),
)

function createMockInventoryHook(dir: string): string {
  const hookPath = path.join(dir, 'inventory-hook.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
import process from 'node:process'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/lib/enforcer-inventory.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function collectHookEnforcers(repoRoot) {
            return new Set(['z-guard', 'a-guard', 'b-nudge', 'setup-signing'])
          }
          export function collectLintRules(repoRoot) {
            return {
              vowenRules: new Set(['no-foo', 'alpha-rule']),
              tsRules: new Set(['no-explicit-any', 'ban-types']),
            }
          }
          export function collectScriptPaths(repoRoot) {
            return new Set([
              'vowen/check/z-check.mts',
              'check/a-check.mts',
              'repo/sync.mts',
            ])
          }
          export function collectVowenDocs(repoRoot) {
            return [repoRoot + '/docs/vowen/agents.md/b.md', repoRoot + '/docs/vowen/agents.md/a.md']
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )
  return hookPath
}

test('splitHooks groups guard, nudge, and installer names into sorted buckets', () => {
  assert.deepEqual(splitHooks([]), {
    guards: [],
    installers: [],
    reminders: [],
  })

  assert.deepEqual(
    splitHooks([
      'z-guard',
      'a-guard',
      'b-nudge',
      'a-nudge',
      'setup-signing',
      'alpha-installer',
    ]),
    {
      guards: ['a-guard', 'z-guard'],
      installers: ['alpha-installer', 'setup-signing'],
      reminders: ['a-nudge', 'b-nudge'],
    },
  )
})

test('buildInventory throws TypeError when collectLintRules lacks vowenRules', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codify-inventory-raw-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(() => buildInventory(dir), {
    message: /vowenRules/,
    name: 'TypeError',
  })
})

test('main writes error to stderr and sets exitCode 1 when --repo-root does not exist', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codify-inventory-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const missingRoot = path.join(dir, 'does-not-exist')

  const origArgv = process.argv
  const origExitCode = process.exitCode
  const stderrChunks: string[] = []
  mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })
  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
    mock.restoreAll()
  })

  process.argv = ['node', SCRIPT_PATH, '--repo-root', missingRoot]
  process.exitCode = undefined
  main()

  assert.equal(process.exitCode, 1)
  assert.deepEqual(stderrChunks, [
    `repo root not found: ${path.resolve(missingRoot)}\n`,
  ])
})

test('CLI entrypoint handles --describe, --help, and missing --repo-root', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codify-inventory-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const missingRoot = path.join(dir, 'missing')

  const describeRes = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeRes.status, 0)
  assert.match(describeRes.stdout, /enforcement-surface inventory/)

  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0)
  assert.match(helpRes.stdout, /--repo-root <path>/)

  const missingRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--repo-root', missingRoot],
    { encoding: 'utf8' },
  )
  assert.equal(missingRes.status, 1)
  assert.equal(
    missingRes.stderr,
    `repo root not found: ${path.resolve(missingRoot)}\n`,
  )
})

test('CLI entrypoint emits sorted JSON inventory with --repo-root and default REPO_ROOT', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codify-inventory-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })
  const hookPath = createMockInventoryHook(dir)

  const customOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--repo-root', repoDir],
    { encoding: 'utf8' },
  )
  const parsedCustom = JSON.parse(customOut) as {
    checks: string[]
    hooks: {
      guards: string[]
      installers: string[]
      reminders: string[]
    }
    lintRules: {
      socket: string[]
      typescript: string[]
    }
    scripts: string[]
    vowenDocs: string[]
  }
  assert.deepEqual(parsedCustom, {
    checks: ['check/a-check.mts', 'vowen/check/z-check.mts'],
    hooks: {
      guards: ['a-guard', 'z-guard'],
      installers: ['setup-signing'],
      reminders: ['b-nudge'],
    },
    lintRules: {
      socket: ['alpha-rule', 'no-foo'],
      typescript: ['ban-types', 'no-explicit-any'],
    },
    scripts: ['check/a-check.mts', 'repo/sync.mts', 'vowen/check/z-check.mts'],
    vowenDocs: [
      `${repoDir}/docs/vowen/agents.md/a.md`,
      `${repoDir}/docs/vowen/agents.md/b.md`,
    ],
  })

  const defaultOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  const parsedDefault = JSON.parse(defaultOut) as typeof parsedCustom
  assert.equal(parsedDefault.checks.length, 2)
  assert.ok(parsedDefault.vowenDocs[0]!.endsWith('/docs/vowen/agents.md/a.md'))
})
