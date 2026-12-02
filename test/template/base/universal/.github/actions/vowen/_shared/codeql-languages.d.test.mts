import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  ALWAYS_EXPECTED_LANGUAGES as AlwaysExpectedLanguagesDecl,
  CANONICAL_JS_IDENTIFIER as CanonicalJsIdentifierDecl,
  CODEQL_LANGUAGE_GLOBS as CodeqlLanguageGlobsDecl,
  CodeqlMatrixEntry,
  EXCLUDED_PATH_SEGMENT as ExcludedPathSegmentDecl,
  planCodeqlMatrix as PlanCodeqlMatrixDecl,
  presentCodeqlLanguages as PresentCodeqlLanguagesDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/codeql-languages.d.mts'
import {
  ALWAYS_EXPECTED_LANGUAGES,
  CANONICAL_JS_IDENTIFIER,
  CODEQL_LANGUAGE_GLOBS,
  EXCLUDED_PATH_SEGMENT,
  planCodeqlMatrix,
  presentCodeqlLanguages,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/codeql-languages.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/codeql-languages.d.mts',
    import.meta.url,
  ),
)

describe('codeql-languages.d.mts', () => {
  it('declares constants, types, and functions matching codeql-languages.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare const CANONICAL_JS_IDENTIFIER: string',
      'export declare const ALWAYS_EXPECTED_LANGUAGES: readonly string[]',
      'export declare const EXCLUDED_PATH_SEGMENT: string',
      'export declare const CODEQL_LANGUAGE_GLOBS: Readonly<Record<string, readonly string[]>>',
      'export interface CodeqlMatrixEntry {',
      'export declare function presentCodeqlLanguages(gitPaths: readonly string[]): string[]',
      'export declare function planCodeqlMatrix(gitPaths: readonly string[]): { include: CodeqlMatrixEntry[] }',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedJsId: typeof CanonicalJsIdentifierDecl = CANONICAL_JS_IDENTIFIER
    const typedAlways: typeof AlwaysExpectedLanguagesDecl =
      ALWAYS_EXPECTED_LANGUAGES
    const typedExcluded: typeof ExcludedPathSegmentDecl = EXCLUDED_PATH_SEGMENT
    const typedGlobs: typeof CodeqlLanguageGlobsDecl = CODEQL_LANGUAGE_GLOBS
    const typedPresent: typeof PresentCodeqlLanguagesDecl =
      presentCodeqlLanguages
    const typedPlan: typeof PlanCodeqlMatrixDecl = planCodeqlMatrix

    assert.equal(typedJsId, 'javascript-typescript')
    assert.deepEqual(typedAlways, ['actions'])
    assert.equal(typedExcluded, 'fixtures')
    assert.ok(Array.isArray(typedGlobs[typedJsId]))

    const languages = typedPresent(['src/index.mts', 'cmd/main.go'])
    assert.deepEqual(languages, ['actions', 'go', 'javascript-typescript'])

    const matrix: { include: CodeqlMatrixEntry[] } = typedPlan([
      'src/index.mts',
      'cmd/main.go',
    ])
    assert.equal(matrix.include.length, 3)
    assert.equal(matrix.include[1]?.['build-mode'], 'autobuild')
  })
})
