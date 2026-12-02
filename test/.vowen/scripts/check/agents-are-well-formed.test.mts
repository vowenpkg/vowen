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
    '../../../../.vowen/scripts/check/agents-are-well-formed.mts',
    import.meta.url,
  ),
)

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-agents-well-formed-'))
after(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface MockState {
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.agentsWellFormedMocks')
const mockState: MockState = {
  logs: [],
  repoRoot: tmpRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:agents-wf-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.agentsWellFormedMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:agents-wf-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.agentsWellFormedMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/agents-are-well-formed.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:agents-wf-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:agents-wf-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { AGENTS_DIR, agentDefects, main, scan } =
  await import('../../../../.vowen/scripts/check/agents-are-well-formed.mts')

after(() => {
  hooks.deregister()
})

function resetRepo(): void {
  rmSync(path.join(tmpRoot, '.claude'), { recursive: true, force: true })
  rmSync(path.join(tmpRoot, 'template'), { recursive: true, force: true })
}

function makeValidAgent(name: string): string {
  return [
    '---',
    `name: ${name}`,
    'description: Audits repository config cleanly.',
    'model: sonnet',
    'tools: Read, Grep',
    '---',
    '',
    'Read AGENTS.md and check files.',
  ].join('\n')
}

describe('agents-are-well-formed', () => {
  it('detects missing frontmatter, missing fields, mismatches, oversized description, and empty body', () => {
    const file = path.join(AGENTS_DIR, 'code-reviewer.md')
    assert.deepEqual(agentDefects(file, 'No frontmatter here'), [
      {
        file,
        reason: 'no `---` frontmatter block, so it cannot be spawned by name',
      },
    ])

    assert.deepEqual(agentDefects(file, makeValidAgent('code-reviewer')), [])

    const missingAll = agentDefects(file, '---\nother: value\n---\n\n')
    assert.equal(missingAll.length, 5)
    assert.match(missingAll[0]!.reason, /no `name:`/)
    assert.match(missingAll[1]!.reason, /no `description:`/)
    assert.match(missingAll[2]!.reason, /no `model:`/)
    assert.match(missingAll[3]!.reason, /no `tools:`/)
    assert.match(missingAll[4]!.reason, /no prompt body/)

    const longDesc = 'x'.repeat(181)
    const mismatched = agentDefects(
      file,
      [
        '---',
        'name: wrong-name',
        `description: ${longDesc}`,
        'model: sonnet',
        'tools: Read',
        '---',
        'Prompt text.',
      ].join('\n'),
    )
    assert.equal(mismatched.length, 2)
    assert.match(mismatched[0]!.reason, /does not address code-reviewer\.md/)
    assert.match(mismatched[1]!.reason, /181 chars; keep it <= 180/)
  })

  it('scans template/base/universal when present or repoRoot otherwise, skipping unreadable entries', t => {
    const localRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-agents-wf-scan-'),
    )
    t.after(() => {
      rmSync(localRoot, { recursive: true, force: true })
    })

    assert.deepEqual(scan(localRoot), [])

    const directAgentsDir = path.join(localRoot, AGENTS_DIR)
    mkdirSync(directAgentsDir, { recursive: true })
    writeFileSync(
      path.join(directAgentsDir, 'helper.md'),
      makeValidAgent('helper'),
      'utf8',
    )
    writeFileSync(path.join(directAgentsDir, 'ignored.txt'), 'not md', 'utf8')
    mkdirSync(path.join(directAgentsDir, 'dir-named.md'))
    assert.deepEqual(scan(localRoot), [])

    const templateAgentsDir = path.join(
      localRoot,
      'template',
      'base',
      'universal',
      AGENTS_DIR,
    )
    mkdirSync(templateAgentsDir, { recursive: true })
    writeFileSync(
      path.join(templateAgentsDir, 'broken.md'),
      'No frontmatter',
      'utf8',
    )
    const defects = scan(localRoot)
    assert.equal(defects.length, 1)
    assert.equal(defects[0]!.file, path.join(AGENTS_DIR, 'broken.md'))
  })

  it('logs pass summary or reports defects in main()', t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
      resetRepo()
    })

    resetRepo()
    const agentsDir = path.join(tmpRoot, AGENTS_DIR)
    mkdirSync(agentsDir, { recursive: true })
    writeFileSync(
      path.join(agentsDir, 'auditor.md'),
      makeValidAgent('auditor'),
      'utf8',
    )

    mockState.logs.length = 0
    process.exitCode = 1
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'log')
    assert.match(mockState.logs[0]!.message, /every agent declares/)

    writeFileSync(path.join(agentsDir, 'bad.md'), 'No frontmatter', 'utf8')
    mockState.logs.length = 0
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'fail')
    assert.match(mockState.logs[0]!.message, /bad\.md/)
  })

  it('exits 0 on --help when executed as CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /agents-are-well-formed\.mts/)
  })
})
