import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-module-eval-side-effects/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('no-module-eval-side-effects', () => {
  it('flags module-eval handle capture, I/O, and snapshot-ineligible top-level await', () => {
    new RuleTester().run('no-module-eval-side-effects', rule, {
      valid: [
        {
          code: 'export function makeStorage() { return new AsyncLocalStorage() }\n',
        },
        {
          code: "export function readCfg() { return fs.readFileSync('a.txt', 'utf8') }\n",
        },
        {
          code: "export const buf = typeof SharedArrayBuffer === 'undefined' ? undefined : SharedArrayBuffer\n",
        },
        {
          code: "export const sabCheck = typeof SharedArrayBuffer !== 'undefined' && SharedArrayBuffer\nexport const sabTypeof = typeof SharedArrayBuffer\nexport function getSab() { return SharedArrayBuffer }\n",
        },
        {
          code: "import type { SharedArrayBuffer as SabType } from './types.mts'\nexport type T = SharedArrayBuffer\nconst obj = { SharedArrayBuffer: 1 }\nexport const prop = obj.SharedArrayBuffer\nexport const stream = process['stdout']\nexport const env = process.env\nexport const fsComputed = fs['readFileSync']('a.txt')\nexport const safeCall = obj.safe()\nexport const compCall = obj['safe']()\nexport const wasmValid = WebAssembly.validate(new Uint8Array())\nexport { type SabType }\n",
        },
        {
          code: "export async function load() { await Promise.resolve(1); return import('node:fs') }\n",
          filename: '.claude/hooks/vowen/shared/helper.mts',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-top-level-await -- needed\nawait Promise.resolve(1)\nfor (const item of [1, 2]) { void item }\nexport async function iter(s: AsyncIterable<number>) { for await (const item of s) { void item } }\n',
          filename: '.claude/hooks/vowen/shared/bypass.mts',
        },
        {
          code: 'await runHook()\n',
          filename: '.claude/hooks/vowen/my-hook/index.mts',
        },
        {
          code: 'await runHook()\n',
          filename: '.claude/hooks/vowen/shared-other/index.mts',
        },
      ],
      invalid: [
        {
          code: 'export const als = new AsyncLocalStorage()\n',
          errors: [{ messageId: 'eagerConstruct' }],
        },
        {
          code: 'export const wasmMod = new WebAssembly.Module(new Uint8Array())\nexport const wasmInst = WebAssembly.compile(new Uint8Array())\n',
          errors: [{ messageId: 'eagerWasm' }, { messageId: 'eagerWasm' }],
        },
        {
          code: 'export const spinner = getDefaultSpinner()\nexport const spinner2 = mod.yoctoSpinner()\n',
          errors: [
            { messageId: 'eagerFactory' },
            { messageId: 'eagerFactory' },
          ],
        },
        {
          code: "export const raw = fs.readFileSync('a.txt', 'utf8')\nexport const child = cp.spawn('ls')\n",
          errors: [
            { messageId: 'eagerFsIo' },
            { messageId: 'eagerChildProcess' },
          ],
        },
        {
          code: 'export const out = process.stdout\n',
          errors: [{ messageId: 'eagerProcessStream' }],
        },
        {
          code: 'export const Sab = SharedArrayBuffer\n',
          errors: [{ messageId: 'eagerGlobalCapture' }],
        },
        {
          code: 'await Promise.resolve(1)\nfor await (const x of stream) { void x }\n',
          filename: '.claude/hooks/vowen/shared/helper.mts',
          errors: [
            { messageId: 'snapshotTopLevelAwait' },
            { messageId: 'snapshotTopLevelAwait' },
          ],
        },
        {
          code: 'await Promise.resolve(1)\n',
          filename: '.claude/hooks/vowen/_shared/legacy.mts',
          errors: [{ messageId: 'snapshotTopLevelAwait' }],
        },
        {
          code: 'export async function load(rel: string) { return import(rel) }\n',
          filename: '.claude/hooks/vowen/_dispatch/loader.mts',
          errors: [{ messageId: 'snapshotDynamicImport' }],
        },
        {
          code: 'export async function load(rel: string) { return import(rel) }\n',
          filename: '.claude/hooks/vowen/dispatch/loader.mts',
          errors: [{ messageId: 'snapshotDynamicImport' }],
        },
        {
          code: 'if (import.meta.url === `file://${process.argv[1]}`) {}\nexport function run() {}\nawait Promise.resolve(1)\n',
          filename: '.claude/hooks/vowen/bundle-safe/index.mts',
          errors: [{ messageId: 'snapshotTopLevelAwait' }],
        },
      ],
    })
  })

  it('handles missing parent, callee, and context.sourceCode.text fallback', () => {
    let reported = 0
    const listener = rule.create({
      filename: 'src/mod.mts',
      sourceCode: { text: '' },
      report: () => {
        reported += 1
      },
    } as never)
    listener.Identifier?.({
      type: 'Identifier',
      name: 'SharedArrayBuffer',
    } as never)
    listener.CallExpression?.({ type: 'CallExpression', callee: null } as never)
    assert.equal(reported, 0)
  })
})
