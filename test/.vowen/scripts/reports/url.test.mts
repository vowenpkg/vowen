import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as UrlModule from '../../../../.vowen/scripts/reports/url.mts'
import { vowenReportsRoot } from '../../../../.vowen/scripts/spend/report/path.mts'

interface UrlMockState {
  homedir: string
  readFileSyncImpl: (filePath: string, encoding: BufferEncoding) => string
}

const MOCK_KEY = Symbol.for('vowen.reports.url.test.mocks')
const SYNTHETIC_HOME = path.join(path.sep, 'tmp', 'vowen-url-test-home')

const mockState: UrlMockState = {
  homedir: SYNTHETIC_HOME,
  readFileSyncImpl: () => {
    const error = new Error('ENOENT') as NodeJS.ErrnoException
    error.code = 'ENOENT'
    throw error
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const URL_MODULE_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/reports/url.mts', import.meta.url),
)
const URL_MODULE_URL = `${pathToFileURL(URL_MODULE_PATH).href}?url-test=1`

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === URL_MODULE_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:reports-url-fs' }
      }
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:reports-url-os' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:reports-url-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.reports.url.test.mocks')]
          export function readFileSync(filePath, encoding) {
            return state.readFileSyncImpl(String(filePath), encoding)
          }
        `,
      }
    }
    if (url === 'mock:reports-url-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.reports.url.test.mocks')]
          export default {
            homedir() {
              return state.homedir
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const urlMod = (await import(URL_MODULE_URL)) as typeof UrlModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.homedir = SYNTHETIC_HOME
  mockState.readFileSyncImpl = () => {
    const error = new Error('ENOENT') as NodeJS.ErrnoException
    error.code = 'ENOENT'
    throw error
  }
}

test('exports expected route, port constants, and proxy port path', () => {
  assert.equal(urlMod.REPORTS_ROUTE, 'vowen-reports')
  assert.equal(urlMod.REPORTS_PORT, 4310)
  assert.equal(urlMod.HTTPS_DEFAULT_PORT, 443)
  assert.equal(
    urlMod.PORTLESS_PROXY_PORT_PATH,
    path.join(SYNTHETIC_HOME, '.portless', 'proxy.port'),
  )
})

test('portlessProxyPort reads recorded valid ports and falls back to 443 otherwise', () => {
  resetMocks()

  assert.equal(urlMod.portlessProxyPort(), 443)

  for (const [raw, expected] of [
    [' 1355\n', 1355],
    ['443', 443],
    ['65535', 65_535],
    ['0', 443],
    ['-1', 443],
    ['65536', 443],
    ['not-a-number', 443],
    ['', 443],
  ] as const) {
    mockState.readFileSyncImpl = filePath => {
      assert.equal(filePath, urlMod.PORTLESS_PROXY_PORT_PATH)
      return raw
    }
    assert.equal(urlMod.portlessProxyPort(), expected)
  }
})

test('reportsUrl omits default port 443 and includes non-default proxy ports', () => {
  resetMocks()

  assert.equal(urlMod.reportsUrl(), 'https://vowen-reports.localhost/')
  assert.equal(
    urlMod.reportsUrl('///pr-inventory/example-org/index.html'),
    'https://vowen-reports.localhost/pr-inventory/example-org/index.html',
  )

  mockState.readFileSyncImpl = () => '1355\n'
  assert.equal(
    urlMod.reportsUrl('spend-report/index.html'),
    'https://vowen-reports.localhost:1355/spend-report/index.html',
  )
})

test('reportHref maps paths inside reportsDir to portless URLs and outside paths to file URLs', () => {
  resetMocks()

  const reportsDir = path.join(path.sep, 'tmp', 'vowen-reports-root')
  assert.equal(
    urlMod.reportHref(reportsDir, reportsDir),
    'https://vowen-reports.localhost/',
  )
  assert.equal(
    urlMod.reportHref(
      path.join(reportsDir, 'pr-inventory', 'example-org', 'index.html'),
      reportsDir,
    ),
    'https://vowen-reports.localhost/pr-inventory/example-org/index.html',
  )

  const siblingOutside = path.join(
    path.sep,
    'tmp',
    'vowen-reports-root-other',
    'index.html',
  )
  assert.equal(
    urlMod.reportHref(siblingOutside, reportsDir),
    pathToFileURL(siblingOutside).href,
  )

  const defaultInside = path.join(
    vowenReportsRoot(),
    'spend-report',
    'index.html',
  )
  assert.equal(
    urlMod.reportHref(defaultInside),
    'https://vowen-reports.localhost/spend-report/index.html',
  )

  const defaultOutside = path.join(path.sep, 'tmp', 'outside', 'index.html')
  assert.equal(
    urlMod.reportHref(defaultOutside),
    pathToFileURL(defaultOutside).href,
  )
})
