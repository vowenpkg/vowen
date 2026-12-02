import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { verify } from 'ata-validator/build'
import { isValid, validate } from '../../src/vowen/config.validator.mts'

const schemaPath = fileURLToPath(
  new URL('../../src/vowen/config.schema.json', import.meta.url),
)
const validatorPath = fileURLToPath(
  new URL('../../src/vowen/config.validator.mts', import.meta.url),
)
const schema = JSON.parse(readFileSync(schemaPath, 'utf8'))

function resolveSchema(current) {
  if (!current.$ref) {
    return current
  }
  const name = current.$ref.split('/').at(-1)
  return schema.$defs[name]
}

function validString(current) {
  if (current.format === 'email') {
    return 'agent@example.com'
  }
  if (current.pattern?.includes('github/workflows')) {
    return '.github/workflows/ci.yml'
  }
  if (current.pattern?.includes('ya?ml')) {
    return 'ci.yml'
  }
  if (current.pattern?.includes('https')) {
    return 'https://example.com'
  }
  if (current.pattern?.includes('a-z0-9')) {
    return 'project-name'
  }
  return 'source/path'
}

function validObject(current) {
  const result = Object.fromEntries(
    Object.entries(current.properties ?? {}).map(([key, value]) => [
      key,
      validValue(value),
    ]),
  )
  if (current.additionalProperties && current.additionalProperties !== false) {
    result.example = validValue(current.additionalProperties)
  }
  return result
}

function validValue(input) {
  const current = resolveSchema(input)
  if (Object.hasOwn(current, 'const')) {
    return current.const
  }
  if (current.enum) {
    return current.enum[0]
  }
  if (current.anyOf) {
    return validValue(current.anyOf[0])
  }
  switch (current.type) {
    case 'object':
      return validObject(current)
    case 'array':
      return Array.from({ length: Math.max(1, current.minItems ?? 0) }, () =>
        validValue(current.items ?? {}),
      )
    case 'string':
      return validString(current)
    case 'integer':
    case 'number':
      return current.minimum ?? 0
    case 'boolean':
      return true
    default:
      return null
  }
}

function invalidValue(input) {
  const current = resolveSchema(input)
  if (current.anyOf) {
    return '../invalid/path'
  }
  if (current.type === 'object') {
    return Object.fromEntries(
      Object.entries(current.properties ?? {}).map(([key, value]) => [
        key,
        invalidValue(value),
      ]),
    )
  }
  if (current.type === 'array') {
    return [invalidValue(current.items ?? {})]
  }
  return edgeValues(current)[0]
}

function writeAt(root, keys, value) {
  const result = structuredClone(root)
  const parent = keys.slice(0, -1).reduce((node, key) => node[key], result)
  parent[keys.at(-1)] = value
  return result
}

function removeAt(root, keys) {
  const result = structuredClone(root)
  const parent = keys.slice(0, -1).reduce((node, key) => node[key], result)
  delete parent[keys.at(-1)]
  return result
}

function edgeValues(input) {
  const current = resolveSchema(input)
  const values = []
  if (current.type === 'string') {
    values.push(null, {}, [])
    if (current.minLength) {
      values.push('')
    }
    if (current.pattern) {
      values.push('../bad\\name')
    }
    if (current.format === 'email') {
      values.push('not-an-email')
    }
  } else if (current.type === 'integer' || current.type === 'number') {
    values.push(
      null,
      '1',
      {},
      current.minimum === undefined ? -1 : current.minimum - 1,
    )
  } else if (current.type === 'boolean') {
    values.push(null, 'true', 1, {})
  } else if (current.type === 'array') {
    values.push(null, {}, 'value')
  } else if (current.type === 'object') {
    values.push(null, [], 'value')
  }
  if (current.enum) {
    values.push('__unsupported_enum_value__')
  }
  if (Object.hasOwn(current, 'const')) {
    values.push(
      typeof current.const === 'number' ? current.const + 1 : '__invalid__',
    )
  }
  if (current.anyOf) {
    values.push('../invalid/path')
  }
  return values
}

