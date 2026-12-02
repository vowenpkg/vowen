import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  primordialTransform,
  transformPrimordials,
} from '../../../packages/prim/src/transform.mts'
import { apply, plan } from '../../../src/vowen/plan.mts'

function fixture(t: { after: (fn: () => void) => void }) {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-transform-')),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const surface = path.join(root, 'primordials')
  mkdirSync(surface)
  writeFileSync(
    path.join(surface, 'object.mjs'),
    'export const ObjectKeys = Object.keys\n',
  )
  writeFileSync(
    path.join(surface, 'math.mjs'),
    'export const MathCeil = Math.ceil\n',
  )
  writeFileSync(
    path.join(surface, 'array.mjs'),
    'export const ArrayPrototypeMap = Function.prototype.call.bind(Array.prototype.map)\n',
  )
  return { root, surface }
}

test('in-memory transformation uses copied leaves, preserves Unicode values, and never writes its input', async t => {
  const { root, surface } = fixture(t)
  const id = path.join(root, 'entry.mjs')
  const disk = "export const answer = 'disk'\n"
  writeFileSync(id, disk)
  const source =
    "// 😀\nexport const answer = Object.keys({ '😀': 1, b: 2 }); export const rounded = Math.ceil(1.2)\n"
  const result = await transformPrimordials(source, id, {
    include: selected => selected === id,
    surface,
  })
  assert.ok(result)
  assert.equal(result.map, null)
  assert.equal(result.rewrites, 2)
  assert.equal(readFileSync(id, 'utf8'), disk)
  const output = path.join(root, 'output.mjs')
  writeFileSync(output, result.code)
  const executed = await import(pathToFileURL(output).href)
  assert.deepEqual(executed.answer, ['😀', 'b'])
  assert.equal(executed.rounded, 2)
  assert.equal(
    await transformPrimordials(result.code, id, {
      include: () => true,
      surface,
    }),
    null,
  )
})

test('selection is mandatory and surface, query, virtual, and excluded modules remain untouched', async t => {
  const { root, surface } = fixture(t)
  const source = 'export const value = Object.keys({ a: 1 })'
  const id = path.join(root, 'entry.mjs')
  assert.throws(
    () => primordialTransform({ surface } as never),
    /explicit include/,
  )
  for (const excluded of [
    id + '?raw',
    id + '#hash',
    id + '.cjs',
    id + '.cts',
    id + '.jsx',
    id + '.tsx',
    '\0virtual.mjs',
    path.join(surface, 'object.mjs'),
  ]) {
    assert.equal(
      await transformPrimordials(source, excluded, {
        include: () => true,
        surface,
      }),
      null,
    )
  }
  assert.equal(
    await transformPrimordials(source, id, { include: () => false, surface }),
    null,
  )
  assert.equal(
    await transformPrimordials('this is not valid JS!', id, {
      include: () => true,
      surface,
    }),
    null,
  )
})

test('shadowed globals, optional calls, computed calls, and guessed prototypes preserve their behavior', async t => {
  const { root, surface } = fixture(t)
  const cases = [
    "const Object = { keys: () => ['custom'] }; export const value = Object.keys()",
    "export function run(Object) { return Object.keys() }; export const value = run({ keys: () => ['parameter'] })",
    'const Object = undefined; export const value = Object?.keys()',
    "export const value = Object['keys']({ computed: 1 })",
    'export const value = Object.keys?.({ optional: 1 })',
    "const arr = { map: () => 'custom-map' }; export const value = arr.map(x => x)",
    "const ObjectKeys = () => ['local']; export function run() { return Object.keys({ a: 1 }) }; export const value = ObjectKeys()",
    "export const value = (() => { const ObjectKeys = () => ['nested']; return Object.keys({ a: 1 }) })()",
  ]
  const expected = [
    ['custom'],
    ['parameter'],
    undefined,
    ['computed'],
    ['optional'],
    'custom-map',
    ['local'],
    ['a'],
  ]
  for (const [index, source] of cases.entries()) {
    const id = path.join(root, `case-${index}.mjs`)
    const result = await transformPrimordials(source, id, {
      include: () => true,
      surface,
    })
    assert.equal(result, null)
    writeFileSync(id, source)
    assert.deepEqual(
      (await import(pathToFileURL(id).href)).value,
      expected[index],
    )
  }
})

test('TypeScript annotations remain valid while transformed results retain their values', async t => {
  const { root, surface } = fixture(t)
  const id = path.join(root, 'entry.mts')
  const result = await transformPrimordials(
    'export const value: number = Math.ceil(2.2)',
    id,
    { include: () => true, surface },
  )
  assert.ok(result)
  writeFileSync(id, result.code)
  assert.equal((await import(pathToFileURL(id).href)).value, 3)
})

const runtime = process.env.VOWEN_ROLLDOWN_MODULE
test(
  'copied adapter builds with real Rolldown and executes hardened calls and custom receivers',
  { skip: !runtime },
  async t => {
    const { root } = fixture(t)
    apply(
      plan(root, [
        'cli/prim',
        'utility/primordials/object',
        'utility/primordials/math',
        'utility/primordials/array',
      ]),
    )
    const copied = path.join(root, '.vowen/scripts/cli/prim')
    const surface = path.join(root, '.vowen/scripts/lib/primordials')
    const { primordialTransform: copiedAdapter } = await import(
      pathToFileURL(path.join(copied, 'src/index.mjs')).href
    )
    const entry = path.join(root, 'entry.mjs')
    writeFileSync(
      entry,
      [
        'export function keys(value) { return Object.keys(value) }',
        'export function rounded(value) { return Math.ceil(value) }',
        "const arr = { map: () => 'custom-map' }; export const custom = arr.map(x => x)",
        'export const optional = Object?.keys({ optional: true })',
      ].join('\n'),
    )
    const { rolldown } = await import(pathToFileURL(runtime!).href)
    const bundle = await rolldown({
      platform: 'node',
      experimental: { importAttributes: true },
      input: entry,
      plugins: [copiedAdapter({ include: id => id === entry, surface })],
    })
    try {
      const generated = await bundle.generate({ format: 'esm' })
      const chunk = generated.output.find(item => item.type === 'chunk')
      assert.ok(chunk)
      const builtFile = path.join(root, 'bundle.mjs')
      writeFileSync(builtFile, chunk.code)
      const executed = await import(pathToFileURL(builtFile).href)
      assert.deepEqual(executed.keys({ one: 1, two: 2 }), ['one', 'two'])
      assert.equal(executed.rounded(3.2), 4)
      assert.equal(executed.custom, 'custom-map')
      assert.deepEqual(executed.optional, ['optional'])
      const original = Object.keys
      try {
        Object.keys = (() => ['poisoned']) as typeof Object.keys
        assert.deepEqual(executed.keys({ retained: true }), ['retained'])
      } finally {
        Object.keys = original
      }
    } finally {
      await bundle.close()
    }
  },
)
