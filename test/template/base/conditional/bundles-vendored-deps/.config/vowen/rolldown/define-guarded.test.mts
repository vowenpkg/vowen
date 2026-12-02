import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

// Resolve pnpm-isolated magic-string for the template module under test.
// Omit deregister in Node 26.
const pnpmDir = path.join(process.cwd(), 'node_modules/.pnpm')
const magicStringEntry = readdirSync(pnpmDir).find(name =>
  name.startsWith('magic-string@'),
)
assert.ok(magicStringEntry, 'expected magic-string in node_modules/.pnpm')
const magicStringUrl = pathToFileURL(
  path.join(
    pnpmDir,
    magicStringEntry,
    'node_modules/magic-string/dist/index.mjs',
  ),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'magic-string') {
      return { shortCircuit: true, url: magicStringUrl }
    }
    return nextResolve(specifier, context)
  },
})

const {
  defineGuardedPlugin,
  isReadPosition,
  langForId,
  matchesChain,
  memberPropName,
  toEntries,
} =
  await import('../../../../../../../../template/base/conditional/bundles-vendored-deps/.config/vowen/rolldown/define-guarded.mts')

type TransformFn = (
  code: string,
  id: string,
  meta?: {
    magicString?: { overwrite: (s: number, e: number, v: string) => void }
  },
) => { code: string; map?: string } | undefined

function getTransform(define: Record<string, string>): TransformFn {
  const plugin = defineGuardedPlugin(define)
  return plugin.transform as unknown as TransformFn
}

test('toEntries splits dotted keys and preserves null prototype', () => {
  const entries = toEntries({ 'process.env.DEBUG': '"1"', __DEV__: 'false' })
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0]?.segments, ['process', 'env', 'DEBUG'])
  assert.equal(entries[0]?.value, '"1"')
  assert.deepEqual(entries[1]?.segments, ['__DEV__'])
  assert.equal(entries[1]?.value, 'false')
  assert.equal(Object.getPrototypeOf(entries[0]), null)
})

test('langForId picks dialect from extension and strips query', () => {
  assert.equal(langForId('app.tsx'), 'tsx')
  assert.equal(langForId('app.tsx?inline'), 'tsx')
  assert.equal(langForId('app.jsx'), 'jsx')
  assert.equal(langForId('app.ts'), 'ts')
  assert.equal(langForId('app.mts?v=1'), 'ts')
  assert.equal(langForId('app.cts'), 'ts')
  assert.equal(langForId('app.js'), 'js')
  assert.equal(langForId('app.mjs'), 'js')
  assert.equal(langForId(undefined), 'js')
})

test('isReadPosition distinguishes read vs write/mutate/binding positions', () => {
  assert.equal(isReadPosition('AssignmentExpression', 'left'), false)
  assert.equal(isReadPosition('AssignmentExpression', 'right'), true)
  assert.equal(isReadPosition('UnaryExpression', 'argument'), false)
  assert.equal(isReadPosition('UnaryExpression', 'operator'), true)
  assert.equal(isReadPosition('UpdateExpression', 'argument'), false)
  assert.equal(
    isReadPosition('AssignmentTargetPropertyIdentifier', 'binding'),
    false,
  )
  assert.equal(isReadPosition('BinaryExpression', 'left'), true)
})

