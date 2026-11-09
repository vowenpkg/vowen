import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { vowenReplacements } from '../../catalog/build/rolldown.mjs'
import { normalizeBundleRegions } from '../../template/base/universal/.config/vowen/rolldown/bundle-regions.mts'
const runtime = process.env.VOWEN_ROLLDOWN_MODULE

test('bundle region paths are normalized without a shared utility package', () => {
  assert.equal(
    normalizeBundleRegions(
      '//#region C:\\repo\\node_modules\\pkg\\dist\\index.js',
    ),
    '//#region node_modules/pkg/dist/index.js',
  )
  assert.equal(
    normalizeBundleRegions('//#region /repo/src/index.mjs'),
    '//#region /repo/src/index.mjs',
  )
})

async function build(code, options) {
  const { rolldown } = await import(pathToFileURL(runtime))
  const bundle = await rolldown({
    input: 'fixture:entry',
    plugins: [
      {
        name: 'fixture',
        resolveId: id => (id === 'fixture:entry' ? id : null),
        load: id => (id === 'fixture:entry' ? code : null),
      },
      vowenReplacements(options),
    ],
  })
  try {
    return await bundle.generate({ format: 'esm' })
  } finally {
    await bundle.close()
  }
}
test(
  'Rolldown replaces a package, removes dead stub, and emits evidence',
  { skip: !runtime },
  async () => {
    const result = await build(
      `import hasOwn from 'hasown'; import { unused } from 'never'; export const answer = hasOwn({a:1},'a'); if(false) unused();`,
      {
        packages: ['hasown'],
        unreachable: {
          never: { exports: ['unused'], reason: 'disabled feature' },
        },
      },
    )
    const code = result.output.find(item => item.type === 'chunk').code
    const executed = await import(
      'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
    )
    assert.equal(executed.answer, true)
    const report = JSON.parse(
      result.output.find(item => item.fileName === 'vowen-reachability.json')
        .source,
    )
    assert.equal(report.replacements[0].source, 'hasown')
    assert.equal(report.unreachable[0].removed, true)
  },
)
test(
  'Rolldown rejects a supposedly unreachable stub that survives tree shaking',
  { skip: !runtime },
  async () => {
    await assert.rejects(
      build(`import { needed } from 'never'; needed();`, {
        unreachable: {
          never: { exports: ['needed'], reason: 'should be absent' },
        },
      }),
      /unreachable assertion failed/,
    )
  },
)
test(
  'Rolldown respects explicit package subpaths and rejects unexported paths',
  { skip: !runtime },
  async () => {
    const result = await build(
      `import flatten from 'array-flatten/array-flatten'; console.log(flatten([1,[2]]));`,
      { packages: ['array-flatten'] },
    )
    assert.ok(result.output.some(item => item.type === 'chunk'))
    await assert.rejects(
      build(`import x from 'hasown/nonexistent'; console.log(x);`, {
        packages: ['hasown'],
      }),
      /Missing replacement target/,
    )
  },
)
