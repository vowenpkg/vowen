import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  fetchToolResponse as FetchToolResponseDecl,
  parseIntegrity as ParseIntegrityDecl,
  readToolArchive as ReadToolArchiveDecl,
  toolCacheDirectory as ToolCacheDirectoryDecl,
  toolDownloadHeaders as ToolDownloadHeadersDecl,
  toolIntegrityMatches as ToolIntegrityMatchesDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install-tool.d.mts'
import {
  fetchToolResponse,
  parseIntegrity,
  readToolArchive,
  toolCacheDirectory,
  toolDownloadHeaders,
  toolIntegrityMatches,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install-tool.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install-tool.d.mts',
    import.meta.url,
  ),
)

describe('install-tool.d.mts', () => {
  it('declares exported helpers matching install-tool.mjs', async t => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export function fetchToolResponse(url: string, headers: HeadersInit): Promise<Response>',
      'export function parseIntegrity(s: string): {',
      'export function toolDownloadHeaders(url: string, token: string | undefined): Record<string, string>',
      'export function toolCacheDirectory(options: { root: string, url: string, integrity: string }): string',
      'export function toolIntegrityMatches(bytes: Uint8Array, integrity: { algo: string, expected: string }): boolean',
      'export function readToolArchive(options: {',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedFetch: typeof FetchToolResponseDecl = fetchToolResponse
    const typedParse: typeof ParseIntegrityDecl = parseIntegrity
    const typedHeaders: typeof ToolDownloadHeadersDecl = toolDownloadHeaders
    const typedCacheDir: typeof ToolCacheDirectoryDecl = toolCacheDirectory
    const typedMatches: typeof ToolIntegrityMatchesDecl = toolIntegrityMatches
    const typedReadArchive: typeof ReadToolArchiveDecl = readToolArchive

    assert.equal(typeof typedFetch, 'function')
    assert.equal(typedFetch.length, 2)

    const payload = Buffer.from('vowen-tool-archive-bytes')
    const expectedBase64 = createHash('sha256').update(payload).digest('base64')
    const sri = `sha256-${expectedBase64}`

    const parsed = typedParse(sri)
    assert.equal(parsed.algo, 'sha256')
    assert.equal(parsed.expected, expectedBase64)
    assert.equal(typedMatches(payload, parsed), true)

    assert.deepEqual(
      typedHeaders(
        'https://github.com/org/repo/releases/download/v1/a.tgz',
        'tok',
      ),
      { Authorization: 'Bearer tok' },
    )
    assert.deepEqual(typedHeaders('https://example.com/a.tgz', 'tok'), {})

    const dir = mkdtempSync(path.join(os.tmpdir(), 'install-tool-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const cacheDir = typedCacheDir({
      root: dir,
      url: 'https://github.com/org/repo/releases/download/v1/a.tgz',
      integrity: sri,
    })
    assert.ok(cacheDir.startsWith(dir))

    const cacheFile = path.join(dir, 'cached.tgz')
    writeFileSync(cacheFile, payload)
    const cachedBytes = await typedReadArchive({
      url: 'https://github.com/org/repo/releases/download/v1/a.tgz',
      headers: {},
      algo: parsed.algo,
      expected: parsed.expected,
      cachePath: cacheFile,
    })
    assert.deepEqual(Buffer.from(cachedBytes), payload)
  })
})
