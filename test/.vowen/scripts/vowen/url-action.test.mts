import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as UrlActionModule from '../../../../.vowen/scripts/vowen/url-action.mts'

interface MockState {
  advanceCalls: string[]
  advanceResult: string | undefined
  copyCalls: string[]
  copyResult: boolean
  parseOverride?: { action: string; params: URLSearchParams } | undefined
}

const MOCK_KEY = Symbol.for('vowen.vowen.url-action.test.mocks')
const mockState: MockState = {
  advanceCalls: [],
  advanceResult: undefined,
  copyCalls: [],
  copyResult: true,
  parseOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'vowen/url-action.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const QUERY = '?vowen-url-action-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_MODEL_TARGETS_URL = `mock:vowen-ua-model-targets${QUERY}`
const MOCK_CLIPBOARD_URL = `mock:vowen-ua-clipboard${QUERY}`
const MOCK_TERMINAL_LINK_URL = `mock:vowen-ua-terminal-link${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_MODEL_TARGETS_URL,
    `
const state = globalThis[Symbol.for('vowen.vowen.url-action.test.mocks')]
export * from '${scriptUrl('ai/model-targets.mts')}'
export function advanceModelTarget(target) {
  state.advanceCalls.push(target)
  return state.advanceResult
}
`,
  ],
  [
    MOCK_CLIPBOARD_URL,
    `
const state = globalThis[Symbol.for('vowen.vowen.url-action.test.mocks')]
export * from '${scriptUrl('clipboard-decode.mts')}'
export function copyToClipboard(text) {
  state.copyCalls.push(text)
  return state.copyResult
}
`,
  ],
  [
    MOCK_TERMINAL_LINK_URL,
    `
import * as real from '${scriptUrl('cli/terminal-link.mts')}'
const state = globalThis[Symbol.for('vowen.vowen.url-action.test.mocks')]
export * from '${scriptUrl('cli/terminal-link.mts')}'
export function parseVowenUrl(raw) {
  if (state.parseOverride !== undefined) {
    return state.parseOverride
  }
  return real.parseVowenUrl(raw)
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../ai/model-targets.mts') {
        return { shortCircuit: true, url: MOCK_MODEL_TARGETS_URL }
      }
      if (specifier === '../clipboard-decode.mts') {
        return { shortCircuit: true, url: MOCK_CLIPBOARD_URL }
      }
      if (specifier === '../cli/terminal-link.mts') {
        return { shortCircuit: true, url: MOCK_TERMINAL_LINK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const urlAction = (await import(SCRIPT_URL)) as typeof UrlActionModule

function resetMocks(): void {
  mockState.advanceCalls = []
  mockState.advanceResult = undefined
  mockState.copyCalls = []
  mockState.copyResult = true
  mockState.parseOverride = undefined
}

test('runNextModel validates provider param and delegates to advanceModelTarget', () => {
  resetMocks()
  assert.equal(urlAction.runNextModel(new URLSearchParams()), false)
  assert.equal(
    urlAction.runNextModel(new URLSearchParams('provider=unknown-seat')),
    false,
  )
  assert.deepEqual(mockState.advanceCalls, [])

  mockState.advanceResult = 'claude-sonnet-4-6'
  assert.equal(
    urlAction.runNextModel(new URLSearchParams('provider=claude')),
    true,
  )
  assert.deepEqual(mockState.advanceCalls, ['claude'])

  mockState.advanceResult = undefined
  assert.equal(
    urlAction.runNextModel(new URLSearchParams('provider=claude')),
    false,
  )
  assert.deepEqual(mockState.advanceCalls, ['claude', 'claude'])
})

test('main routes copy, next-model, invalid URLs, and default process.argv', t => {
  resetMocks()
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  assert.equal(urlAction.main([]), 1)
  assert.equal(urlAction.main(['not-a-url']), 1)
  assert.equal(urlAction.main(['https://example.com/copy?text=hi']), 1)
  assert.equal(urlAction.main(['x-vowen-security--vowen://submit?text=hi']), 1)

  assert.equal(urlAction.main(['x-vowen-security--vowen://copy']), 1)
  assert.equal(urlAction.main(['x-vowen-security--vowen://copy?text=']), 1)
  assert.equal(urlAction.main(['x-vowen-security--vowen://copy?text=%A']), 1)
  assert.deepEqual(mockState.copyCalls, [])

  mockState.copyResult = true
  assert.equal(
    urlAction.main(['x-vowen-security--vowen://copy?text=approve%20now']),
    0,
  )
  assert.deepEqual(mockState.copyCalls, ['approve now'])

  mockState.copyResult = false
  assert.equal(
    urlAction.main(['x-vowen-security--vowen://copy?text=approve%20now']),
    1,
  )

  mockState.advanceResult = 'claude-haiku-4-5'
  assert.equal(
    urlAction.main(['x-vowen-security--vowen://next-model?provider=claude']),
    0,
  )
  mockState.advanceResult = undefined
  assert.equal(
    urlAction.main(['x-vowen-security--vowen://next-model?provider=claude']),
    1,
  )

  mockState.copyResult = true
  process.argv = [
    process.execPath,
    SCRIPT_PATH,
    'x-vowen-security--vowen://copy?text=from%20argv',
  ]
  assert.equal(urlAction.main(), 0)
  assert.equal(mockState.copyCalls.at(-1), 'from argv')

  mockState.parseOverride = {
    action: 'unhandled-action',
    params: new URLSearchParams(),
  }
  assert.equal(
    urlAction.main(['x-vowen-security--vowen://copy?text=ignored']),
    1,
  )
})

test('CLI entrypoint handles --describe, --help, and isolated --import execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-url-action-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'url-action.mts')
  assert.match(manifest.description, /x-vowen-security--vowen:\/\//)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/vowen\/url-action\.mts/,
  )

  const clipMockPath = path.join(dir, 'clipboard-mock.mjs')
  const targetsMockPath = path.join(dir, 'targets-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    clipMockPath,
    `export * from ${JSON.stringify(scriptUrl('clipboard-decode.mts'))}
export function copyToClipboard() {
  return process.env.TEST_UA_COPY !== 'fail'
}
`,
  )
  writeFileSync(
    targetsMockPath,
    `export * from ${JSON.stringify(scriptUrl('ai/model-targets.mts'))}
export function advanceModelTarget() {
  return process.env.TEST_UA_MODEL === 'none' ? undefined : 'next-model-id'
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../clipboard-decode.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(clipMockPath).href)} }
      }
      if (specifier === '../ai/model-targets.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(targetsMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const copyOk = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      SCRIPT_PATH,
      'x-vowen-security--vowen://copy?text=ok',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(copyOk.status, 0, copyOk.stderr)
  assert.equal(copyOk.stdout, '')
  assert.equal(copyOk.stderr, '')

  const modelOk = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      SCRIPT_PATH,
      'x-vowen-security--vowen://next-model?provider=claude',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(modelOk.status, 0, modelOk.stderr)
  assert.equal(modelOk.stdout, '')
  assert.equal(modelOk.stderr, '')

  const badRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, 'https://bad.example'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(badRun.status, 1)
  assert.equal(badRun.stdout, '')
  assert.equal(badRun.stderr, '')
})

test.after(() => {
  hooks.deregister()
})
