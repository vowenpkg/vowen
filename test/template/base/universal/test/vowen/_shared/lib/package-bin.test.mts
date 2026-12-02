import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface ResolveMockState {
  resolveMap: Map<string, string | Error>
}

const MOCK_KEY = Symbol.for('vowen.test.packageBinMocks')
const mockState: ResolveMockState = {
  resolveMap: new Map(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/_shared/lib/package-bin.mts',
      import.meta.url,
    ),
  ),
).href

// Omit deregister in Node 26.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:module') {
      return { shortCircuit: true, url: 'mock:package-bin-node-module' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:package-bin-node-module') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packageBinMocks')]
          export function createRequire() {
            return {
              resolve(specifier) {
                const entry = state.resolveMap.get(specifier)
                if (entry instanceof Error) {
                  throw entry
                }
                if (typeof entry === 'string') {
                  return entry
                }
                const err = new Error('Cannot find module ' + specifier)
                err.code = 'MODULE_NOT_FOUND'
                throw err
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { resolvePackageBinEntrypoint } =
  await import('../../../../../../../../template/base/universal/test/vowen/_shared/lib/package-bin.mts')

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-package-bin-'))
  t.after(() => {
    mockState.resolveMap.clear()
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('resolvePackageBinEntrypoint resolves string and record bin from direct package.json', t => {
  const dir = makeTempDir(t)

  const stringPkgDir = path.join(dir, 'pkg-str')
  mkdirSync(stringPkgDir, { recursive: true })
  const stringPkgJson = path.join(stringPkgDir, 'package.json')
  writeFileSync(
    stringPkgJson,
    JSON.stringify({ bin: './bin/cli.mjs', name: 'pkg-str' }),
  )
  mockState.resolveMap.set('pkg-str/package.json', stringPkgJson)
  assert.equal(
    resolvePackageBinEntrypoint('pkg-str'),
    path.resolve(stringPkgDir, './bin/cli.mjs'),
  )

  const scopedPkgDir = path.join(dir, 'scoped-pkg')
  mkdirSync(scopedPkgDir, { recursive: true })
  const scopedPkgJson = path.join(scopedPkgDir, 'package.json')
  writeFileSync(
    scopedPkgJson,
    JSON.stringify({
      bin: {
        extra: './bin/extra.mjs',
        tool: './bin/tool.mjs',
      },
      name: '@scope/tool',
    }),
  )
  mockState.resolveMap.set('@scope/tool/package.json', scopedPkgJson)
  assert.equal(
    resolvePackageBinEntrypoint('@scope/tool'),
    path.resolve(scopedPkgDir, './bin/tool.mjs'),
  )
  assert.equal(
    resolvePackageBinEntrypoint('@scope/tool', 'extra'),
    path.resolve(scopedPkgDir, './bin/extra.mjs'),
  )
})

test('resolvePackageBinEntrypoint throws when bin entry is missing', t => {
  const dir = makeTempDir(t)

  const noBinDir = path.join(dir, 'no-bin')
  mkdirSync(noBinDir, { recursive: true })
  const noBinJson = path.join(noBinDir, 'package.json')
  writeFileSync(noBinJson, JSON.stringify({ name: 'no-bin' }))
  mockState.resolveMap.set('no-bin/package.json', noBinJson)
  assert.throws(() => resolvePackageBinEntrypoint('no-bin'), {
    message: 'no-bin package.json declares no no-bin bin',
  })

  const missingBinDir = path.join(dir, 'missing-bin-key')
  mkdirSync(missingBinDir, { recursive: true })
  const missingBinJson = path.join(missingBinDir, 'package.json')
  writeFileSync(
    missingBinJson,
    JSON.stringify({ bin: { other: './other.js' }, name: 'missing-bin-key' }),
  )
  mockState.resolveMap.set('missing-bin-key/package.json', missingBinJson)
  assert.throws(() => resolvePackageBinEntrypoint('missing-bin-key'), {
    message: 'missing-bin-key package.json declares no missing-bin-key bin',
  })
})

test('resolvePackageBinEntrypoint walks upward when package.json is hidden by exports', t => {
  const dir = makeTempDir(t)

  const pkgRoot = path.join(dir, 'hidden-pkg')
  const middleDir = path.join(pkgRoot, 'dist')
  const leafDir = path.join(middleDir, 'esm')
  mkdirSync(leafDir, { recursive: true })

  // Root has matching package.json; middleDir has a non-matching package.json;
  // leafDir has no package.json (ENOENT).
  writeFileSync(
    path.join(pkgRoot, 'package.json'),
    JSON.stringify({ bin: './cli.js', name: 'hidden-pkg' }),
  )
  writeFileSync(
    path.join(middleDir, 'package.json'),
    JSON.stringify({ name: 'other-pkg' }),
  )
  const entryPath = path.join(leafDir, 'index.js')
  writeFileSync(entryPath, '')

  mockState.resolveMap.set('hidden-pkg', entryPath)
  assert.equal(
    resolvePackageBinEntrypoint('hidden-pkg'),
    path.resolve(pkgRoot, './cli.js'),
  )
})

test('resolvePackageBinEntrypoint rethrows non-ENOENT errors and throws at filesystem root', t => {
  const dir = makeTempDir(t)

  const badJsonDir = path.join(dir, 'bad-json')
  mkdirSync(badJsonDir, { recursive: true })
  writeFileSync(path.join(badJsonDir, 'package.json'), '{not-valid-json')
  const badEntry = path.join(badJsonDir, 'index.js')
  writeFileSync(badEntry, '')
  mockState.resolveMap.set('bad-json-pkg', badEntry)
  assert.throws(() => resolvePackageBinEntrypoint('bad-json-pkg'), SyntaxError)

  const orphanDir = path.join(dir, 'orphan', 'nested')
  mkdirSync(orphanDir, { recursive: true })
  const orphanEntry = path.join(orphanDir, 'index.js')
  writeFileSync(orphanEntry, '')
  mockState.resolveMap.set('orphan-pkg-not-anywhere', orphanEntry)
  assert.throws(() => resolvePackageBinEntrypoint('orphan-pkg-not-anywhere'), {
    message: 'Could not locate package.json for orphan-pkg-not-anywhere',
  })
})