function collectObjectCases(current, keys, cases) {
  for (const required of current.required ?? []) {
    cases.push({
      removeKeys: [...keys, required],
      label: `${keys.join('.')} missing required ${required}`,
    })
  }
  if (current.additionalProperties === false) {
    cases.push({
      keys,
      value: { ...validValue(current), unexpected: true },
      replace: true,
      label: `${keys.join('.')} additional property`,
    })
  }
  for (const [name, property] of Object.entries(current.properties ?? {})) {
    collectCases(property, [...keys, name], cases)
  }
}

function collectArrayCases(current, keys, cases) {
  const item = current.items ?? {}
  collectCases(item, [...keys, 0], cases)
  if (current.uniqueItems) {
    const value = validValue(item)
    cases.push({
      keys,
      value: [value, structuredClone(value)],
      replace: true,
      label: `${keys.join('.')} duplicate array values`,
    })
  }
  if (current.minItems) {
    cases.push({
      keys,
      value: [],
      replace: true,
      label: `${keys.join('.')} minimum array size`,
    })
  }
}

function collectCases(input, keys = [], cases = []) {
  const current = resolveSchema(input)
  for (const value of edgeValues(current)) {
    cases.push({ keys, value, label: `${keys.join('.')} type/constraint` })
  }
  if (current.type === 'object') {
    collectObjectCases(current, keys, cases)
  } else if (current.type === 'array') {
    collectArrayCases(current, keys, cases)
  } else if (current.anyOf) {
    for (const branch of current.anyOf) {
      cases.push({
        keys,
        value: validValue(branch),
        replace: true,
        label: `${keys.join('.')} valid union branch`,
      })
      collectCases(branch, keys, cases)
    }
  }
  return cases
}

const validConfig = validValue(schema)

function nullPrototype(value) {
  if (Array.isArray(value)) {
    return value.map(nullPrototype)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  return Object.assign(
    Object.create(null),
    Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, nullPrototype(child)]),
    ),
  )
}

test('configuration schema accepts a fixture that exercises every optional property', () => {
  assert.equal(validate(validConfig).valid, true)
  assert.equal(isValid(validConfig), true)
})

test('generated validator agrees with ATA over generated valid and invalid configurations', async () => {
  const report = await verify.verifyOne({
    schemaFile: schemaPath,
    moduleFile: validatorPath,
    schema,
    generate: 1000,
  })
  assert.equal(report.missing, false, verify.renderReport([report]))
  assert.equal(report.stale, false, verify.renderReport([report]))
  assert.equal(report.error, null, verify.renderReport([report]))
  assert.equal(verify.ok(report), true, verify.renderReport([report]))
  assert.ok(report.documents >= 1000)
  assert.equal(report.agree, report.documents)
  assert.deepEqual(report.disagreements, [])
})

test('configuration schema rejects invalid types, constraints, missing keys, and unknown properties', () => {
  const cases = collectCases(schema)
  let rejected = 0
  for (const candidate of cases) {
    let value
    if (candidate.removeKeys) {
      value = removeAt(validConfig, candidate.removeKeys)
    } else if (candidate.replace) {
      value = candidate.keys.length
        ? writeAt(validConfig, candidate.keys, candidate.value)
        : candidate.value
    } else if (candidate.keys.length === 0) {
      value = candidate.value
    } else {
      value = writeAt(validConfig, candidate.keys, candidate.value)
    }
    if (!validate(value).valid) {
      rejected++
    }
    assert.equal(isValid(value), validate(value).valid, candidate.label)
  }
  assert.ok(
    rejected > 100,
    `rejected ${rejected} of ${cases.length} generated schema edge cases`,
  )
})

test('configuration validator aggregates errors across a malformed full config', () => {
  const result = validate(invalidValue(schema))
  assert.equal(result.valid, false)
  assert.ok(result.errors.length > 16)
  assert.ok(
    result.errors.some(error => error.keyword === 'anyOf'),
    'includes a grouped repository-path error',
  )
  assert.ok(
    validate({}).errors.some(error => error.keyword === 'required'),
    'reports required properties when the root object is empty',
  )
})

test('configuration validator handles null-prototype objects and checks required keys', () => {
  const value = nullPrototype(validConfig)
  assert.equal(validate(value).valid, true)
  assert.equal(isValid(value), true)
  delete value.project.build.source
  assert.equal(validate(value).valid, false)
  assert.equal(isValid(value), false)
  value.project.build.source = 'npm-registry'
  delete value.contexts[0].path
  assert.equal(validate(value).valid, false)
})

