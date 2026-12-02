import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { expect, it } from 'vitest'

const modules = [
  ['async-hooks', 'getNodeAsyncHooks', 'async_hooks'],
  ['child-process', 'getNodeChildProcess', 'child_process'],
  ['crypto', 'getNodeCrypto', 'crypto'],
  ['events', 'getNodeEvents', 'events'],
  ['fs', 'getNodeFs', 'fs'],
  ['fs/promises', 'getNodeFsPromises', 'fs/promises'],
  ['http', 'getNodeHttp', 'http'],
  ['https', 'getNodeHttps', 'https'],
  ['os', 'getNodeOs', 'os'],
  ['path', 'getNodePath', 'path'],
  ['process', 'getNodeProcess', 'process'],
  ['timers/promises', 'getNodeTimersPromises', 'timers/promises'],
  ['url', 'getNodeUrl', 'url'],
  ['util', 'getNodeUtil', 'util'],
].map(([module, accessor, builtin]) => ({
  module,
  accessor,
  builtin,
  url: new URL(
    '../../../packages/pasta/src/node/' + module + '.mjs',
    import.meta.url,
  ).href,
}))
const moduleUrl = new URL(
  '../../../packages/pasta/src/node/module.mts',
  import.meta.url,
).href
const exitShared = new URL(
  '../../../packages/pasta/src/events/exit/shared.mts',
  import.meta.url,
).href
const exitLifecycle = new URL(
  '../../../packages/pasta/src/events/exit/lifecycle.mts',
  import.meta.url,
).href
function evaluate(body: string) {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { writeSync } from 'node:fs'; ${body}`,
    ],
    { encoding: 'utf8', timeout: 5000, env: process.env },
  )
  if (result.error) {
    throw result.error
  }
  expect(result.status).toBe(0)
  expect(result.signal).toBeNull()
  expect(result.stderr).toBe('')
  return JSON.parse(result.stdout)
}

it('returns each captured native module by the builtin module identity', () => {
  const result = evaluate(`
    const rows = []
    for (const entry of ${JSON.stringify(modules)}) {
      const subject = await import(entry.url)
      const native = await import('node:' + entry.builtin)
      rows.push({ module: entry.module, same: subject[entry.accessor]() === native.default })
    }
    const module = await import(${JSON.stringify(moduleUrl)})
    const nativeModule = await import('node:module')
    const fs = await import('node:fs')
    writeSync(1, JSON.stringify({ rows, moduleIdentity: module.getNodeModule() === nativeModule.default, cachedRequire: module.getRequire() === module.getRequire(), builtin: module.isNodeBuiltin('fs'), unknown: module.isNodeBuiltin('vowen-not-a-builtin'), requiredFs: module.requireBuiltin('fs') === fs.default, callerBound: module.requireFrom(${JSON.stringify(moduleUrl)}, 'node:fs') === fs.default, invalidBase: module.bindRequire('not-a-file-url') === undefined }))
  `)
  expect(result).toEqual({
    rows: modules.map(({ module }) => ({ module, same: true })),
    moduleIdentity: true,
    cachedRequire: true,
    builtin: true,
    unknown: false,
    requiredFs: true,
    callerBound: true,
    invalidBase: true,
  })
})

it('keeps Node capabilities unavailable when an owned embedded realm has no global process', () => {
  const result = evaluate(`
    const savedProcess = globalThis.process
    globalThis.process = undefined
    let value
    try {
      const rows = []
      for (const entry of ${JSON.stringify(modules)}) {
        const subject = await import(entry.url)
        rows.push({ module: entry.module, unavailable: subject[entry.accessor]() === undefined })
      }
      const module = await import(${JSON.stringify(moduleUrl)})
      const shared = await import(${JSON.stringify(exitShared)})
      const lifecycle = await import(${JSON.stringify(exitLifecycle)})
      lifecycle.load()
      lifecycle.unload()
      value = { rows, requireAbsent: module.getRequire() === undefined, moduleAbsent: module.getNodeModule() === undefined, builtinAbsent: module.requireBuiltin('fs') === undefined, callerRequireAbsent: module.requireFrom(${JSON.stringify(moduleUrl)}, 'fs') === undefined, builtinFalse: module.isNodeBuiltin('fs') === false, emitterAbsent: shared.getEmitter() === undefined, loaded: shared.isLoaded(), globalEmitterCreated: Object.hasOwn(savedProcess, '__signal_exit_emitter__') }
    } finally { globalThis.process = savedProcess }
    writeSync(1, JSON.stringify(value))
  `)
  expect(result).toEqual({
    rows: modules.map(({ module }) => ({ module, unavailable: true })),
    requireAbsent: true,
    moduleAbsent: true,
    builtinAbsent: true,
    callerRequireAbsent: true,
    builtinFalse: true,
    emitterAbsent: true,
    loaded: false,
    globalEmitterCreated: false,
  })
})

it('keeps frozen filesystem method snapshots independent of later builtin-object mutation', () => {
  const result = evaluate(`
    const subject = await import(${JSON.stringify(modules.find(entry => entry.module === 'fs')!.url)})
    const fs = await import('node:fs')
    const original = fs.default.existsSync
    const filename = new URL(${JSON.stringify(moduleUrl)})
    let value
    try {
      fs.default.existsSync = () => false
      value = { sharedObjectSeesMutation: subject.getNodeFs().existsSync(filename) === false, frozenMethodStillWorks: subject.FsExistsSync(filename), sameOriginal: subject.FsExistsSync === original }
    } finally { fs.default.existsSync = original }
    writeSync(1, JSON.stringify(value))
  `)
  expect(result).toEqual({
    sharedObjectSeesMutation: true,
    frozenMethodStillWorks: true,
    sameOriginal: true,
  })
})

it('uses an ambient require only for directory-independent loads and honors an explicit caller base', () => {
  const result = evaluate(`
    const native = await import('node:module')
    globalThis.require = native.createRequire(new URL('./unrelated/entry.mjs', ${JSON.stringify(moduleUrl)}))
    const module = await import(${JSON.stringify(moduleUrl)})
    const bound = module.bindRequire(${JSON.stringify(moduleUrl)})
    const relative = module.requireFrom(${JSON.stringify(moduleUrl)}, './module.mjs')
    const ownFilename = (await import('node:url')).fileURLToPath(new URL(${JSON.stringify(moduleUrl)}))
    writeSync(1, JSON.stringify({ ambientIdentity: module.bindRequire() === globalThis.require, explicitDifferent: bound !== globalThis.require, relativeSameModule: relative.bindRequire === module.bindRequire, resolvedOwnModule: bound.resolve('./module.mjs') === ownFilename }))
  `)
  expect(result).toEqual({
    ambientIdentity: true,
    explicitDifferent: true,
    relativeSameModule: true,
    resolvedOwnModule: true,
  })
})

it('falls through when builtin binding capabilities are absent and retries after they become available', () => {
  const result = evaluate(`
    const native = await import('node:module')
    const savedCreateRequire = native.default.createRequire
    const savedIsBuiltin = native.default.isBuiltin
    native.default.createRequire = undefined
    native.default.isBuiltin = undefined
    native.syncBuiltinESMExports()
    let value
    try {
      const module = await import(${JSON.stringify(moduleUrl)})
      value = { requireAbsent: module.getRequire() === undefined, builtinAbsent: module.requireBuiltin('fs') === undefined, builtinFalse: module.isNodeBuiltin('fs') === false }
      native.default.createRequire = savedCreateRequire
      native.default.isBuiltin = savedIsBuiltin
      native.syncBuiltinESMExports()
      value.recovered = typeof module.getRequire() === 'function' && module.isNodeBuiltin('fs')
    } finally {
      native.default.createRequire = savedCreateRequire
      native.default.isBuiltin = savedIsBuiltin
      native.syncBuiltinESMExports()
    }
    writeSync(1, JSON.stringify(value))
  `)
  expect(result).toEqual({
    requireAbsent: true,
    builtinAbsent: true,
    builtinFalse: true,
    recovered: true,
  })
})
