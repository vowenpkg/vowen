import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { OPENCODE_SPEC_PATH } from '../../../../../.vowen/scripts/paths/setup/opencode.mts'

interface OpencodeRunMockState {
  overrideFilePath: string | undefined
  throwOnRead: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.opencodeRunMocks')
const mockState: OpencodeRunMockState = {
  overrideFilePath: undefined,
  throwOnRead: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:opencode-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { readFileSync as realReadFileSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.opencodeRunMocks')]
          export function readFileSync(filePath, encoding) {
            if (state.throwOnRead) {
              throw new Error('ENOENT: mocked missing spec')
            }
            return realReadFileSync(state.overrideFilePath ?? filePath, encoding)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/opencode/run.mts') &&
      specifier === 'node:fs'
    ) {
      return { shortCircuit: true, url: 'mock:opencode-fs' }
    }
    return nextResolve(specifier, context)
  },
})

const { readOpencodeShellAskRules } =
  await import('../../../../../.vowen/scripts/setup/opencode/run.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('readOpencodeShellAskRules reads valid rules from the real config.json', () => {
  mockState.overrideFilePath = undefined
  mockState.throwOnRead = false
  const rules = readOpencodeShellAskRules()
  const expected = (
    JSON.parse(readFileSync(OPENCODE_SPEC_PATH, 'utf8')) as {
      shellAskRules: string[]
    }
  ).shellAskRules
  assert.deepEqual(rules, expected)
  assert.ok(rules.length > 0)
})

test('readOpencodeShellAskRules accepts valid custom specs including empty rule arrays', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-run-'))
  t.after(() => {
    mockState.overrideFilePath = undefined
    mockState.throwOnRead = false
    rmSync(dir, { recursive: true, force: true })
  })

  const specFile = path.join(dir, 'config.json')
  mockState.overrideFilePath = specFile
  mockState.throwOnRead = false

  writeFileSync(specFile, JSON.stringify({ shellAskRules: [] }), 'utf8')
  assert.deepEqual(readOpencodeShellAskRules(), [])

  writeFileSync(
    specFile,
    JSON.stringify({ shellAskRules: ['*rm -rf*', '*git clean -*d*'] }),
    'utf8',
  )
  assert.deepEqual(readOpencodeShellAskRules(), ['*rm -rf*', '*git clean -*d*'])
})

test('readOpencodeShellAskRules rejects missing files and unparseable JSON', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-run-bad-'))
  t.after(() => {
    mockState.overrideFilePath = undefined
    mockState.throwOnRead = false
    rmSync(dir, { recursive: true, force: true })
  })

  mockState.throwOnRead = true
  assert.throws(
    () => readOpencodeShellAskRules(),
    new RegExp(
      `Invalid OpenCode spec\\. Where: ${escapeRegExp(OPENCODE_SPEC_PATH)}\\. Saw unparseable JSON; wanted a JSON object\\.`,
      'u',
    ),
  )

  mockState.throwOnRead = false
  const specFile = path.join(dir, 'config.json')
  mockState.overrideFilePath = specFile
  writeFileSync(specFile, '{not valid json', 'utf8')
  assert.throws(
    () => readOpencodeShellAskRules(),
    /Saw unparseable JSON; wanted a JSON object\./u,
  )
})

test('readOpencodeShellAskRules rejects non-object JSON values', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-run-shape-'))
  t.after(() => {
    mockState.overrideFilePath = undefined
    rmSync(dir, { recursive: true, force: true })
  })

  const specFile = path.join(dir, 'config.json')
  mockState.overrideFilePath = specFile

  for (const raw of ['null', '[]', '"string"', '123', 'true']) {
    writeFileSync(specFile, raw, 'utf8')
    assert.throws(
      () => readOpencodeShellAskRules(),
      /Saw a non-object; wanted a JSON object\./u,
    )
  }
})

test('readOpencodeShellAskRules rejects invalid shellAskRules shapes and entries', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-run-rules-'))
  t.after(() => {
    mockState.overrideFilePath = undefined
    rmSync(dir, { recursive: true, force: true })
  })

  const specFile = path.join(dir, 'config.json')
  mockState.overrideFilePath = specFile

  const invalidPayloads = [
    {},
    { shellAskRules: 'not-an-array' },
    { shellAskRules: null },
    { shellAskRules: [123] },
    { shellAskRules: ['*rm -rf*', ''] },
    { shellAskRules: ['ok', null] },
  ]
  for (const payload of invalidPayloads) {
    writeFileSync(specFile, JSON.stringify(payload), 'utf8')
    assert.throws(
      () => readOpencodeShellAskRules(),
      /Invalid OpenCode shell ask rules\..*wanted an array of non-empty patterns\./u,
    )
  }
})

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}
