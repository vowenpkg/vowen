import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpMainRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflow-token-'))

const MOCK_KEY = Symbol.for('vowen.test.workflowInstallsHaveToken')
const mockState = {
  errors: [] as string[],
  fails: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wihtvt-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowInstallsHaveToken')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:wihtvt-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowInstallsHaveToken')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(String(message)),
              fail: message => state.fails.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:wihtvt-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wihtvt-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowInstallsHaveToken')]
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
        '/.vowen/scripts/check/workflow-installs-have-the-vowen-token.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wihtvt-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wihtvt-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wihtvt-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wihtvt-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ORG_TOKEN_SECRET,
  SETUP_COMPOSITES,
  main,
  runsSetupComposite,
  suppliesSocketApiToken,
  unauthenticatedWorkflows,
} =
  await import('../../../../.vowen/scripts/check/workflow-installs-have-the-vowen-token.mts')

function writeWorkflow(dir: string, name: string, content: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, name), content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('workflow-installs-have-the-vowen-token', () => {
  beforeEach(() => {
    mockState.errors.length = 0
    mockState.fails.length = 0
    rmSync(path.join(tmpMainRepo, '.github'), { recursive: true, force: true })
  })

  it('exports expected constants and wires runMain when isMainModule is true', () => {
    assert.equal(ORG_TOKEN_SECRET, 'SOCKET_API_TOKEN')
    assert.deepEqual(SETUP_COMPOSITES, [
      './.github/actions/vowen/setup',
      './.github/actions/vowen/setup-and-install',
    ])
    assert.equal(mockState.runMainCalls.length, 1)
  })

  describe('suppliesSocketApiToken', () => {
    it('matches socket-api-token input and SOCKET_API_KEY env forms', () => {
      assert.equal(
        suppliesSocketApiToken(
          'socket-api-token: ${{ secrets.SOCKET_API_TOKEN }}',
        ),
        true,
      )
      assert.equal(
        suppliesSocketApiToken(
          'SOCKET_API_KEY: ${{ env.FALLBACK || secrets.SOCKET_API_TOKEN }}',
        ),
        true,
      )
      assert.equal(
        suppliesSocketApiToken('socket-api-token: ${{ secrets.OTHER }}'),
        false,
      )
      assert.equal(
        suppliesSocketApiToken(
          'socket-api-token: ${{\nsecrets.SOCKET_API_TOKEN }}',
        ),
        false,
      )
    })
  })

  describe('runsSetupComposite', () => {
    it('detects setup and setup-and-install with newline, CRLF, or EOF while rejecting prefix collisions', () => {
      assert.equal(
        runsSetupComposite('- uses: ./.github/actions/vowen/setup\n'),
        true,
      )
      assert.equal(
        runsSetupComposite('- uses: ./.github/actions/vowen/setup\r\n'),
        true,
      )
      assert.equal(
        runsSetupComposite('- uses: ./.github/actions/vowen/setup-and-install'),
        true,
      )
      assert.equal(
        runsSetupComposite('- uses: ./.github/actions/vowen/setup-odai\n'),
        false,
      )
    })
  })

  describe('unauthenticatedWorkflows', () => {
    it('returns empty array when directory does not exist', () => {
      assert.deepEqual(
        unauthenticatedWorkflows(path.join(tmpMainRepo, 'missing')),
        [],
      )
    })

    it('finds workflows running setup without token and ignores non-yaml or unreadable entries', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-token-dir-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      writeWorkflow(dir, 'README.md', 'uses: ./.github/actions/vowen/setup\n')
      mkdirSync(path.join(dir, 'unreadable.yml'), { recursive: true })
      writeWorkflow(
        dir,
        'auth-input.yml',
        'uses: ./.github/actions/vowen/setup\nsocket-api-token: ${{ secrets.SOCKET_API_TOKEN }}\n',
      )
      writeWorkflow(
        dir,
        'auth-env.yaml',
        'uses: ./.github/actions/vowen/setup-and-install\nSOCKET_API_KEY: ${{ secrets.SOCKET_API_TOKEN }}\n',
      )
      writeWorkflow(dir, 'no-setup.yml', 'uses: actions/checkout@v4\n')
      writeWorkflow(
        dir,
        'z-offender.yml',
        'uses: ./.github/actions/vowen/setup\n',
      )
      writeWorkflow(
        dir,
        'a-offender.yaml',
        'uses: ./.github/actions/vowen/setup-and-install\n',
      )

      assert.deepEqual(unauthenticatedWorkflows(dir), [
        'a-offender.yaml',
        'z-offender.yml',
      ])
    })
  })

  describe('main', () => {
    it('returns 1 and logs details when unauthenticated workflows exist', () => {
      const workflowsDir = path.join(tmpMainRepo, '.github', 'workflows')
      writeWorkflow(
        workflowsDir,
        'bad.yml',
        'uses: ./.github/actions/vowen/setup\n',
      )

      assert.equal(main(), 1)
      assert.equal(mockState.fails.length, 1)
      assert.match(mockState.fails[0]!, /install with NO Vowen token/)
      assert.match(mockState.errors.join('\n'), /x bad\.yml/)
    })

    it('returns 0 and respects --quiet when all workflows are clean', t => {
      const workflowsDir = path.join(tmpMainRepo, '.github', 'workflows')
      writeWorkflow(
        workflowsDir,
        'good.yml',
        'uses: ./.github/actions/vowen/setup\nsocket-api-token: ${{ secrets.SOCKET_API_TOKEN }}\n',
      )

      const origArgv = process.argv
      const origDebug = process.env['SOCKET_DEBUG']
      const infoCalls: unknown[][] = []
      t.mock.method(console, 'info', (...args: unknown[]) => {
        infoCalls.push(args)
      })

      try {
        process.env['SOCKET_DEBUG'] = 'vowen:check'
        process.argv = ['node', 'script.mts']
        assert.equal(mockState.runMainCalls[0]!.fn(), 0)
        assert.equal(infoCalls.length, 1)

        infoCalls.length = 0
        process.argv = ['node', 'script.mts', '--quiet']
        assert.equal(main(), 0)
        assert.equal(infoCalls.length, 0)
      } finally {
        process.argv = origArgv
        if (origDebug === undefined) {
          delete process.env['SOCKET_DEBUG']
        } else {
          process.env['SOCKET_DEBUG'] = origDebug
        }
      }
    })
  })
})
