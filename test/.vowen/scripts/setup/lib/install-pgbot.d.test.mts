import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  installPgbot as InstallPgbotDecl,
  pgbotExecutableName as PgbotExecutableNameDecl,
  pgbotReleaseUrl as PgbotReleaseUrlDecl,
} from '../../../../../.vowen/scripts/setup/lib/install-pgbot.d.mts'
import {
  installPgbot,
  pgbotExecutableName,
  pgbotReleaseUrl,
} from '../../../../../.vowen/scripts/setup/lib/install-pgbot.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/install-pgbot.d.mts',
    import.meta.url,
  ),
)

describe('install-pgbot.d.mts', () => {
  it('declares pgbot helpers and installer matching install-pgbot.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare function pgbotExecutableName(',
      'export declare function pgbotReleaseUrl(',
      'export declare function installPgbot(platform?: string): string | undefined',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedExecName: typeof PgbotExecutableNameDecl = pgbotExecutableName
    const typedReleaseUrl: typeof PgbotReleaseUrlDecl = pgbotReleaseUrl
    const typedInstallPgbot: typeof InstallPgbotDecl = installPgbot

    assert.equal(typedExecName('darwin-arm64'), 'pgbot')
    assert.equal(typedExecName('win32-x64', 'custom'), 'custom.exe')
    assert.equal(
      typedReleaseUrl('github:org/repo', '1.0.0', 'pgbot.tar.gz'),
      'https://github.com/org/repo/releases/download/v1.0.0/pgbot.tar.gz',
    )
    assert.equal(typeof typedInstallPgbot, 'function')
    assert.equal(typedInstallPgbot('unsupported-platform'), undefined)
  })
})