test('memberPropName and matchesChain handle static, computed, and non-matching nodes', () => {
  assert.equal(memberPropName({}), undefined)
  assert.equal(
    memberPropName({ property: { type: 'Identifier', name: 'DEBUG' } }),
    'DEBUG',
  )
  assert.equal(
    memberPropName({ property: { type: 'Literal', value: 'DEBUG' } }),
    'DEBUG',
  )
  assert.equal(
    memberPropName({ property: { type: 'Literal', value: 42 } }),
    undefined,
  )
  assert.equal(memberPropName({ property: { type: 'Identifier' } }), undefined)

  assert.equal(
    matchesChain({ type: 'Identifier', name: '__DEV__' }, ['__DEV__']),
    true,
  )
  assert.equal(
    matchesChain({ type: 'Identifier', name: '__PROD__' }, ['__DEV__']),
    false,
  )
  assert.equal(
    matchesChain(
      {
        type: 'StaticMemberExpression',
        property: { type: 'Identifier', name: 'DEBUG' },
        object: {
          type: 'ComputedMemberExpression',
          property: { type: 'Literal', value: 'env' },
          object: { type: 'Identifier', name: 'process' },
        },
      },
      ['process', 'env', 'DEBUG'],
    ),
    true,
  )
  assert.equal(
    matchesChain(
      {
        type: 'MemberExpression',
        property: { type: 'Identifier', name: 'OTHER' },
        object: { type: 'Identifier', name: 'process' },
      },
      ['process', 'env'],
    ),
    false,
  )
  assert.equal(
    matchesChain({ type: 'Identifier', name: 'process' }, ['process', 'env']),
    false,
  )
})

test('defineGuardedPlugin rewrites read positions across dialects and skips guarded positions', () => {
  const transform = getTransform({
    'process.env.DEBUG': '"on"',
    __DEV__: 'true',
  })

  // Cheap bail when no leading segment is present
  assert.equal(transform('const x = 1', 'a.js'), undefined)

  // Parse error returns undefined without throwing
  assert.equal(transform('const x = process.env.DEBUG + (', 'a.js'), undefined)

  // Guarded write / delete / update positions only -> no rewrite
  const guardedOnly = [
    'process.env.DEBUG = "x";',
    'delete process.env.DEBUG;',
    '__DEV__++;',
    '--__DEV__;',
  ].join('\n')
  assert.equal(transform(guardedOnly, 'guarded.js'), undefined)

  // Mixed read + write in TypeScript, dot + single/double bracket notation
  const tsCode = [
    'const a: string = process.env.DEBUG;',
    "const b = process.env['DEBUG'];",
    'const c = process.env["DEBUG"];',
    'delete process.env.DEBUG;',
    'if (__DEV__) { __DEV__ = false; }',
  ].join('\n')
  const tsResult = transform(tsCode, 'mod.ts')
  assert.ok(tsResult)
  assert.match(tsResult.code, /const a: string = "on";/)
  assert.match(tsResult.code, /const b = "on";/)
  assert.match(tsResult.code, /const c = "on";/)
  assert.match(tsResult.code, /delete process\.env\.DEBUG;/)
  assert.match(tsResult.code, /if \(true\) \{ __DEV__ = false; \}/)
  assert.equal(typeof tsResult.map, 'string')

  // TSX and JSX dialects
  const tsxResult = transform(
    'const el = <div data-x={__DEV__ as boolean} />;',
    'comp.tsx',
  )
  assert.ok(tsxResult)
  assert.match(tsxResult.code, /data-x=\{true as boolean\}/)

  const jsxResult = transform('const el = <span>{__DEV__}</span>;', 'comp.jsx')
  assert.ok(jsxResult)
  assert.match(jsxResult.code, /<span>\{true\}<\/span>/)

  // Dynamic / non-matching member chains remain untouched
  assert.equal(
    transform('const k = "DEBUG"; const v = process.env[k];', 'dyn.js'),
    undefined,
  )
  assert.equal(transform('const v = other.env.DEBUG;', 'other.js'), undefined)
})

test('defineGuardedPlugin uses native MagicString when provided in meta', () => {
  const transform = getTransform({ __DEV__: 'false' })
  const overwrites: Array<[number, number, string]> = []
  const fakeNative = {
    overwrite(start: number, end: number, value: string) {
      overwrites.push([start, end, value])
    },
  }

  const result = transform('export const dev = __DEV__;', 'entry.mts', {
    magicString: fakeNative,
  })
  assert.ok(result)
  assert.equal(result.code as unknown, fakeNative)
  assert.equal(result.map, undefined)
  assert.deepEqual(overwrites, [[19, 26, 'false']])
})
