import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { exactAlias } from '../../../packages/pasta/rolldown/plugins/exact-alias.mts'
import { unreachableModules } from '../../../packages/pasta/rolldown/plugins/unreachable.mts'
import { sourceOverride } from '../../../packages/pasta/rolldown/plugins/source-override.mts'
import { outputPolicy } from '../../../packages/pasta/rolldown/plugins/output-policy.mts'
import { buildReport } from '../../../packages/pasta/rolldown/plugins/build-report.mts'
import { directCjsCalls } from '../../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'
const runtime = process.env.VOWEN_ROLLDOWN_MODULE
async function build(code, plugins = [], extra = {}) {
  const { rolldown } = await import(pathToFileURL(runtime))
  const bundle = await rolldown({
    input: 'fixture:entry',
    experimental: { importAttributes: true },
    plugins: [
      {
        name: 'fixture',
        resolveId: id => (id === 'fixture:entry' ? id : null),
        load: id => (id === 'fixture:entry' ? code : null),
      },
      ...plugins,
    ],
    ...extra,
  })
  try {
    return await bundle.generate({ format: 'esm' })
  } finally {
    await bundle.close()
  }
}
test('exact aliases do not capture similarly named packages', () => {
  const plugin = exactAlias({ foo: '/tmp/foo.mjs' })
  assert.equal(plugin.resolveId('foo'), '/tmp/foo.mjs')
  assert.equal(plugin.resolveId('foobar'), null)
  assert.equal(plugin.resolveId('foo/subpath'), null)
  assert.throws(() => exactAlias({ foo: './relative.mjs' }), /absolute/)
})
test('unreachable declarations reject missing reasons and duplicate exports', () => {
  assert.throws(() => unreachableModules({ x: { exports: ['foo'] } }), /reason/)
  assert.throws(
    () => unreachableModules({ x: { reason: 'unused', exports: ['a', 'a'] } }),
    /duplicate/,
  )
})
test(
  'all promoted plugins work in an actual build',
  { skip: !runtime },
  async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-plugins-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const target = path.join(root, 'lib.mjs'),
      source = 'export const value = 1;'
    writeFileSync(target, source)
    const override = {
      [target]: {
        sha256: createHash('sha256').update(source).digest('hex'),
        code: 'export const value = 2;',
        reason: 'fixture',
      },
    }
    const output = await build(
      `import {value} from 'value';import x from 'unreachable';export {value};if(false)x();`,
      [
        exactAlias({ value: target }),
        sourceOverride(override),
        unreachableModules({
          unreachable: { exports: ['default'], reason: 'false branch' },
        }),
        outputPolicy({ maxChunks: 1, maxBytes: 1000 }),
        buildReport(),
        directCjsCalls(),
      ],
    )
    const chunk = output.output.find(o => o.type === 'chunk')
    const executed = await import(
      'data:text/javascript;base64,' +
        Buffer.from(chunk.code).toString('base64')
    )
    assert.equal(executed.value, 2)
    const report = JSON.parse(
      output.output.find(o => o.fileName === 'vowen-build-report.json').source,
    )
    assert.equal(report.chunks.length, 1)
    assert.equal(report.chunks[0].bytes, Buffer.byteLength(chunk.code))
    writeFileSync(target, 'export const value = 3;')
    await assert.rejects(
      build(`import {value} from 'value';console.log(value)`, [
        exactAlias({ value: target }),
        sourceOverride(override),
      ]),
      /upstream change/,
    )
  },
)
test(
  'reachable stubs fail; emitted externals and byte budgets are enforced',
  { skip: !runtime },
  async () => {
    await assert.rejects(
      build(`import start from 'optional';start()`, [
        unreachableModules({
          optional: { reason: 'disabled', exports: ['default'] },
        }),
      ]),
      /Unreachable assertion failed/,
    )
    await assert.rejects(
      build(
        `import fs from 'node:fs';console.log(fs)`,
        [outputPolicy({ forbidImports: ['node:fs'] })],
        { external: ['node:fs'] },
      ),
      /Forbidden emitted import/,
    )
    await assert.rejects(
      build(`console.log('abc')`, [outputPolicy({ maxBytes: 1 })]),
      /byte budget exceeded/,
    )
    assert.throws(() => outputPolicy({ maxBytes: -1 }), /Invalid/)
  },
)
