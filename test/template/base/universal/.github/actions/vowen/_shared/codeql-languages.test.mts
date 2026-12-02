import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ALWAYS_EXPECTED_LANGUAGES,
  CANONICAL_JS_IDENTIFIER,
  CODEQL_LANGUAGE_GLOBS,
  EXCLUDED_PATH_SEGMENT,
  planCodeqlMatrix,
  presentCodeqlLanguages,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/codeql-languages.mts'
import runnerImages from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/runner-images.json' with { type: 'json' }

describe('codeql-languages', () => {
  it('exposes frozen constants and expected language globs', () => {
    assert.equal(CANONICAL_JS_IDENTIFIER, 'javascript-typescript')
    assert.deepEqual(ALWAYS_EXPECTED_LANGUAGES, ['actions'])
    assert.equal(EXCLUDED_PATH_SEGMENT, 'fixtures')
    assert.equal(Object.isFrozen(ALWAYS_EXPECTED_LANGUAGES), true)
    assert.equal(Object.isFrozen(CODEQL_LANGUAGE_GLOBS), true)
    assert.equal(Object.getPrototypeOf(CODEQL_LANGUAGE_GLOBS), null)
    assert.ok(CODEQL_LANGUAGE_GLOBS[CANONICAL_JS_IDENTIFIER].includes('*.mts'))
  })

  it('detects languages case-insensitively while excluding fixtures and dot paths', () => {
    assert.deepEqual(presentCodeqlLanguages([]), ['actions'])

    const detected = presentCodeqlLanguages([
      '.',
      './',
      'README.md',
      'Makefile',
      'fixtures/ignored.py',
      'test/fixtures/ignored.rs',
      'src\\fixtures\\ignored.go',
      'src/my-fixtures/kept.rb',
      'src/main.CPP',
      'src/Program.cs',
      'src/app.MTS',
      'src/legacy.jsx',
      'src/App.java',
      'src/Script.PY',
      'src/lib.rs',
      'src\\ios\\View.swift',
    ])

    assert.deepEqual(detected, [
      'actions',
      'c-cpp',
      'csharp',
      'java-kotlin',
      'javascript-typescript',
      'python',
      'ruby',
      'rust',
      'swift',
    ])
  })

  it('plans CodeQL matrix with correct build-mode and runner per language', () => {
    const linuxLabel = runnerImages.roles['linux-x64'].label
    const macosLabel = runnerImages.roles['macos-arm64'].label

    const javaOnly = planCodeqlMatrix([
      'src/Main.java',
      'test/fixtures/Ignored.kt',
      'cmd/main.go',
      'ios/App.swift',
      'web/index.ts',
    ])

    assert.equal(Object.getPrototypeOf(javaOnly), null)
    assert.deepEqual(javaOnly.include, [
      {
        __proto__: null,
        language: 'actions',
        'build-mode': 'none',
        runner: linuxLabel,
      },
      {
        __proto__: null,
        language: 'go',
        'build-mode': 'autobuild',
        runner: linuxLabel,
      },
      {
        __proto__: null,
        language: 'java-kotlin',
        'build-mode': 'none',
        runner: linuxLabel,
      },
      {
        __proto__: null,
        language: 'javascript-typescript',
        'build-mode': 'none',
        runner: linuxLabel,
      },
      {
        __proto__: null,
        language: 'swift',
        'build-mode': 'autobuild',
        runner: macosLabel,
      },
    ])

    const withKotlin = planCodeqlMatrix(['src/App.KT'])
    assert.deepEqual(withKotlin.include, [
      {
        __proto__: null,
        language: 'actions',
        'build-mode': 'none',
        runner: linuxLabel,
      },
      {
        __proto__: null,
        language: 'java-kotlin',
        'build-mode': 'autobuild',
        runner: linuxLabel,
      },
    ])
  })
})