test('configuration validator rejects missing required and unknown keys on null-prototype objects', () => {
  const cases = collectCases(schema)
  let checked = 0
  for (const candidate of cases) {
    if (candidate.removeKeys) {
      const value = nullPrototype(validConfig)
      const parent = candidate.removeKeys
        .slice(0, -1)
        .reduce((node, key) => node[key], value)
      delete parent[candidate.removeKeys.at(-1)]
      assert.equal(validate(value).valid, false, candidate.label)
      checked++
    } else if (candidate.replace && candidate.keys) {
      const value = nullPrototype(validConfig)
      const parent = candidate.keys.reduce((node, key) => node[key], value)
      if (parent && typeof parent === 'object' && !Array.isArray(parent)) {
        parent.unexpected = true
        assert.equal(validate(value).valid, false, candidate.label)
        checked++
      }
    }
  }
  assert.ok(checked > 20, `checked ${checked} null-prototype schema cases`)
})

test('configuration validator exercises each repository path union branch', () => {
  const value = structuredClone(validConfig)
  value.project.build.coverageArtifacts = ['coverage/native.json']
  value.project.capabilities = {
    cargo: ['crates/core/Cargo.toml'],
    cpp: ['native/CMakeLists.txt'],
    go: ['go.mod'],
    swift: ['Package.swift'],
  }
  value.project.documentation.surfaces[0].sources = ['docs/api.mts']
  value.project.quality.testLanes = {
    fast: ['test/unit'],
    mid: ['test/integration'],
    slow: ['test/e2e'],
  }
  value.project = {
    ...value.project,
    build: {
      ...value.project.build,
      source: 'npm-registry',
      artifact: 'js',
      coverageArtifacts: ['coverage/native.json'],
    },
    release: { versionSource: 'src/version.mjs' },
    quality: {
      ...value.project.quality,
      testLanes: {
        fast: ['test/unit'],
        mid: ['test/integration'],
        slow: ['test/e2e'],
      },
    },
    capabilities: value.project.capabilities,
    documentation: value.project.documentation,
  }
  value.contexts = [{ path: 'src/vowen', profile: 'javascript' }]
  value.project.quality.untestedEntryScripts = {
    grandfathered: ['scripts/legacy.mjs', 'scripts/setup.mts'],
  }
  assert.equal(validate(value).valid, true)
})

test('configuration validator counts Unicode code points and checks large unique arrays', () => {
  const shortString = structuredClone(validConfig)
  shortString.snippets = ['x']
  assert.equal(validate(shortString).valid, true)

  const unicode = structuredClone(validConfig)
  unicode.snippets = ['😀']
  assert.equal(validate(unicode).valid, true)

  const loneSurrogate = structuredClone(validConfig)
  loneSurrogate.project.git.identity.canonical.name = '\ud800'
  loneSurrogate.snippets = ['\ud800']
  assert.equal(validate(loneSurrogate).valid, true)

  const primitive = structuredClone(validConfig)
  primitive.snippets = Array.from({ length: 13 }, (_, index) => `item-${index}`)
  assert.equal(validate(primitive).valid, true)
  primitive.snippets[12] = primitive.snippets[0]
  assert.equal(validate(primitive).valid, false)

  const objects = structuredClone(validConfig)
  objects.contexts = Array.from({ length: 13 }, (_, index) => ({
    path: `path-${index}`,
    profile: 'javascript',
  }))
  assert.equal(validate(objects).valid, true)
  objects.contexts[12] = structuredClone(objects.contexts[0])
  assert.equal(validate(objects).valid, false)
  objects.contexts[12].path = 'path-12'

  objects.project.quality.untestedEntryScripts.grandfathered = Array.from(
    { length: 13 },
    (_, index) => `scripts/${index}.mjs`,
  )
  assert.equal(validate(objects).valid, true)
  objects.project.quality.untestedEntryScripts.grandfathered[12] =
    objects.project.quality.untestedEntryScripts.grandfathered[0]
  assert.equal(validate(objects).valid, false)
})

