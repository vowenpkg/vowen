import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const platformKeyPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform-key.mts',
    import.meta.url,
  ),
)

const mockKey = '__vowenTestPlatformKeyMock__'
let mockImpl = () => 'darwin-arm64'
;(globalThis as Record<string, unknown>)[mockKey] = () => mockImpl()

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './resolve-external-tool-asset.generated.mjs' &&
      context.parentURL?.includes('/_shared/platform-key.mjs')
    ) {
      return {
        shortCircuit: true,
        url: 'mock:resolve-external-tool-asset-generated',
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:resolve-external-tool-asset-generated') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function canonicalPlatformKey() {
  return globalThis['${mockKey}']()
}`,
      }
    }
    return nextLoad(url, context)
  },
})

const { canonicalPlatformKey } =
  await import('../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform-key.mts')

test('re-exports canonicalPlatformKey without executing CLI on import', () => {
  mockImpl = () => 'linux-x64-musl'
  assert.equal(canonicalPlatformKey(), 'linux-x64-musl')
})

test('CLI entrypoint prints canonicalPlatformKey when invoked directly and exits 1 on failure', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-platform-key-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const okPreload = path.join(dir, 'ok-preload.mjs')
  writeFileSync(
    okPreload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './resolve-external-tool-asset.generated.mjs' && context.parentURL?.includes('/_shared/platform-key.mjs')) {
      return { shortCircuit: true, url: 'mock:platform-key-gen' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:platform-key-gen') {
      return { shortCircuit: true, format: 'module', source: "export function canonicalPlatformKey() { return process.env.MOCK_PLATFORM_RESULT || 'darwin-arm64' }" }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const okRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(okPreload).href, platformKeyPath],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_PLATFORM_RESULT: 'win32-x64' },
    },
  )
  assert.equal(okRes.status, 0, okRes.stderr)
  assert.equal(okRes.stdout, 'win32-x64\n')

  const failPreload = path.join(dir, 'fail-preload.mjs')
  writeFileSync(
    failPreload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './resolve-external-tool-asset.generated.mjs' && context.parentURL?.includes('/_shared/platform-key.mjs')) {
      return { shortCircuit: true, url: 'mock:platform-key-fail' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:platform-key-fail') {
      return { shortCircuit: true, format: 'module', source: "export function canonicalPlatformKey() { if (process.env.MOCK_THROW_STRING === '1') { throw 'string failure' } throw new Error('unsupported arch: mips') }" }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const failRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(failPreload).href, platformKeyPath],
    { encoding: 'utf8' },
  )
  assert.equal(failRes.status, 1)
  assert.match(failRes.stderr, /× unsupported arch: mips/)

  const failStrRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(failPreload).href, platformKeyPath],
    { encoding: 'utf8', env: { ...process.env, MOCK_THROW_STRING: '1' } },
  )
  assert.equal(failStrRes.status, 1)
  assert.match(failStrRes.stderr, /× string failure/)

  const noArgvRes = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(okPreload).href,
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(platformKeyPath).href)}); console.log(m.canonicalPlatformKey());`,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_PLATFORM_RESULT: 'linux-arm64' },
    },
  )
  assert.equal(noArgvRes.status, 0, noArgvRes.stderr)
  assert.equal(noArgvRes.stdout, 'linux-arm64\n')

  const missingEntryRes = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(okPreload).href,
      '--input-type=module',
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'missing-entry.mjs'))}; const m = await import(${JSON.stringify(pathToFileURL(platformKeyPath).href)}); console.log(m.canonicalPlatformKey());`,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_PLATFORM_RESULT: 'darwin-x64' },
    },
  )
  assert.equal(missingEntryRes.status, 0, missingEntryRes.stderr)
  assert.equal(missingEntryRes.stdout, 'darwin-x64\n')
})
