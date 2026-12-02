import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ARTIFACT_LANGUAGES,
  parseNpmArtifactReference,
  renderNpmArtifactName,
  validateArtifactIdentity,
  validateCargoArtifactBindings,
  type ArtifactIdentity,
} from '../../../../.vowen/scripts/naming/artifact.mts'

test('ARTIFACT_LANGUAGES exposes the canonical language list', () => {
  assert.deepEqual(ARTIFACT_LANGUAGES, ['c', 'cpp', 'go', 'js', 'rs', 'ts'])
})

test('validateArtifactIdentity accepts valid identities across all kinds', () => {
  const valid: ArtifactIdentity[] = [
    { kind: 'exe' },
    { kind: 'wasm' },
    { kind: 'bundle', platform: 'linux-x64' },
    { kind: 'exe', name: 'acorn', language: 'rs', platform: 'darwin-arm64' },
    {
      kind: 'node',
      name: 'parser-core',
      language: 'cpp',
      platform: 'linux-x64-gnu',
    },
    { kind: 'node', name: 'helper', language: 'c', platform: 'wasm32-wasi' },
    { kind: 'exe', name: 'tool-2', language: 'go', platform: 'win32-x64' },
    { kind: 'exe', name: 'runner', language: 'js' },
    { kind: 'wasm', name: 'checker', language: 'ts' },
  ]
  for (const identity of valid) {
    assert.doesNotThrow(() => validateArtifactIdentity(identity))
  }
})

test('validateArtifactIdentity rejects invalid kinds, names, languages, and platforms', () => {
  assert.throws(() => validateArtifactIdentity(null), /unknown artifact kind/)
  assert.throws(
    () => validateArtifactIdentity({ kind: 123 }),
    /unknown artifact kind/,
  )
  assert.throws(
    () => validateArtifactIdentity({ kind: 'lib' }),
    /unknown artifact kind/,
  )

  for (const badName of [123, '', 'Bad', '-lead', 'trail-', 'a--b', 'a_b']) {
    assert.throws(
      () => validateArtifactIdentity({ kind: 'exe', name: badName }),
      /logical name must be lowercase words joined by hyphens/,
    )
  }

  assert.throws(
    () => validateArtifactIdentity({ kind: 'exe', language: 'rs' }),
    /language must be c, cpp, go, js, rs, or ts after a logical name/,
  )
  assert.throws(
    () =>
      validateArtifactIdentity({
        kind: 'exe',
        name: 'acorn',
        language: 42,
      }),
    /language must be c, cpp, go, js, rs, or ts after a logical name/,
  )
  assert.throws(
    () =>
      validateArtifactIdentity({
        kind: 'exe',
        name: 'acorn',
        language: 'python',
      }),
    /language must be c, cpp, go, js, rs, or ts after a logical name/,
  )

  assert.throws(
    () => validateArtifactIdentity({ kind: 'wasm', platform: 'linux-x64' }),
    /wasm is platformless/,
  )
  assert.throws(
    () => validateArtifactIdentity({ kind: 'node', platform: 'linux-x64' }),
    /platform is not a napi-rs target/,
  )
  assert.throws(
    () => validateArtifactIdentity({ kind: 'exe', platform: 'linux-x64-gnu' }),
    /platform is not a pack-app triplet/,
  )
  assert.throws(
    () =>
      validateArtifactIdentity({ kind: 'bundle', platform: 'linux-x64-gnu' }),
    /platform is not a pack-app triplet/,
  )
})

test('renderNpmArtifactName formats scoped and unscoped npm names and validates inputs', () => {
  assert.equal(renderNpmArtifactName({ kind: 'wasm' }), 'wasm')
  assert.equal(
    renderNpmArtifactName({
      name: 'acorn',
      language: 'rs',
      kind: 'exe',
      platform: 'linux-x64',
    }),
    'acorn.rs.exe.linux-x64',
  )
  assert.equal(
    renderNpmArtifactName(
      {
        name: 'acorn',
        language: 'rs',
        kind: 'node',
        platform: 'darwin-arm64',
      },
      { scope: 'vowen.dev_1' },
    ),
    '@vowen.dev_1/acorn.rs.node.darwin-arm64',
  )

  assert.throws(
    () => renderNpmArtifactName({ kind: 'bundle', platform: 'linux-x64' }),
    /a toolchain bundle is not an npm implementation package/,
  )
  for (const badScope of ['', '@vowen', '-vowen', 'Vowen']) {
    assert.throws(
      () => renderNpmArtifactName({ kind: 'wasm' }, { scope: badScope }),
      /scope must be an unprefixed npm scope/,
    )
  }
})

test('parseNpmArtifactReference parses valid references and returns undefined for non-artifact names', () => {
  assert.equal(parseNpmArtifactReference('lodash'), undefined)
  assert.equal(parseNpmArtifactReference('@scope/pkg'), undefined)
  assert.equal(parseNpmArtifactReference('@scope'), undefined)

  assert.deepEqual(parseNpmArtifactReference('wasm'), {
    identity: {
      name: undefined,
      language: undefined,
      kind: 'wasm',
      platform: undefined,
    },
    scope: undefined,
    subpath: undefined,
  })

  assert.deepEqual(parseNpmArtifactReference('acorn.exe.linux-x64/bin/acorn'), {
    identity: {
      name: 'acorn',
      language: undefined,
      kind: 'exe',
      platform: 'linux-x64',
    },
    scope: undefined,
    subpath: 'bin/acorn',
  })

  assert.deepEqual(
    parseNpmArtifactReference('@vowen/acorn.rs.node.linux-x64-gnu/index.node'),
    {
      identity: {
        name: 'acorn',
        language: 'rs',
        kind: 'node',
        platform: 'linux-x64-gnu',
      },
      scope: 'vowen',
      subpath: 'index.node',
    },
  )
})

