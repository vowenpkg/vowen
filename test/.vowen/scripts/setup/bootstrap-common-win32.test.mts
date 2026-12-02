import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { describe, it } from 'node:test'

const tempHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-bootstrap-win32-'))

const MOCK_KEY = Symbol.for('vowen.test.bootstrapWin32Mocks')
const mockState = {
  homedir: tempHome,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:win32-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const proxy = new Proxy(realProcess, {
            get(target, prop) {
              if (prop === 'platform') return 'win32'
              const value = Reflect.get(target, prop, target)
              return typeof value === 'function' ? value.bind(target) : value
            },
          })
          export default proxy
        `,
      }
    }
    if (url === 'mock:win32-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realOs from 'node:os'
          const state = globalThis[Symbol.for('vowen.test.bootstrapWin32Mocks')]
          const homedir = () => state.homedir
          export * from 'node:os'
          export { homedir }
          export default { ...realOs, homedir }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/lib/bootstrap-common.mts',
      )
    ) {
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:win32-process' }
      }
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:win32-os' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  IS_WINDOWS,
  PNPM_DIR,
  rackedBinFor,
  resolveReal,
  rustupProxyFor,
  writeShim,
} = await import('../../../../.vowen/scripts/setup/lib/bootstrap-common.mts')

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

describe('bootstrap-common.mjs win32 branches', () => {
  it('writes .cmd shims and resolves win32 racked, rustup, and PATHEXT binaries', t => {
    assert.equal(IS_WINDOWS, true)

    const binDir = path.join(tempHome, 'bin')
    const shim = writeShim(binDir, 'node-tool', {
      env: { VOWEN_FLAG: '1' },
      node: 'C:\\tools\\entry.js',
    })
    assert.equal(shim, path.join(binDir, 'node-tool'))

    mkdirSync(PNPM_DIR, { recursive: true })
    const pnpmExe = path.join(PNPM_DIR, 'pnpm.exe')
    writeFileSync(pnpmExe, 'exe')
    assert.equal(rackedBinFor('pnpm'), pnpmExe)

    const cargoHome = path.join(tempHome, 'cargo')
    const cargoExe = path.join(cargoHome, 'bin', 'cargo.exe')
    mkdirSync(path.dirname(cargoExe), { recursive: true })
    writeFileSync(cargoExe, 'exe')
    const prevCargoHome = process.env.CARGO_HOME
    const prevPath = process.env.PATH
    const prevPathExt = process.env.PATHEXT
    t.after(() => {
      if (prevCargoHome === undefined) {
        delete process.env.CARGO_HOME
      } else {
        process.env.CARGO_HOME = prevCargoHome
      }
      process.env.PATH = prevPath
      if (prevPathExt === undefined) {
        delete process.env.PATHEXT
      } else {
        process.env.PATHEXT = prevPathExt
      }
    })
    process.env.CARGO_HOME = cargoHome
    assert.equal(rustupProxyFor('cargo'), cargoExe)

    const toolsDir = path.join(tempHome, 'win-tools')
    mkdirSync(toolsDir, { recursive: true })
    const myTool = path.join(toolsDir, 'my-tool.CMD')
    writeFileSync(myTool, '@echo off\r\n')
    process.env.PATH = toolsDir
    delete process.env.PATHEXT
    assert.equal(resolveReal('my-tool'), myTool)
  })
})
