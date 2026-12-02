import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/agents-have-rule-citations.mts',
    import.meta.url,
  ),
)

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-citations-'))
after(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

interface LogEntry {
  level: 'fail' | 'log' | 'warn'
  message: string
}

interface MockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.agentsHaveRuleCitationsMocks')
const mockState: MockState = {
  debugCalls: [],
  logs: [],
  repoRoot: tmpRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:citations-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.agentsHaveRuleCitationsMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:citations-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.agentsHaveRuleCitationsMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:citations-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.agentsHaveRuleCitationsMocks')]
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
        '/.vowen/scripts/check/agents-have-rule-citations.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:citations-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:citations-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:citations-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { agentsMissingCitation, main } =
  await import('../../../../.vowen/scripts/check/agents-have-rule-citations.mts')

after(() => {
  hooks.deregister()
})

function resetAgentsDir(): string {
  const agentsDir = path.join(tmpRoot, '.claude', 'agents', 'vowen')
  rmSync(path.join(tmpRoot, '.claude'), { recursive: true, force: true })
  return agentsDir
}

describe('agents-have-rule-citations', () => {
  it('detects missing citations while accepting AGENTS.md and docs/vowen/agents.md/', () => {
    assert.deepEqual(agentsMissingCitation([]), [])
    assert.deepEqual(
      agentsMissingCitation([
        { name: 'ok-agents.md', body: 'Read AGENTS.md before acting.' },
        {
          name: 'ok-docs.md',
          body: 'See docs/vowen/agents.md/git.md for rules.',
        },
        { name: 'missing.md', body: 'No rules mentioned here.' },
      ]),
      ['missing.md'],
    )
  })

  it('logs and exits cleanly when .claude/agents/vowen is absent, respecting --quiet', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      resetAgentsDir()
    })

    resetAgentsDir()
    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH]
    process.exitCode = undefined
    main()
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message: 'agents-have-rule-citations: no vowen agents here.',
      },
    ])

    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH, '--quiet']
    main()
    assert.deepEqual(mockState.logs, [])
  })

  it('passes when all .md agents cite rules, ignoring non-.md files and respecting --quiet', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      resetAgentsDir()
    })

    const agentsDir = resetAgentsDir()
    mkdirSync(agentsDir, { recursive: true })
    writeFileSync(path.join(agentsDir, 'a.md'), 'Follow AGENTS.md.', 'utf8')
    writeFileSync(path.join(agentsDir, 'notes.txt'), 'Uncited non-md', 'utf8')

    mockState.debugCalls.length = 0
    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH]
    process.exitCode = undefined
    main()
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /all 1 vowen agent definition\(s\) cite the rules\./,
    )

    mockState.debugCalls.length = 0
    process.argv = ['node', TARGET_PATH, '--quiet']
    main()
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('warns when missing citations are below the tech-debt limit', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      resetAgentsDir()
    })

    const agentsDir = resetAgentsDir()
    mkdirSync(agentsDir, { recursive: true })
    writeFileSync(path.join(agentsDir, 'bad.md'), 'No citation.', 'utf8')

    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH]
    process.exitCode = undefined
    main()
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'warn')
    assert.match(mockState.logs[0]!.message, /1 vowen agent definition\(s\)/)
    assert.match(mockState.logs[0]!.message, /\.claude\/agents\/vowen\/bad\.md/)
    assert.equal(process.exitCode, undefined)
  })

  it('fails with exitCode 1 when missing citations reach the tech-debt limit', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      resetAgentsDir()
    })

    const agentsDir = resetAgentsDir()
    mkdirSync(agentsDir, { recursive: true })
    for (let i = 0; i < 25; i += 1) {
      writeFileSync(
        path.join(agentsDir, `bad-${String(i).padStart(2, '0')}.md`),
        'No citation.',
        'utf8',
      )
    }

    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH]
    process.exitCode = undefined
    main()
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'fail')
    assert.match(mockState.logs[0]!.message, /25 vowen agent definition\(s\)/)
    assert.equal(process.exitCode, 1)
  })

  it('exits 0 on --help when executed as CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /agents-have-rule-citations\.mts/)
  })
})
