import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { Type } from '@sinclair/typebox'

interface SchemaValidateMockState {
  setValidatorsPath: (nextPath: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.schemaValidateMocks')
const mockState: SchemaValidateMockState = {
  setValidatorsPath: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:schema-validate-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.schemaValidateMocks')]
          export let ATA_VALIDATORS_PATH = ''
          state.setValidatorsPath = nextPath => {
            ATA_VALIDATORS_PATH = nextPath
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/lib/schema-validate.mts') &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: 'mock:schema-validate-paths' }
    }
    return nextResolve(specifier, context)
  },
})

const { parseSchema, validateSchema } =
  await import('../../../../.vowen/scripts/lib/schema-validate.mts')
hooks.deregister()

function validCompilerOptions(): Record<string, unknown> {
  return {
    abortEarly: false,
    format: 'cjs',
    source: false,
    strictSchema: true,
    useDefaults: false,
  }
}

function canonicalSchemaValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalSchemaValue).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const entries = Object.keys(record)
    .toSorted()
    .filter(key => record[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${canonicalSchemaValue(record[key])}`)
  return `{${entries.join(',')}}`
}

function fnv1a(value: string, seed: number): number {
  let result = seed >>> 0
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 0x01_00_01_93) >>> 0
  }
  return result >>> 0
}

function computeSchemaHash(schema: unknown): string {
  const canonical = canonicalSchemaValue(schema)
  return (
    fnv1a(canonical, 0x81_1c_9d_c5).toString(16).padStart(8, '0') +
    fnv1a(canonical, 0xcb_f2_9c_e4).toString(16).padStart(8, '0')
  )
}

test('validateSchema and parseSchema use runtime validator and cache it per schema', () => {
  const schema = Type.Object({
    name: Type.String(),
    tags: Type.Array(Type.String()),
  })

  const ok = validateSchema(schema, { name: 'vowen', tags: ['a'] })
  assert.deepEqual(ok, { ok: true, value: { name: 'vowen', tags: ['a'] } })

  // Second call hits the WeakMap cache
  assert.deepEqual(parseSchema(schema, { name: 'vowen', tags: ['b'] }), {
    name: 'vowen',
    tags: ['b'],
  })

  const bad = validateSchema(schema, { name: 42, tags: 'nope' })
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.ok(bad.errors.length >= 2)
  }

  assert.throws(() => parseSchema(Type.String(), 123), TypeError)
  assert.throws(
    () => parseSchema(schema, { name: 42, tags: [] }),
    error => error instanceof TypeError && error.message.includes('name: '),
  )
  assert.throws(
    () => parseSchema(Type.String(), 123),
    error => error instanceof TypeError && error.message.includes('(root): '),
  )
})

test('validateSchema falls back to runtime validator when generated artifact does not exist', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'schema-val-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mockState.setValidatorsPath(path.join(dir, 'nonexistent.cjs'))
  const schema = Type.Object({ count: Type.Number() })
  assert.deepEqual(validateSchema(schema, { count: 7 }, 'external-tools'), {
    ok: true,
    value: { count: 7 },
  })
})

test('validateSchema uses generated validator, orders errors, and decodes JSON pointers', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'schema-val-valid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const schema = Type.Object({
    'a/b': Type.String(),
    'c~d': Type.Number(),
    nullable: Type.Union([Type.String(), Type.Null()]),
    omitted: undefined as unknown as ReturnType<typeof Type.String>,
    tuple: Type.Tuple([Type.String(), Type.Number()]),
  })
  const expectedHash = computeSchemaHash(schema)

  const artifactPath = path.join(dir, 'validators.cjs')
  writeFileSync(
    artifactPath,
    `module.exports = {
      metadata: {
        compilerOptions: ${JSON.stringify(validCompilerOptions())},
        formatVersion: 1,
        moduleFormat: 'cjs',
        schemaHashes: {
          'external-tools': ${JSON.stringify(expectedHash)},
        },
      },
      validators: {
        'external-tools': {
          schemaHash: ${JSON.stringify(expectedHash)},
          validate(data) {
            if (data && data.pass === true) {
              return { errors: [], valid: true }
            }
            return {
              valid: false,
              errors: [
                {
                  instancePath: '/c~0d',
                  message: 'expected number',
                  schemaPath: '#/properties/c~0d/type',
                },
                {
                  instancePath: '',
                  message: 'expected object',
                  schemaPath: '#',
                },
                {
                  instancePath: '/a~1b',
                  message: 'expected string',
                  schemaPath: '#/properties/a~1b/type',
                },
              ],
            }
          },
        },
      },
    }`,
    'utf8',
  )

  mockState.setValidatorsPath(artifactPath)

  const valid = validateSchema(schema, { pass: true }, 'external-tools')
  assert.deepEqual(valid, { ok: true, value: { pass: true } })

  const invalid = validateSchema(schema, { pass: false }, 'external-tools')
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    assert.deepEqual(
      invalid.errors.map(issue => ({
        message: issue.message,
        path: issue.path,
      })),
      [
        { message: 'expected object', path: [] },
        { message: 'expected string', path: ['a/b'] },
        { message: 'expected number', path: ['c~d'] },
      ],
    )
  }
})

test('validateSchema rejects corrupt generated validator artifacts with descriptive errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'schema-val-corrupt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const schema = Type.Object({ x: Type.String() })
  const expectedHash = computeSchemaHash(schema)

  let caseIndex = 0
  const writeCase = (source: string): string => {
    caseIndex += 1
    const filePath = path.join(dir, `case-${caseIndex}.cjs`)
    writeFileSync(filePath, source, 'utf8')
    mockState.setValidatorsPath(filePath)
    return filePath
  }

  // 1. CJS load error
  writeCase('throw new Error("bad module")')
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    error =>
      error instanceof Error &&
      error.message.includes('the CommonJS module did not load') &&
      error.cause instanceof Error,
  )

  // 2. Module export is not a plain object
  writeCase('module.exports = []')
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the module export is not an object/,
  )

  // 3. Format version missing / unsupported
  writeCase('module.exports = { metadata: { formatVersion: 2 } }')
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the format version is missing or unsupported/,
  )

  // 4. Module format not cjs
  writeCase(
    'module.exports = { metadata: { formatVersion: 1, moduleFormat: "esm" } }',
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the module format is not cjs/,
  )

  // 5. Missing compiler options
  writeCase(
    'module.exports = { metadata: { formatVersion: 1, moduleFormat: "cjs" } }',
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the compiler options are missing/,
  )

  // 6. Weakened compiler options
  writeCase(
    `module.exports = {
      metadata: {
        formatVersion: 1,
        moduleFormat: "cjs",
        compilerOptions: { abortEarly: true, format: "cjs", source: false, strictSchema: true, useDefaults: false },
      },
    }`,
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the compiler options weaken detailed validation/,
  )

  // 7. Missing schema hash registry
  writeCase(
    `module.exports = {
      metadata: {
        formatVersion: 1,
        moduleFormat: "cjs",
        compilerOptions: ${JSON.stringify(validCompilerOptions())},
      },
    }`,
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the schema hash registry is missing/,
  )

  // 8. Missing validator registry
  writeCase(
    `module.exports = {
      metadata: {
        formatVersion: 1,
        moduleFormat: "cjs",
        compilerOptions: ${JSON.stringify(validCompilerOptions())},
        schemaHashes: {},
      },
    }`,
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /the validator registry is missing/,
  )

  // 9. Missing validator entry
  writeCase(
    `module.exports = {
      metadata: {
        formatVersion: 1,
        moduleFormat: "cjs",
        compilerOptions: ${JSON.stringify(validCompilerOptions())},
        schemaHashes: {},
      },
      validators: {},
    }`,
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /validator lockstep-manifest is missing/,
  )

  // 10. Stale schema hash (validator hash mismatch)
  writeCase(
    `module.exports = {
      metadata: {
        formatVersion: 1,
        moduleFormat: "cjs",
        compilerOptions: ${JSON.stringify(validCompilerOptions())},
        schemaHashes: { "lockstep-manifest": ${JSON.stringify(expectedHash)} },
      },
      validators: {
        "lockstep-manifest": { schemaHash: "0000000000000000", validate() { return { valid: true, errors: [] } } },
      },
    }`,
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /validator lockstep-manifest has a stale schema hash/,
  )

  // 11. Stale schema hash (metadata registry hash mismatch)
  writeCase(
    `module.exports = {
      metadata: {
        formatVersion: 1,
        moduleFormat: "cjs",
        compilerOptions: ${JSON.stringify(validCompilerOptions())},
        schemaHashes: { "lockstep-manifest": "0000000000000000" },
      },
      validators: {
        "lockstep-manifest": { schemaHash: ${JSON.stringify(expectedHash)}, validate() { return { valid: true, errors: [] } } },
      },
    }`,
  )
  assert.throws(
    () => validateSchema(schema, {}, 'lockstep-manifest'),
    /validator lockstep-manifest has a stale schema hash/,
  )
})
