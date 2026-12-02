import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const mockStateKey = '__vowenTestNodeVersionMock__'

interface MockProcessState {
  active: boolean
  nodeVersion: string
  writes: string[]
  exitCodes: number[]
}

const mockState: MockProcessState = {
  active: false,
  nodeVersion: '26.0.0',
  writes: [],
  exitCodes: [],
}

;(globalThis as Record<string, unknown>)[mockStateKey] = mockState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      mockState.active &&
      specifier === 'node:process' &&
      context.parentURL?.includes('node-version.mts')
    ) {
      return {
        shortCircuit: true,
        url: 'mock:node-version-process',
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:node-version-process') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `const state = globalThis['${mockStateKey}']
export default {
  get versions() {
    return { node: state.nodeVersion }
  },
  stderr: {
    write(chunk) {
      state.writes.push(String(chunk))
      return true
    },
  },
  exit(code) {
    state.exitCodes.push(code)
  },
}`,
      }
    }
    return nextLoad(url, context)
  },
})

const modulePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../../template/base/universal/.git-hooks/_shared/node-version.mts',
)
const moduleUrl = pathToFileURL(modulePath).href

test('node-version allows current Node >= 24 without exiting or writing to stderr', () => {
  const output = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(moduleUrl)})`],
    { encoding: 'utf8' },
  )
  assert.equal(output, '')
})

test('node-version writes guidance and exits 1 when Node major < 24', async t => {
  t.after(() => {
    mockState.active = false
  })

  mockState.active = true
  mockState.nodeVersion = '20.11.0'
  mockState.writes = []
  mockState.exitCodes = []

  await import(moduleUrl)

  assert.equal(mockState.writes.length, 2)
  assert.match(
    mockState.writes[0] ?? '',
    /Hook requires Node >= 24\.0\.0 \(have v20\.11\.0\)/,
  )
  assert.match(mockState.writes[1] ?? '', /Install Node 24\+/)
  assert.deepEqual(mockState.exitCodes, [1])
})
