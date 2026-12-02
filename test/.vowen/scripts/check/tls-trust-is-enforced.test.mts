import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  ftruncateSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  env: Record<string, string | undefined>
  filterOverride?:
    | ((body: string) => {
        certificates: string[]
        pem: string
        rejectedFingerprints: string[]
      })
    | undefined
  openOverride?:
    | ((
        file: string,
        flags: number,
      ) => Promise<{
        close: () => Promise<void>
        read: (
          buffer: Buffer,
          offset: number,
          length: number,
          position: number,
        ) => Promise<{ bytesRead: number }>
        stat: () => Promise<{ isFile: () => boolean; size: number }>
      }>)
    | undefined
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.tls-trust-is-enforced.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/tls-trust-is-enforced.mts'),
).href
const UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href
const TLS_POLICY_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/tls-policy.mts'),
).href

const mockState: MockState = {
  env: {},
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ttie-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(UTILS_URL)}
          const state = globalThis[Symbol.for('vowen.tls-trust-is-enforced.test.mocks')]
          export function processEnv() {
            return state.env
          }
        `,
      }
    }
    if (url === 'mock:ttie-tls-policy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPolicy from ${JSON.stringify(TLS_POLICY_URL)}
          export * from ${JSON.stringify(TLS_POLICY_URL)}
          const state = globalThis[Symbol.for('vowen.tls-trust-is-enforced.test.mocks')]
          export function filterTlsCertificates(body, options) {
            if (state.filterOverride) {
              return state.filterOverride(body)
            }
            return realPolicy.filterTlsCertificates(body, options)
          }
        `,
      }
    }
    if (url === 'mock:ttie-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          export * from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.tls-trust-is-enforced.test.mocks')]
          export async function open(file, flags) {
            if (state.openOverride) {
              return state.openOverride(file, flags)
            }
            return realFs.open(file, flags)
          }
        `,
      }
    }
    if (url === 'mock:ttie-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:ttie-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.tls-trust-is-enforced.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:ttie-utils' }
      }
      if (specifier === '../process/tls-policy.mts') {
        return { shortCircuit: true, url: 'mock:ttie-tls-policy' }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:ttie-fs-promises' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ttie-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ttie-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { inspectActiveTlsTrust, main } =
  await import('../../../../.vowen/scripts/check/tls-trust-is-enforced.mts')
const { TLS_MAX_CA_BYTES } =
  await import('../../../../.vowen/scripts/paths/tls-trust.mts')
const { ensureTlsTrustDisabledCaDirectory } =
  await import('../../../../.vowen/scripts/setup/tls/trust/disabled-ca-directory.mts')

function derLen(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len])
  }
  const bytes: number[] = []
  let n = len
  while (n > 0) {
    bytes.unshift(n & 0xff)
    n >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content])
}

function createSelfSignedCaPem(): string {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  // OID 1.3.101.112 (Ed25519)
  const algId = derTlv(0x30, Buffer.from([0x06, 0x03, 0x2b, 0x65, 0x70]))
  // CN=TestCA
  const cnAttr = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
      derTlv(0x0c, Buffer.from('TestCA', 'utf8')),
    ]),
  )
  const name = derTlv(0x30, derTlv(0x31, cnAttr))
  const validity = derTlv(
    0x30,
    Buffer.concat([
      derTlv(0x17, Buffer.from('240101000000Z', 'ascii')),
      derTlv(0x17, Buffer.from('490101000000Z', 'ascii')),
    ]),
  )
  // BasicConstraints (OID 2.5.29.19), critical=true, CA=true
  const basicConstraints = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x13]),
      Buffer.from([0x01, 0x01, 0xff]),
      derTlv(0x04, derTlv(0x30, Buffer.from([0x01, 0x01, 0xff]))),
    ]),
  )
  const extensions = derTlv(0xa3, derTlv(0x30, basicConstraints))
  const tbs = derTlv(
    0x30,
    Buffer.concat([
      derTlv(0xa0, Buffer.from([0x02, 0x01, 0x02])), // v3
      Buffer.from([0x02, 0x01, 0x01]), // serial 1
      algId,
      name,
      validity,
      name,
      spki,
      extensions,
    ]),
  )
  const sig = crypto.sign(null, tbs, privateKey)
  const certDer = derTlv(
    0x30,
    Buffer.concat([
      tbs,
      algId,
      derTlv(0x03, Buffer.concat([Buffer.from([0]), sig])),
    ]),
  )
  const b64 = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
}

const TEST_CA_PEM = createSelfSignedCaPem()

afterEach(() => {
  mockState.env = {}
  mockState.filterOverride = undefined
  mockState.openOverride = undefined
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('tls-trust-is-enforced', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.help ?? '', /--json/)
  })

  it('passes with zero findings for valid bundles and empty or managed CA directories', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ttie-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const caFile = path.join(dir, 'ca.pem')
    writeFileSync(caFile, TEST_CA_PEM, 'utf8')
    const emptyDir = path.join(dir, 'empty-ca')
    mkdirSync(emptyDir)
    const managedDir = path.join(dir, 'disabled-ca')
    await ensureTlsTrustDisabledCaDirectory(managedDir)

    mockState.env = {
      CURL_CA_BUNDLE: caFile,
      GIT_SSL_CAPATH: managedDir,
      NODE_OPTIONS: '--use-openssl-ca',
      SSL_CERT_DIR: emptyDir,
      SSL_CERT_FILE: caFile,
    }

    const result = (await mockState.runMainCalls[0]!.fn()) as {
      data: { findings: string[] }
      error?: string | undefined
      exitCode: number
    }
    assert.equal(result.exitCode, 0)
    assert.deepEqual(result.data.findings, [])
    assert.equal(result.error, undefined)
  })

  it('reports missing bundle keys, missing/unsafe CA directories, and deduplicates CA file checks', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ttie-bad-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const notEmptyDir = path.join(dir, 'non-empty')
    mkdirSync(notEmptyDir)
    writeFileSync(path.join(notEmptyDir, 'rogue.pem'), 'x', 'utf8')
    const linkTarget = path.join(dir, 'target-dir')
    mkdirSync(linkTarget)
    const symlinkDir = path.join(dir, 'link-dir')
    symlinkSync(linkTarget, symlinkDir)

    mockState.env = {
      GIT_SSL_CAPATH: path.join(dir, 'missing-dir'),
      NODE_OPTIONS: '--use-openssl-ca',
      SSL_CERT_DIR: notEmptyDir,
    }

    const findings = await inspectActiveTlsTrust()
    assert.ok(
      findings.some(f =>
        f.includes('SSL_CERT_FILE must point to a filtered public CA bundle.'),
      ),
    )
    assert.ok(
      findings.some(f =>
        f.includes('CURL_CA_BUNDLE must point to a filtered public CA bundle.'),
      ),
    )
    assert.ok(
      findings.some(f =>
        f.includes(
          'SSL_CERT_DIR must name an empty directory or the managed disabled CA directory.',
        ),
      ),
    )
    assert.ok(findings.some(f => f.startsWith('GIT_SSL_CAPATH: ')))

    mockState.env = {
      NODE_OPTIONS: '--use-openssl-ca',
      SSL_CERT_DIR: symlinkDir,
    }
    const symlinkFindings = await inspectActiveTlsTrust()
    assert.ok(
      symlinkFindings.some(f =>
        f.includes(
          'SSL_CERT_DIR must name an empty directory or the managed disabled CA directory.',
        ),
      ),
    )
  })

  it('rejects non-regular, oversized, growing, and distrusted CA certificate files', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ttie-files-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const emptyDir = path.join(dir, 'empty-ca')
    mkdirSync(emptyDir)
    const dirAsCert = path.join(dir, 'dir-as-cert')
    mkdirSync(dirAsCert)
    const oversized = path.join(dir, 'oversized.pem')
    const fd = openSync(oversized, 'w')
    ftruncateSync(fd, TLS_MAX_CA_BYTES + 1)
    closeSync(fd)

    const validCa = path.join(dir, 'valid.pem')
    writeFileSync(validCa, TEST_CA_PEM, 'utf8')

    mockState.env = {
      CURL_CA_BUNDLE: oversized,
      NODE_OPTIONS: '--use-openssl-ca',
      PIP_CERT: path.join(dir, 'does-not-exist.pem'),
      SSL_CERT_DIR: emptyDir,
      SSL_CERT_FILE: dirAsCert,
    }

    const findings = await inspectActiveTlsTrust()
    assert.ok(
      findings.some(f =>
        f.includes(
          'SSL_CERT_FILE: Expected a regular public PEM file smaller than 4 MiB.',
        ),
      ),
    )
    assert.ok(
      findings.some(f =>
        f.includes(
          'CURL_CA_BUNDLE: Expected a regular public PEM file smaller than 4 MiB.',
        ),
      ),
    )
    assert.ok(findings.some(f => f.startsWith('PIP_CERT: ')))

    mockState.env = {
      CURL_CA_BUNDLE: validCa,
      NODE_OPTIONS: '--use-openssl-ca',
      SSL_CERT_DIR: emptyDir,
      SSL_CERT_FILE: validCa,
    }
    mockState.filterOverride = () => ({
      certificates: [],
      pem: '',
      rejectedFingerprints: [
        '8d417db2dd8bf5e3084d1e3f196d583849d81bdd4c00c70b9d39369e96b8c782',
      ],
    })
    const distrustedFindings = await inspectActiveTlsTrust()
    assert.deepEqual(distrustedFindings, [
      'SSL_CERT_FILE: The public PEM file still contains distrusted CA keys.',
    ])

    mockState.filterOverride = undefined
    let closed = false
    let readCalls = 0
    mockState.openOverride = async () => ({
      async close() {
        closed = true
      },
      async read(buffer) {
        readCalls += 1
        if (readCalls === 1) {
          return { bytesRead: buffer.length }
        }
        return { bytesRead: 0 }
      },
      async stat() {
        return { isFile: () => true, size: 128 }
      },
    })
    const result = await main()
    assert.equal(closed, true)
    assert.equal(result.exitCode, 1)
    assert.match(result.error ?? '', /The public PEM file exceeds 4 MiB\./)
  })
})