test('configuration validator resolves collisions in large unique object arrays', () => {
  const config = structuredClone(validConfig)
  const base = Array.from({ length: 13 }, (_, index) => ({
    path: `path-${index}`,
    profile: 'javascript',
  }))
  // These distinct paths collide under the generated validator's FNV string
  // hash. The object hashes also match because both records have identical
  // keys and profiles, so equality must fall back to structural comparison.
  const pair = [
    { path: 'path-1c1zmew-ld2', profile: 'javascript' },
    { path: 'path-shjt6e-tzo', profile: 'javascript' },
  ]
  config.contexts = [...base.slice(0, 11), ...pair]
  assert.equal(validate(config).valid, true)
  assert.equal(isValid(config), true)
  config.contexts[12] = structuredClone(config.contexts[11])
  assert.equal(validate(config).valid, false)
  assert.equal(isValid(config), false)
})

test('configuration validator hashes malformed nested unique items before rejection', () => {
  const config = structuredClone(validConfig)
  // `_uq` hashes arrays longer than 12 entries before the validator checks
  // each item. The schema rejects these values, but this exercises every JSON
  // value kind handled by the generated structural hash helper.
  config.contexts = [
    null,
    false,
    true,
    0,
    42,
    0.5,
    'text',
    [],
    [null, false, 3, 0.5, 'nested', []],
    { nested: { value: 'first' } },
    { nested: { value: 'second' } },
    { nested: { value: 'first' } },
    { nested: { value: 'third' } },
  ]
  assert.equal(validate(config).valid, false)
  assert.equal(isValid(config), false)
})

test('configuration validator rejects inherited required keys and invalid roots', () => {
  const inherited = Object.create({ schemaVersion: 2 })
  inherited.snippets = []
  inherited.contexts = []
  assert.equal(validate(inherited).valid, false)
  assert.equal(isValid({}), false)
  assert.equal(validate(null).valid, false)
  assert.equal(validate([]).valid, false)
})

test('configuration validator escapes JSON pointer keys and checks build allow-list values', () => {
  const config = structuredClone(validConfig)
  config.project.workspace.allowBuilds = {
    accepted: true,
    'bad/key~name': 'yes',
  }
  const result = validate(config)
  assert.equal(result.valid, false)
  assert.ok(
    result.errors.some(error => error.instancePath.includes('bad~1key~0name')),
  )
  assert.ok(
    result.errors.some(error => error.instancePath.includes('allowBuilds')),
  )
  assert.equal(isValid(config), false)
})

test('configuration validator accepts supported email forms and rejects malformed addresses', () => {
  const config = structuredClone(validConfig)
  const canonical = config.project.git.identity.canonical
  for (const email of [
    'person+tag@example.com',
    '"quoted local"@example.com',
    'person@[192.0.2.1]',
    'person@[IPv6:2001:db8::1]',
  ]) {
    canonical.email = email
    assert.equal(validate(config).valid, true, email)
  }
  for (const email of [
    '.person@example.com',
    'person..name@example.com',
    'person@example..com',
    'person@[999.0.0.1]',
    'person@[IPv6:not-an-address]',
    '"@example.com',
    '"a\\"@example.com',
    '"a"b"@example.com',
    'person@[1.2.3]',
    `person@${'a'.repeat(254)}`,
    'person@example_.com',
    `person@${'a'.repeat(64)}.com`,
    'person@example-.com',
    'person@example.com.',
  ]) {
    canonical.email = email
    assert.equal(validate(config).valid, false, email)
  }
})

test('configuration validator validates optional presets list', () => {
  const base = {
    schemaVersion: 2,
    snippets: ['repository/commands'],
    contexts: [],
  }
  assert.equal(validate(base).valid, true)
  assert.equal(
    validate({ ...base, presets: ['fmt/recommended', 'check/ci'] }).valid,
    true,
  )
  assert.equal(validate({ ...base, presets: [] }).valid, true)
  assert.equal(validate({ ...base, presets: [''] }).valid, false)
  assert.equal(validate({ ...base, presets: ['fmt', 'fmt'] }).valid, false)
  assert.equal(validate({ ...base, presets: [123] }).valid, false)
  assert.equal(validate({ ...base, presets: 'fmt' }).valid, false)
})
