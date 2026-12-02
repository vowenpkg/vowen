import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface RunMockState {
  spawn?:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => Promise<{ code: number | null }>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.odai.run.test.mocks')
const mockState: RunMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ODAI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai/odai')
const TARGET_PATH = path.join(ODAI_DIR, 'run.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/process/child-process.mts'),
).href
const MOCK_QUERY = '?odai-run-mock=1'

const CHILD_PROCESS_WRAPPER = `
const state = globalThis[Symbol.for('vowen.odai.run.test.mocks')]
export async function spawn(command, args, options) {
  if (state.spawn) {
    return state.spawn(command, args, options)
  }
  return { code: 0 }
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_PROCESS_WRAPPER,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } = await import('../../../../../.vowen/scripts/ai/odai/run.mts')

describe('odai/run', () => {
  beforeEach(() => {
    mockState.spawn = undefined
  })

  it('rejects missing or unsupported commands', async () => {
    await assert.rejects(() => main([]), /Unsupported odai command/u)
    await assert.rejects(() => main(['unknown']), /Unsupported odai command/u)
  })

  it('forwards valid commands to odai and maps exit codes', async () => {
    const calls: Array<{
      args: readonly string[]
      command: string
      options: Record<string, unknown>
    }> = []
    mockState.spawn = async (command, args, options) => {
      calls.push({ command, args, options })
      return { code: 0 }
    }

    assert.equal(await main(['cache', '--dry-run']), 0)
    assert.deepEqual(calls, [
      {
        command: 'odai',
        args: ['cache', '--dry-run'],
        options: { stdio: 'inherit', throws: false, timeout: 35 * 60_000 },
      },
    ])

    mockState.spawn = async () => ({ code: 3 })
    assert.equal(await main(['diagnose']), 3)

    mockState.spawn = async () => ({ code: null })
    assert.equal(await main(['diagnose']), 1)
  })

  it('wraps spawn failures with a contextual error', async () => {
    const rootCause = new Error('ENOENT')
    mockState.spawn = async () => {
      throw rootCause
    }

    await assert.rejects(
      () => main(['cache']),
      error => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /The odai command could not run/u)
        assert.equal(error.cause, rootCause)
        return true
      },
    )
  })

  it('executes the CLI entrypoint in a subprocess with and without --json', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-run-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const preloadPath = path.join(dir, 'preload.mjs')
    const logPath = path.join(dir, 'spawn-calls.json')
    writeFileSync(
      preloadPath,
      `import { appendFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TARGET_URL)}
const childProcessUrl = ${JSON.stringify(CHILD_PROCESS_URL)}
const mockUrl = 'vowen-mock://odai-run/child-process.mts'
const wrapper = \`
import { appendFileSync } from 'node:fs'
export async function spawn(command, args) {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ command, args }) + '\\\\n')
  return { code: 0 }
}
\`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === childProcessUrl) {
        return { format: 'module', shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return { format: 'module', shortCircuit: true, source: wrapper }
    }
    return nextLoad(url, context)
  },
})
`,
    )

    const describeRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, TARGET_PATH, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    assert.match(describeRes.stdout, /invokes odai-owned cache diagnostics/u)

    const plainRes = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(preloadPath).href,
        TARGET_PATH,
        'diagnose',
        '--fast',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(plainRes.status, 0, plainRes.stderr)

    const jsonRes = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(preloadPath).href,
        TARGET_PATH,
        'cache',
        '--json',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(jsonRes.status, 0, jsonRes.stderr)

    const recorded = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { command: string; args: string[] })
    assert.deepEqual(recorded, [
      { command: 'odai', args: ['diagnose', '--fast'] },
      { command: 'odai', args: ['cache', '--json'] },
    ])
  })
})
