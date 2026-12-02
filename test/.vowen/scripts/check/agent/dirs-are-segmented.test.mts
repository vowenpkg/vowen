import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface DirsMockState {
  errors: string[]
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.dirsAreSegmentedMocks')
const mockState: DirsMockState = {
  errors: [],
  logs: [],
  repoRoot: '/tmp/nonexistent-repo-root',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:das-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dirsAreSegmentedMocks')]
          export let REPO_ROOT = state.repoRoot
          export function __setRepoRoot(nextRoot) {
            state.repoRoot = nextRoot
            REPO_ROOT = nextRoot
          }
        `,
      }
    }
    if (url === 'mock:das-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dirsAreSegmentedMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(message),
              error: message => state.errors.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:das-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:das-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dirsAreSegmentedMocks')]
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
        '/.vowen/scripts/check/agent/dirs-are-segmented.mts',
      )
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:das-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:das-script-output' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:das-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:das-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mockPaths = (await import('mock:das-paths' as string)) as {
  __setRepoRoot: (dir: string) => void
}
const {
  BUILTIN_VOWEN_SET,
  FLAT_TIERS,
  applyFix,
  findDanglingEntries,
  formatReport,
  getVowenSet,
  main,
} =
  await import('../../../../../.vowen/scripts/check/agent/dirs-are-segmented.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(repoRoot: string): void {
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockPaths.__setRepoRoot(repoRoot)
}

test('FLAT_TIERS and BUILTIN_VOWEN_SET expose expected defaults', () => {
  assert.deepEqual(FLAT_TIERS, ['output-styles', 'workflows'])
  assert.ok(BUILTIN_VOWEN_SET['agents']?.includes('security-reviewer'))
  assert.ok(BUILTIN_VOWEN_SET['skills']?.includes('fix'))
})

test('getVowenSet checks sibling vowen templates before falling back to BUILTIN_VOWEN_SET', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-das-vowenset-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  // Case 1: first candidate ../vowen/template/.claude/<kind>/vowen
  const ws1 = path.join(base, 'ws1')
  const repo1 = path.join(ws1, 'member')
  const tpl1 = path.join(
    ws1,
    'vowen',
    'template',
    '.claude',
    'commands',
    'vowen',
  )
  mkdirSync(repo1, { recursive: true })
  mkdirSync(tpl1, { recursive: true })
  writeFileSync(path.join(tpl1, '_shared.md'), '')
  writeFileSync(path.join(tpl1, 'alpha.md'), '')
  writeFileSync(path.join(tpl1, 'beta.md'), '')

  resetState(repo1)
  assert.deepEqual([...getVowenSet('commands')].toSorted(), ['alpha', 'beta'])

  // Case 2: second candidate ../../vowen/template/.claude/<kind>/vowen
  const ws2 = path.join(base, 'ws2')
  const repo2 = path.join(ws2, 'nested', 'member')
  const tpl2 = path.join(ws2, 'vowen', 'template', '.claude', 'skills', 'vowen')
  mkdirSync(repo2, { recursive: true })
  mkdirSync(path.join(tpl2, '_internal'), { recursive: true })
  mkdirSync(path.join(tpl2, 'custom-skill'), { recursive: true })

  resetState(repo2)
  assert.deepEqual([...getVowenSet('skills')], ['custom-skill'])

  // Case 3: fallback to BUILTIN_VOWEN_SET and empty set for unknown kinds
  const isolated = path.join(base, 'isolated', 'a', 'b')
  mkdirSync(isolated, { recursive: true })
  resetState(isolated)
  assert.deepEqual(
    [...getVowenSet('agents')],
    [...(BUILTIN_VOWEN_SET['agents'] ?? [])],
  )
  assert.deepEqual([...getVowenSet('unknown-kind')], [])
})

test('findDanglingEntries classifies dup-of-vowen, rehome-to-vowen, and move-to-repo while ignoring valid entries', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-das-find-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const repo = path.join(base, 'isolated', 'repo')
  mkdirSync(repo, { recursive: true })
  resetState(repo)

  // Agents (file-based .md):
  const agentsDir = path.join(repo, '.claude', 'agents')
  mkdirSync(path.join(agentsDir, 'vowen'), { recursive: true })
  mkdirSync(path.join(agentsDir, 'repo'), { recursive: true })
  mkdirSync(path.join(agentsDir, '_internal'), { recursive: true })
  mkdirSync(path.join(agentsDir, 'stray-dir'), { recursive: true })
  writeFileSync(path.join(agentsDir, '_ignored.md'), 'ignore')
  writeFileSync(path.join(agentsDir, 'notes.txt'), 'ignore')
  writeFileSync(path.join(agentsDir, 'vowen', 'security-reviewer.md'), 'canon')
  writeFileSync(path.join(agentsDir, 'security-reviewer.md'), 'dup')
  writeFileSync(path.join(agentsDir, 'custom-agent.md'), 'repo-only')

  // Commands (file-based .md): rehome-to-vowen
  const commandsDir = path.join(repo, '.claude', 'commands')
  mkdirSync(commandsDir, { recursive: true })
  writeFileSync(path.join(commandsDir, 'fix.md'), 'rehome')

  // Skills (dir-based): stray file ignored, dup-of-vowen, rehome-to-vowen, move-to-repo
  const skillsDir = path.join(repo, '.claude', 'skills')
  mkdirSync(path.join(skillsDir, 'vowen', 'fix'), { recursive: true })
  mkdirSync(path.join(skillsDir, 'fix'), { recursive: true })
  mkdirSync(path.join(skillsDir, 'prose'), { recursive: true })
  mkdirSync(path.join(skillsDir, 'local-skill'), { recursive: true })
  mkdirSync(path.join(skillsDir, '_shared'), { recursive: true })
  writeFileSync(path.join(skillsDir, 'stray.md'), 'ignore')

  // Hooks left absent to cover !existsSync(root)

  const entries = findDanglingEntries(repo)
  const simplified = entries
    .map(e => ({
      kind: e.kind,
      name: e.name,
      action: e.action,
      hasDest: e.dest !== undefined,
    }))
    .toSorted((a, b) =>
      `${a.kind}:${a.name}`.localeCompare(`${b.kind}:${b.name}`),
    )

  assert.deepEqual(simplified, [
    {
      kind: 'agents',
      name: 'custom-agent',
      action: 'move-to-repo',
      hasDest: true,
    },
    {
      kind: 'agents',
      name: 'security-reviewer',
      action: 'dup-of-vowen',
      hasDest: false,
    },
    { kind: 'commands', name: 'fix', action: 'rehome-to-vowen', hasDest: true },
    { kind: 'skills', name: 'fix', action: 'dup-of-vowen', hasDest: false },
    {
      kind: 'skills',
      name: 'local-skill',
      action: 'move-to-repo',
      hasDest: true,
    },
    { kind: 'skills', name: 'prose', action: 'rehome-to-vowen', hasDest: true },
  ])
})

test('formatReport formats empty and multi-kind reports with all action annotations', () => {
  assert.equal(formatReport([]), '')

  const report = formatReport([
    {
      kind: 'skills',
      name: 'dup-skill',
      src: '/repo/.claude/skills/dup-skill',
      action: 'dup-of-vowen',
    },
    {
      kind: 'skills',
      name: 'rehome-skill',
      src: '/repo/.claude/skills/rehome-skill',
      action: 'rehome-to-vowen',
      dest: '/repo/.claude/skills/vowen/rehome-skill',
    },
    {
      kind: 'agents',
      name: 'repo-agent',
      src: '/repo/.claude/agents/repo-agent.md',
      action: 'move-to-repo',
      dest: '/repo/.claude/agents/repo/repo-agent.md',
    },
  ])

  assert.match(report, /Dangling entries detected:/)
  assert.match(report, /\.claude\/skills\/:/)
  assert.match(report, /dup-skill\s+\(duplicate of vowen\/; rm\)/)
  assert.match(report, /rehome-skill\s+-> vowen\//)
  assert.match(report, /\.claude\/agents\/:/)
  assert.match(report, /repo-agent\s+-> repo\//)
  assert.match(report, /--fix/)
})

test('applyFix removes duplicates, moves rehome/repo entries, and skips entries without dest', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-das-fix-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const repo = path.join(base, 'repo')
  const dupSrc = path.join(repo, '.claude', 'skills', 'fix')
  const moveSrc = path.join(repo, '.claude', 'skills', 'local-skill')
  const moveDest = path.join(repo, '.claude', 'skills', 'repo', 'local-skill')
  mkdirSync(dupSrc, { recursive: true })
  writeFileSync(path.join(dupSrc, 'SKILL.md'), 'dup')
  mkdirSync(moveSrc, { recursive: true })
  writeFileSync(path.join(moveSrc, 'SKILL.md'), 'local')

  resetState(repo)
  await applyFix([
    { kind: 'skills', name: 'fix', src: dupSrc, action: 'dup-of-vowen' },
    {
      kind: 'skills',
      name: 'missing-dest',
      src: path.join(repo, 'missing'),
      action: 'move-to-repo',
    },
    {
      kind: 'skills',
      name: 'local-skill',
      src: moveSrc,
      action: 'move-to-repo',
      dest: moveDest,
    },
  ])

  assert.equal(existsSync(dupSrc), false)
  assert.equal(existsSync(moveSrc), false)
  assert.equal(existsSync(path.join(moveDest, 'SKILL.md')), true)
  assert.equal(mockState.logs.length, 2)
  assert.match(mockState.logs[0]!, /^\s+rm /)
  assert.match(mockState.logs[1]!, /^\s+mv /)
})

test('main handles clean repo, read-mode failures, and --fix mode', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-das-main-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const repo = path.join(base, 'isolated', 'repo')
  mkdirSync(repo, { recursive: true })

  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    // Clean repo
    resetState(repo)
    process.exitCode = undefined
    process.argv = ['node', 'dirs-are-segmented.mts']
    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.errors, [])
    assert.deepEqual(mockState.logs, [])

    // Create dangling entries
    const skillsDir = path.join(repo, '.claude', 'skills')
    mkdirSync(path.join(skillsDir, 'custom-skill'), { recursive: true })

    // Read mode
    resetState(repo)
    process.exitCode = undefined
    process.argv = ['node', 'dirs-are-segmented.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /custom-skill/)

    // Fix mode
    resetState(repo)
    process.exitCode = undefined
    process.argv = ['node', 'dirs-are-segmented.mts', '--fix']
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(existsSync(path.join(skillsDir, 'repo', 'custom-skill')), true)
    assert.match(mockState.logs[0]!, /Applying 1 fix\(es\):/)
    assert.match(mockState.logs.at(-1)!, /Done\./)
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('entrypoint registers runMain with SCRIPT_META and invokes main()', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-das-entry-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /--fix/)

  resetState(base)
  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    process.exitCode = undefined
    process.argv = ['node', 'dirs-are-segmented.mts']
    await entry.fn()
    assert.equal(process.exitCode, undefined)
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('CLI entrypoint executes in isolated child process via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-das-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/check/agent/dirs-are-segmented.mts',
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
      ctx.parentURL?.endsWith('/.vowen/scripts/check/agent/dirs-are-segmented.mts') &&
      specifier === '../../paths.mts'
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
