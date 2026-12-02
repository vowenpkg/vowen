import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  editManifestSpans,
  scanJsonStringSpans,
  scanTomlStringSpans,
} from '../../../../../.vowen/scripts/release/bump/span-edit.mts'

describe('scanJsonStringSpans and editManifestSpans (JSON)', () => {
  it('replaces root version even when a nested version appears earlier and preserves exact bytes', () => {
    const raw =
      '\uFEFF{\r\n  "meta": { "version": "9.9.9" },\r\n  "name": "@vowen/demo",\r\n  "version": "1.0.0",\r\n  "dependencies": {\r\n    "@vowen/core": "^1.0.0",\r\n    "keep": "workspace:*"\r\n  }\r\n}\r\n'
    const updated = editManifestSpans('package.json', raw, [
      { path: ['version'], value: '1.2.0' },
      { path: ['dependencies', '@vowen/core'], value: '^1.2.0' },
    ])
    assert.equal(
      updated,
      '\uFEFF{\r\n  "meta": { "version": "9.9.9" },\r\n  "name": "@vowen/demo",\r\n  "version": "1.2.0",\r\n  "dependencies": {\r\n    "@vowen/core": "^1.2.0",\r\n    "keep": "workspace:*"\r\n  }\r\n}\r\n',
    )
  })

  it('scans escaped keys and arrays accurately', () => {
    const spans = scanJsonStringSpans('{"a\\nb":["x","y"]}')
    assert.deepEqual(
      spans.map(span => span.path),
      [
        ['a\nb', 0],
        ['a\nb', 1],
      ],
    )
  })

  it('rejects unsafe replacement values, control chars, duplicate paths, missing paths, and malformed JSON', () => {
    assert.throws(
      () =>
        editManifestSpans('package.json', '{"version":"1.0.0"}', [
          { path: ['version'], value: '1.0.0"\n' },
        ]),
      /Cannot write/,
    )
    assert.throws(
      () =>
        editManifestSpans('package.json', '{"version":"1.0.0"}', [
          { path: ['version'], value: '1.0.0\t' },
        ]),
      /Cannot write/,
    )
    assert.throws(
      () =>
        editManifestSpans('package.json', '{"version":"1.0.0"}', [
          { path: ['version'], value: '1.1.0' },
          { path: ['version'], value: '1.2.0' },
        ]),
      /Duplicate "version" change/,
    )
    assert.equal(
      editManifestSpans('PACKAGE.JSON', '{"version":"1.0.0"}', [
        { path: ['version'], value: '1.1.0' },
      ]),
      '{"version":"1.1.0"}',
    )
    assert.throws(
      () =>
        editManifestSpans('package.json', '{"name":"demo"}', [
          { path: ['version'], value: '1.0.0' },
        ]),
      /Missing "version" string/,
    )
    assert.throws(
      () =>
        editManifestSpans('package.json', '{"version": "unterminated', [
          { path: ['version'], value: '1.0.0' },
        ]),
      /Cannot read/,
    )
  })

  it('returns text unchanged when changes list is empty', () => {
    const raw = '{"version": "1.0.0"}\n'
    assert.equal(editManifestSpans('package.json', raw, []), raw)
  })
})

describe('scanTomlStringSpans and editManifestSpans (TOML)', () => {
  it('preserves comments, inline tables, arrays of tables, and literal quotes', () => {
    const raw = [
      '# Workspace header comment',
      '[workspace.package]',
      "version = '0.1.0' # keep inline comment",
      '',
      '[workspace.dependencies]',
      'core = { path = "crates/core", version = "^0.1.0" }',
      '',
      '[[package]]',
      'name = "core"',
      'version = "0.1.0"',
      'dependencies = [',
      '  "helper 0.1.0",',
      ']',
      '',
    ].join('\n')

    const updated = editManifestSpans('Cargo.toml', raw, [
      { path: ['workspace', 'package', 'version'], value: '0.2.0' },
      {
        path: ['workspace', 'dependencies', 'core', 'version'],
        value: '^0.2.0',
      },
      { path: ['package', 0, 'version'], value: '0.2.0' },
      { path: ['package', 0, 'dependencies', 0], value: 'helper 0.2.0' },
    ])

    assert.equal(
      updated,
      [
        '# Workspace header comment',
        '[workspace.package]',
        "version = '0.2.0' # keep inline comment",
        '',
        '[workspace.dependencies]',
        'core = { path = "crates/core", version = "^0.2.0" }',
        '',
        '[[package]]',
        'name = "core"',
        'version = "0.2.0"',
        'dependencies = [',
        '  "helper 0.2.0",',
        ']',
        '',
      ].join('\n'),
    )
  })

  it('scans multi-line strings and target dependency tables', () => {
    const raw = [
      '[package]',
      'name = "demo"',
      'description = """',
      'hello world"""',
      '',
      "[target.'cfg(unix)'.dependencies]",
      'core = "1.0.0"',
      '',
    ].join('\n')
    const spans = scanTomlStringSpans(raw)
    assert.ok(
      spans.some(
        span =>
          JSON.stringify(span.path) ===
          JSON.stringify(['target', 'cfg(unix)', 'dependencies', 'core']),
      ),
    )
    const updated = editManifestSpans('Cargo.toml', raw, [
      {
        path: ['target', 'cfg(unix)', 'dependencies', 'core'],
        value: '1.1.0',
      },
    ])
    assert.ok(updated.includes('core = "1.1.0"'))
  })
})
