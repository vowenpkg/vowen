import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  astGrepExecutableName as AstGrepExecutableNameDecl,
  astGrepReleaseUrl as AstGrepReleaseUrlDecl,
  installAstGrep as InstallAstGrepDecl,
} from '../../../../../.vowen/scripts/setup/lib/install-ast-grep.d.mts'
import {
  astGrepExecutableName,
  astGrepReleaseUrl,
  installAstGrep,
} from '../../../../../.vowen/scripts/setup/lib/install-ast-grep.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/install-ast-grep.d.mts',
    import.meta.url,
  ),
)

describe('install-ast-grep.d.mts', () => {
  it('declares ast-grep helpers and installer matching install-ast-grep.mts', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare function astGrepExecutableName(',
      'export declare function astGrepReleaseUrl(',
      'export declare function installAstGrep(platform?: string): string | undefined',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedExecName: typeof AstGrepExecutableNameDecl =
      astGrepExecutableName
    const typedReleaseUrl: typeof AstGrepReleaseUrlDecl = astGrepReleaseUrl
    const typedInstallAstGrep: typeof InstallAstGrepDecl = installAstGrep

    assert.equal(typedExecName('darwin-arm64'), 'ast-grep')
    assert.equal(typedExecName('win32-x64', 'sg'), 'sg.exe')
    assert.equal(
      typedReleaseUrl('github:ast-grep/ast-grep', '0.51.3', 'app.zip'),
      'https://github.com/ast-grep/ast-grep/releases/download/0.51.3/app.zip',
    )
    assert.equal(typeof typedInstallAstGrep, 'function')
    assert.equal(typedInstallAstGrep('unsupported-platform'), undefined)
  })
})
