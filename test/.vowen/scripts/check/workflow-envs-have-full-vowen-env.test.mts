import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

import { VOWEN_ENV } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-workflow-envs-full-'),
)

const MOCK_KEY = Symbol.for('vowen.test.workflowEnvsHaveFullVowenEnv')
const mockState = {
  errors: [] as string[],
  fails: [] as string[],
  fakeModulePath: path.join(
    tmpMainRepo,
    '.vowen',
    'scripts',
    'check',
    'workflow-envs-have-full-vowen-env.mts',
  ),
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wehfve-url') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvsHaveFullVowenEnv')]
          export function fileURLToPath() {
            return state.fakeModulePath
          }
        `,
      }
    }
    if (url === 'mock:wehfve-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvsHaveFullVowenEnv')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(String(message)),
              fail: message => state.fails.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:wehfve-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wehfve-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvsHaveFullVowenEnv')]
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
        '/.vowen/scripts/check/workflow-envs-have-full-vowen-env.mts',
      )
    ) {
      if (specifier === 'node:url') {
        return { shortCircuit: true, url: 'mock:wehfve-url' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wehfve-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wehfve-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wehfve-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { collectWorkflowFiles, findWorkflowEnvDrift, main, parseTopLevelEnv } =
  await import('../../../../.vowen/scripts/check/workflow-envs-have-full-vowen-env.mts')

function fullEnvBlock(): string {
  return [
    'env:',
    ...VOWEN_ENV.map((knob, index) =>
      index % 2 === 0
        ? `  ${knob.name}: '${knob.value}'`
        : `  ${knob.name}: "${knob.value}"`,
    ),
  ].join('\n')
}

function writeWorkflow(relPath: string, content: string): void {
  const target = path.join(tmpMainRepo, relPath)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('workflow-envs-have-full-vowen-env', () => {
  beforeEach(() => {
    mockState.errors.length = 0
    mockState.fails.length = 0
    rmSync(path.join(tmpMainRepo, '.github'), { recursive: true, force: true })
    rmSync(path.join(tmpMainRepo, 'template'), { recursive: true, force: true })
  })

  it('wires runMain when isMainModule returns true', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  describe('parseTopLevelEnv', () => {
    it('returns an empty map when there is no top-level env block', () => {
      assert.equal(
        parseTopLevelEnv('jobs:\n  test:\n    env:\n      FOO: 1\n').size,
        0,
      )
    })

    it('parses quoted and unquoted entries and skips comment lines', () => {
      const yaml = [
        'name: ci',
        'env:   ',
        '  # a comment line',
        '  PLAIN: value   ',
        "  SINGLE: '1'",
        '  DOUBLE: "true"',
        'jobs:',
      ].join('\n')
      const parsed = parseTopLevelEnv(yaml)
      assert.equal(parsed.get('PLAIN'), 'value')
      assert.equal(parsed.get('SINGLE'), '1')
      assert.equal(parsed.get('DOUBLE'), 'true')
      assert.equal(parsed.size, 3)
    })
  })

  describe('findWorkflowEnvDrift', () => {
    it('returns undefined when workflow does not carry the vowen posture', () => {
      assert.equal(
        findWorkflowEnvDrift('ci.yml', 'env:\n  UNRELATED_VAR: 1\n'),
        undefined,
      )
    })

    it('returns undefined when every VOWEN_ENV knob is present with expected value', () => {
      assert.equal(
        findWorkflowEnvDrift('ci.yml', `${fullEnvBlock()}\njobs:\n`),
        undefined,
      )
    })

    it('reports missing and wrong-valued knobs when workflow opts into posture', () => {
      const firstKnob = VOWEN_ENV[0]!
      const secondKnob = VOWEN_ENV[1]!
      const yaml = ['env:', `  ${firstKnob.name}: wrong-value`, 'jobs:'].join(
        '\n',
      )
      const drift = findWorkflowEnvDrift('release.yml', yaml)
      assert.ok(drift)
      assert.equal(drift.workflow, 'release.yml')
      assert.deepEqual(drift.missing[0], {
        actual: 'wrong-value',
        expected: firstKnob.value,
        name: firstKnob.name,
      })
      assert.deepEqual(drift.missing[1], {
        actual: undefined,
        expected: secondKnob.value,
        name: secondKnob.name,
      })
    })
  })

  describe('collectWorkflowFiles', () => {
    it('returns empty array when neither workflow directory exists', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-collect-none-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      assert.deepEqual(collectWorkflowFiles(dir), [])
    })

    it('excludes non-.yml and .lock.yml files and prefers template/base/universal', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-collect-dedupe-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const liveDir = path.join(dir, '.github', 'workflows')
      const templateDir = path.join(
        dir,
        'template',
        'base',
        'universal',
        '.github',
        'workflows',
      )
      mkdirSync(liveDir, { recursive: true })
      mkdirSync(templateDir, { recursive: true })

      writeFileSync(path.join(liveDir, 'README.md'), 'ignore', 'utf8')
      writeFileSync(path.join(liveDir, 'agent.lock.yml'), 'ignore', 'utf8')
      writeFileSync(path.join(liveDir, 'shared.yml'), 'live', 'utf8')
      writeFileSync(path.join(liveDir, 'live-only.yml'), 'live', 'utf8')
      writeFileSync(path.join(templateDir, 'shared.yml'), 'template', 'utf8')
      writeFileSync(
        path.join(templateDir, 'template-only.yml'),
        'template',
        'utf8',
      )

      assert.deepEqual(collectWorkflowFiles(dir), [
        path.join(liveDir, 'live-only.yml'),
        path.join(templateDir, 'shared.yml'),
        path.join(templateDir, 'template-only.yml'),
      ])
    })
  })

  describe('main', () => {
    it('logs debug message and leaves exitCode unset when workflows are clean', async t => {
      writeWorkflow('.github/workflows/ci.yml', `${fullEnvBlock()}\n`)
      const origDebug = process.env['SOCKET_DEBUG']
      const origExitCode = process.exitCode
      const infoCalls: unknown[][] = []
      t.mock.method(console, 'info', (...args: unknown[]) => {
        infoCalls.push(args)
      })

      try {
        process.env['SOCKET_DEBUG'] = 'vowen:check'
        process.exitCode = undefined
        await mockState.runMainCalls[0]!.fn()
        assert.equal(process.exitCode, undefined)
        assert.equal(mockState.fails.length, 0)
        assert.equal(infoCalls.length, 1)
      } finally {
        process.exitCode = origExitCode
        if (origDebug === undefined) {
          delete process.env['SOCKET_DEBUG']
        } else {
          process.env['SOCKET_DEBUG'] = origDebug
        }
      }
    })

    it('logs violations with unset and wrong values and sets exitCode = 1', async () => {
      const firstKnob = VOWEN_ENV[0]!
      writeWorkflow(
        '.github/workflows/broken.yml',
        `env:\n  ${firstKnob.name}: nope\n`,
      )
      const origExitCode = process.exitCode
      try {
        process.exitCode = undefined
        await main()
        assert.equal(process.exitCode, 1)
        assert.equal(mockState.fails.length, 1)
        assert.match(
          mockState.errors.join('\n'),
          /\.github\/workflows\/broken\.yml/,
        )
        assert.match(mockState.errors.join('\n'), /got 'nope'/)
        assert.match(mockState.errors.join('\n'), /got \(unset\)/)
      } finally {
        process.exitCode = origExitCode
      }
    })
  })
})