test('parseNpmArtifactReference rejects malformed stems, scopes, bundles, and subpaths', () => {
  assert.throws(
    () => parseNpmArtifactReference('acorn.exe-linux-x64'),
    /semantic axes require dots before the platform triplet/,
  )
  assert.throws(
    () => parseNpmArtifactReference('a.b.c.exe'),
    /unexpected semantic axes/,
  )
  assert.throws(
    () => parseNpmArtifactReference('exe.linux-x64.extra'),
    /unexpected semantic axes/,
  )
  assert.throws(
    () => parseNpmArtifactReference('acorn.py.exe'),
    /unknown implementation language/,
  )
  assert.throws(
    () => parseNpmArtifactReference('acorn.rs.bundle.linux-x64'),
    /a toolchain bundle is not an npm implementation package/,
  )
  assert.throws(
    () => parseNpmArtifactReference('@BadScope/wasm'),
    /scope must be an unprefixed npm scope/,
  )
  assert.throws(
    () => parseNpmArtifactReference('acorn.exe/'),
    /entry subpath must remain inside its package/,
  )
  assert.throws(
    () => parseNpmArtifactReference('acorn.exe/./bin'),
    /entry subpath must remain inside its package/,
  )
  assert.throws(
    () => parseNpmArtifactReference('acorn.exe/../bin'),
    /entry subpath must remain inside its package/,
  )
  assert.throws(
    () => parseNpmArtifactReference('acorn.exe/bin\\acorn'),
    /entry subpath must remain inside its package/,
  )
})

test('validateCargoArtifactBindings validates Cargo families and detects collisions', () => {
  assert.doesNotThrow(() =>
    validateCargoArtifactBindings([
      {
        identity: {
          name: 'acorn',
          language: 'rs',
          kind: 'exe',
          platform: 'linux-x64',
        },
        packageName: 'vowen-acorn',
        crateName: 'vowen_acorn',
      },
      {
        identity: {
          name: 'acorn',
          language: 'rs',
          kind: 'exe',
          platform: 'darwin-arm64',
        },
        packageName: 'vowen-acorn',
        crateName: 'vowen_acorn',
      },
      {
        identity: {
          name: 'lexer',
          language: 'rs',
          kind: 'node',
          platform: 'linux-x64-gnu',
        },
        packageName: 'vowen-lexer',
        crateName: 'vowen_lexer',
      },
    ]),
  )

  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { kind: 'exe' },
          packageName: 'vowen-acorn',
          crateName: 'vowen_acorn',
        },
      ]),
    /Cargo bindings require a named Rust family/,
  )
  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { name: 'acorn', language: 'go', kind: 'exe' },
          packageName: 'vowen-acorn',
          crateName: 'vowen_acorn',
        },
      ]),
    /Cargo bindings require a named Rust family/,
  )
  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { name: 'acorn', language: 'rs', kind: 'exe' },
          packageName: 'vowen.acorn',
          crateName: 'vowen_acorn',
        },
      ]),
    /Cargo package names cannot contain dots/,
  )
  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { name: 'acorn', language: 'rs', kind: 'exe' },
          packageName: 'vowen-acorn',
          crateName: 'vowen-acorn',
        },
      ]),
    /Rust crate names require identifier characters/,
  )

  // Same family bound to two different package/crate pairs.
  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { name: 'acorn', language: 'rs', kind: 'exe' },
          packageName: 'vowen-acorn',
          crateName: 'vowen_acorn',
        },
        {
          identity: { name: 'acorn', language: 'rs', kind: 'node' },
          packageName: 'vowen-acorn-node',
          crateName: 'vowen_acorn_node',
        },
      ]),
    /Cargo family bindings collide/,
  )

  // Different families sharing the normalized Cargo package name (`_` vs `-`).
  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { name: 'acorn', language: 'rs', kind: 'exe' },
          packageName: 'vowen_shared',
          crateName: 'vowen_acorn',
        },
        {
          identity: { name: 'lexer', language: 'rs', kind: 'exe' },
          packageName: 'vowen-shared',
          crateName: 'vowen_lexer',
        },
      ]),
    /Cargo family bindings collide/,
  )

  // Different families sharing the same Rust crate name.
  assert.throws(
    () =>
      validateCargoArtifactBindings([
        {
          identity: { name: 'acorn', language: 'rs', kind: 'exe' },
          packageName: 'vowen-acorn',
          crateName: 'shared_crate',
        },
        {
          identity: { name: 'lexer', language: 'rs', kind: 'exe' },
          packageName: 'vowen-lexer',
          crateName: 'shared_crate',
        },
      ]),
    /Cargo family bindings collide/,
  )
})
