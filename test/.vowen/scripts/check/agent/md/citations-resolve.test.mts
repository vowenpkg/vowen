import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface CitationsMockState {
  debugs: Array<{ namespace: string; args: unknown[] }>
  errors: string[]
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.citationsResolveMocks')
const mockState: CitationsMockState = {
  debugs: [],
  errors: [],
  logs: [],
  repoRoot: '/tmp/nonexistent-repo-root',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cr-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.citationsResolveMocks')]
          export let REPO_ROOT = state.repoRoot
          export function __setRepoRoot(nextRoot) {
            state.repoRoot = nextRoot
            REPO_ROOT = nextRoot
          }
        `,
      }
    }
    if (url === 'mock:cr-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.citationsResolveMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(message),
              error: message => state.errors.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:cr-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.citationsResolveMocks')]
          export function debugNs(namespace, ...args) {
            state.debugs.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:cr-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:cr-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.citationsResolveMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/agent/md/citations-resolve.mts',
      )
    ) {
      if (specifier === '../../../paths.mts') {
        return { shortCircuit: true, url: 'mock:cr-paths' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cr-script-output' }
      }
      if (specifier === '../../debug.mts') {
        return { shortCircuit: true, url: 'mock:cr-debug' }
      }
      if (specifier === '../../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cr-is-main' }
      }
      if (specifier === '../../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cr-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mockPaths = (await import('mock:cr-paths' as string)) as {
  __setRepoRoot: (dir: string) => void
}
const {
  citedHooks,
  citedRules,
  citedSkills,
  expandNames,
  findHookCitationFailures,
  findRuleCitationFailures,
  findSkillCitationFailures,
  main,
  readCitationInventory,
} =
  await import('../../../../../../.vowen/scripts/check/agent/md/citations-resolve.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(repoRoot: string): void {
  mockState.debugs.length = 0
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockPaths.__setRepoRoot(repoRoot)
}

test('expandNames handles brace lists and plain names', () => {
  assert.deepEqual(expandNames('hook-a'), ['hook-a'])
  assert.deepEqual(expandNames('{hook-a, hook-b, , hook-c}'), [
    'hook-a',
    'hook-b',
    'hook-c',
  ])
})

test('citedHooks, citedRules, and citedSkills extract and deduplicate citations', () => {
  const doc = [
    'Use `.claude/hooks/vowen/alpha/` and `.claude/hooks/repo/{beta,gamma}/`.',
    'Rules: `socket/rule-one`, `socket/rule-two`, and `socket/rule-one`.',
    'Skills: /vowen:skill-a, `/vowen:skill-b`, and /vowen:skill-a.',
  ].join('\n')

  assert.deepEqual(citedHooks(doc), [
    { segment: 'vowen', name: 'alpha' },
    { segment: 'repo', name: 'beta' },
    { segment: 'repo', name: 'gamma' },
  ])
  assert.deepEqual(citedRules(doc), ['rule-one', 'rule-two'])
  assert.deepEqual(citedSkills(doc), ['skill-a', 'skill-b'])
})

test('readCitationInventory reads existing dirs and returns empty sets for missing dirs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cr-inv-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Empty repo -> catch path in listDirNames
  const empty = readCitationInventory(dir)
  assert.equal(empty.vowenHooks.size, 0)
  assert.equal(empty.vowenSkills.size, 0)
  assert.equal(empty.repoHooks.size, 0)
  assert.equal(empty.rules.size, 0)

  // Populated repo
  mkdirSync(path.join(dir, '.claude/hooks/vowen/hook-one'), { recursive: true })
  writeFileSync(path.join(dir, '.claude/hooks/vowen/not-a-dir.txt'), '')
  mkdirSync(path.join(dir, '.claude/hooks/repo/repo-hook'), { recursive: true })
  mkdirSync(path.join(dir, '.claude/skills/vowen/valid-skill'), {
    recursive: true,
  })
  writeFileSync(
    path.join(dir, '.claude/skills/vowen/valid-skill/SKILL.md'),
    '# skill',
  )
  mkdirSync(path.join(dir, '.claude/skills/vowen/incomplete-skill'), {
    recursive: true,
  })
  mkdirSync(path.join(dir, '.config/oxlint-plugin/vowen/no-bad-thing'), {
    recursive: true,
  })

  const populated = readCitationInventory(dir)
  assert.deepEqual([...populated.vowenHooks], ['hook-one'])
  assert.deepEqual([...populated.repoHooks], ['repo-hook'])
  assert.deepEqual([...populated.vowenSkills], ['valid-skill'])
  assert.deepEqual([...populated.rules], ['no-bad-thing'])
})

test('find*CitationFailures reports missing citations and skips empty rule/skill inventories', () => {
  const emptyInv = {
    vowenHooks: new Set(['hook-a']),
    repoHooks: new Set(['hook-b']),
    vowenSkills: new Set<string>(),
    rules: new Set<string>(),
  }
  const doc = [
    '`.claude/hooks/vowen/hook-a/` `.claude/hooks/vowen/hook-b/` `.claude/hooks/repo/missing-hook/`',
    '`socket/missing-rule` /vowen:missing-skill',
  ].join('\n')

  assert.deepEqual(findHookCitationFailures(doc, emptyInv), [
    'cited hook `.claude/hooks/repo/missing-hook/` does not exist (renamed or removed?)',
  ])
  assert.deepEqual(findRuleCitationFailures(doc, emptyInv), [])
  assert.deepEqual(findSkillCitationFailures(doc, emptyInv), [])

  const fullInv = {
    vowenHooks: new Set(['hook-a']),
    repoHooks: new Set(['hook-b']),
    vowenSkills: new Set(['present-skill']),
    rules: new Set(['present-rule']),
  }
  const fullDoc = [
    '`socket/present-rule` `socket/missing-rule`',
    '/vowen:present-skill /vowen:missing-skill',
  ].join('\n')

  assert.deepEqual(findRuleCitationFailures(fullDoc, fullInv), [
    'cited rule `vowen/missing-rule` is not a registered oxlint rule (renamed or removed?)',
  ])
  assert.deepEqual(findSkillCitationFailures(fullDoc, fullInv), [
    'cited skill `/vowen:missing-skill` has no .claude/skills/vowen/missing-skill/SKILL.md (renamed or removed?)',
  ])
})

test('main handles missing AGENTS.md, bundle-only repo, valid citations, and citation drift', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cr-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const prevExitCode = process.exitCode
  try {
    // 1. No AGENTS.md
    resetState(dir)
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.debugs, [
      { namespace: 'vowen:check', args: ['No CLAUDE.md to check.'] },
    ])

    // 2. AGENTS.md exists, no vowen hook source (bundle-only)
    writeFileSync(
      path.join(dir, 'AGENTS.md'),
      '`.claude/hooks/vowen/nonexistent/`\n',
    )
    resetState(dir)
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugs.length, 1)
    assert.match(String(mockState.debugs[0]!.args[0]), /bundle-only/)

    // 3. Vowen hook source present, citations all resolve
    mkdirSync(path.join(dir, '.claude/hooks/vowen/real-hook'), {
      recursive: true,
    })
    writeFileSync(
      path.join(dir, '.claude/hooks/vowen/real-hook/index.mts'),
      'export {}\n',
    )
    mkdirSync(path.join(dir, '.claude/skills/vowen/real-skill'), {
      recursive: true,
    })
    writeFileSync(
      path.join(dir, '.claude/skills/vowen/real-skill/SKILL.md'),
      '# skill\n',
    )
    mkdirSync(path.join(dir, '.config/oxlint-plugin/vowen/real-rule'), {
      recursive: true,
    })
    writeFileSync(
      path.join(dir, 'AGENTS.md'),
      '`.claude/hooks/vowen/real-hook/` `socket/real-rule` /vowen:real-skill\n',
    )

    resetState(dir)
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.errors, [])
    assert.equal(mockState.debugs.length, 1)
    assert.match(String(mockState.debugs[0]!.args[0]), /citations all resolve/)

    // 4. Citation drift -> logs errors and sets exitCode 1
    writeFileSync(
      path.join(dir, 'AGENTS.md'),
      '`.claude/hooks/vowen/stale-hook/` `socket/stale-rule` /vowen:stale-skill\n',
    )
    resetState(dir)
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 4)
    assert.match(mockState.errors[0]!, /CLAUDE\.md citation drift \(3\):/)
    assert.match(mockState.errors[1]!, /stale-hook/)
    assert.match(mockState.errors[2]!, /stale-rule/)
    assert.match(mockState.errors[3]!, /stale-skill/)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('entrypoint registers runMain with SCRIPT_META and invokes main()', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cr-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /CLAUDE\.md/)

  resetState(dir)
  const prevExitCode = process.exitCode
  try {
    process.exitCode = undefined
    await entry.fn()
    assert.equal(process.exitCode, undefined)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('CLI entrypoint executes in isolated child process via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cr-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL(
      '../../../../../../.vowen/scripts/check/agent/md/citations-resolve.mts',
      import.meta.url,
    ),
  )
  const pathsMock = path.join(dir, 'paths-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(dir)}\n`)
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/check/agent/md/citations-resolve.mts') &&
      specifier === '../../../paths.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(process.execPath, ['--import', preload, script], {
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
})
