import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface ExternalToolsMockState {
  fetchPackagePublishDate: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  resolveManifestPaths: () => string[]
}

const MOCK_KEY = Symbol.for(
  'vowen.test.soakExcludesHaveDates.externalTools.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/soak-excludes-have-dates/external-tools.mts'),
).href
const SHARED_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'external-tools/_shared.mts'),
).href
const SOAK_BYPASS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'soak/bypass.mts'),
).href

const mockState: ExternalToolsMockState = {
  fetchPackagePublishDate: async () => undefined,
  resolveManifestPaths: () => [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ext-tools-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { relPath } from ${JSON.stringify(SHARED_URL)}
          const state = globalThis[Symbol.for('vowen.test.soakExcludesHaveDates.externalTools.mocks')]
          export function resolveManifestPaths() {
            return state.resolveManifestPaths()
          }
        `,
      }
    }
    if (url === 'mock:ext-tools-publish-date') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.soakExcludesHaveDates.externalTools.mocks')]
          export function fetchPackagePublishDate(name, version) {
            return state.fetchPackagePublishDate(name, version)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../../external-tools/_shared.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-shared' }
      }
      if (specifier === '../../registry-publish-date.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-publish-date' }
      }
      if (specifier === '../../soak-bypass.mts') {
        return { shortCircuit: true, url: SOAK_BYPASS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectPublishDates,
  findExternalToolBypassDefects,
  judgeToolSoakBypass,
  judgeUnbypassedToolPin,
  loadExternalToolManifests,
  npmToolPackageName,
  npmToolSpecsNeedingPublishDate,
  reportExternalToolFindings,
  scanExternalToolBypasses,
} =
  await import('../../../../../.vowen/scripts/check/soak-excludes-have-dates/external-tools.mts')

afterEach(() => {
  mockState.fetchPackagePublishDate = async () => undefined
  mockState.resolveManifestPaths = () => []
  mock.restoreAll()
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('soak-excludes-have-dates/external-tools', () => {
  it('npmToolPackageName extracts npm package names only', () => {
    assert.equal(npmToolPackageName(undefined), undefined)
    assert.equal(npmToolPackageName({}), undefined)
    assert.equal(npmToolPackageName({ repository: 42 }), undefined)
    assert.equal(
      npmToolPackageName({ repository: 'github:owner/repo' }),
      undefined,
    )
    assert.equal(npmToolPackageName({ repository: 'npm:socket' }), 'socket')
    assert.equal(
      npmToolPackageName({ repository: 'npm:@scope/tool' }),
      '@scope/tool',
    )
  })

  it('npmToolSpecsNeedingPublishDate collects sorted unique unbypassed npm specs', () => {
    const specs = npmToolSpecsNeedingPublishDate([
      {
        path: 'a.json',
        tools: {
          emptyEntry: undefined,
          bypassed: {
            repository: 'npm:already-bypassed',
            soakBypass: {
              published: '2026-01-01',
              removable: '2026-01-08',
              version: '1.0.0',
            },
            version: '1.0.0',
          },
          nonNpm: { repository: 'github:org/repo', version: '2.0.0' },
          noVersion: { repository: 'npm:missing-ver' },
          emptyVersion: { repository: 'npm:empty-ver', version: '' },
          zeta: { repository: 'npm:zeta', version: '3.0.0' },
          scoped: { repository: 'npm:@scope/pkg', version: '1.2.3' },
        },
      },
      {
        path: 'b.json',
        tools: {
          dupScoped: { repository: 'npm:@scope/pkg', version: '1.2.3' },
          alpha: { repository: 'npm:alpha', version: '0.1.0' },
        },
      },
    ])
    assert.deepEqual(specs, ['@scope/pkg@1.2.3', 'alpha@0.1.0', 'zeta@3.0.0'])
  })

  it('judgeToolSoakBypass classifies missing, active, and stale bypasses', () => {
    assert.deepEqual(
      judgeToolSoakBypass({
        bypass: {
          published: '2026-01-01',
          removable: '2026-01-08',
          version: 123,
        },
        manifest: 'm.json',
        todayISO: '2026-01-05',
        tool: 't',
        version: '1.0.0',
      }),
      { kind: 'missing', manifest: 'm.json', tool: 't', version: '1.0.0' },
    )

    assert.deepEqual(
      judgeToolSoakBypass({
        bypass: {
          published: '2026-01-01',
          removable: '2026-01-08',
          version: '0.9.0',
        },
        manifest: 'm.json',
        todayISO: '2026-01-05',
        tool: 't',
        version: '1.0.0',
      }),
      { kind: 'missing', manifest: 'm.json', tool: 't', version: '1.0.0' },
    )

    assert.deepEqual(
      judgeToolSoakBypass({
        bypass: {
          published: 'bad-date',
          removable: '2026-01-08',
          version: '1.0.0',
        },
        manifest: 'm.json',
        todayISO: '2026-01-05',
        tool: 't',
        version: '1.0.0',
      }),
      { kind: 'missing', manifest: 'm.json', tool: 't', version: '1.0.0' },
    )

    assert.deepEqual(
      judgeToolSoakBypass({
        bypass: {
          published: '2026-01-01',
          removable: 'not-a-date',
          version: '1.0.0',
        },
        manifest: 'm.json',
        todayISO: '2026-01-05',
        tool: 't',
        version: '1.0.0',
      }),
      { kind: 'missing', manifest: 'm.json', tool: 't', version: '1.0.0' },
    )

    assert.equal(
      judgeToolSoakBypass({
        bypass: {
          published: '2026-01-01',
          removable: '2026-01-08',
          version: '1.0.0',
        },
        manifest: 'm.json',
        todayISO: '2026-01-08',
        tool: 't',
        version: '1.0.0',
      }),
      undefined,
    )

    assert.deepEqual(
      judgeToolSoakBypass({
        bypass: {
          published: '2026-01-01',
          removable: '2026-01-08',
          version: '1.0.0',
        },
        manifest: 'm.json',
        todayISO: '2026-01-09',
        tool: 't',
        version: '1.0.0',
      }),
      {
        kind: 'stale',
        manifest: 'm.json',
        removable: '2026-01-08',
        tool: 't',
        version: '1.0.0',
      },
    )

    // Empty version skips mismatch check and validates dates cleanly.
    assert.equal(
      judgeToolSoakBypass({
        bypass: {
          published: '2026-01-01',
          removable: '2026-01-08',
          version: '1.0.0',
        },
        manifest: 'm.json',
        todayISO: '2026-01-05',
        tool: 't',
        version: '',
      }),
      undefined,
    )
  })

  it('judgeUnbypassedToolPin fails open and flags pins still inside soak', () => {
    const publishedDates = new Map<string, string>([
      ['soaked@1.0.0', '2026-01-01'],
      ['fresh@2.0.0', '2026-01-10'],
    ])

    assert.equal(
      judgeUnbypassedToolPin({
        entry: { repository: 'github:org/repo' },
        manifest: 'm.json',
        publishedDates,
        todayISO: '2026-01-12',
        tool: 'gh',
        version: '1.0.0',
      }),
      undefined,
    )

    assert.equal(
      judgeUnbypassedToolPin({
        entry: { repository: 'npm:soaked' },
        manifest: 'm.json',
        publishedDates,
        todayISO: '2026-01-12',
        tool: 'noVer',
        version: '',
      }),
      undefined,
    )

    assert.equal(
      judgeUnbypassedToolPin({
        entry: { repository: 'npm:unknown' },
        manifest: 'm.json',
        publishedDates,
        todayISO: '2026-01-12',
        tool: 'unknown',
        version: '1.0.0',
      }),
      undefined,
    )

    assert.equal(
      judgeUnbypassedToolPin({
        entry: { repository: 'npm:soaked' },
        manifest: 'm.json',
        publishedDates,
        todayISO: '2026-01-09',
        tool: 'soaked',
        version: '1.0.0',
      }),
      undefined,
    )

    assert.deepEqual(
      judgeUnbypassedToolPin({
        entry: { repository: 'npm:fresh' },
        manifest: 'm.json',
        publishedDates,
        todayISO: '2026-01-17',
        tool: 'fresh',
        version: '2.0.0',
      }),
      {
        kind: 'unbypassed',
        manifest: 'm.json',
        removable: '2026-01-17',
        tool: 'fresh',
        version: '2.0.0',
      },
    )
  })

  it('scanExternalToolBypasses scans manifests with bypassed and unbypassed entries', () => {
    const findings = scanExternalToolBypasses(
      [
        {
          path: 'm.json',
          tools: {
            empty: undefined,
            nonStringVerWithBypass: {
              repository: 'npm:a',
              soakBypass: {
                published: '2026-01-01',
                removable: '2026-01-05',
                version: '1.0.0',
              },
              version: 123,
            },
            cleanBypass: {
              repository: 'npm:b',
              soakBypass: {
                published: '2026-01-05',
                removable: '2026-01-12',
                version: '1.0.0',
              },
              version: '1.0.0',
            },
            unbypassedFresh: {
              repository: 'npm:fresh',
              version: '2.0.0',
            },
            cleanUnbypassed: {
              repository: 'npm:old',
              version: '1.0.0',
            },
          },
        },
      ],
      '2026-01-10',
      new Map([
        ['fresh@2.0.0', '2026-01-08'],
        ['old@1.0.0', '2025-12-01'],
      ]),
    )
    assert.deepEqual(findings, [
      {
        kind: 'stale',
        manifest: 'm.json',
        removable: '2026-01-05',
        tool: 'nonStringVerWithBypass',
        version: '',
      },
      {
        kind: 'unbypassed',
        manifest: 'm.json',
        removable: '2026-01-15',
        tool: 'unbypassedFresh',
        version: '2.0.0',
      },
    ])
  })

  it('loadExternalToolManifests loads valid manifests and skips missing/invalid ones', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ext-tools-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const validPath = path.join(dir, 'valid.json')
    const noToolsPath = path.join(dir, 'no-tools.json')
    const badJsonPath = path.join(dir, 'bad.json')
    const missingPath = path.join(dir, 'missing.json')

    writeFileSync(
      validPath,
      JSON.stringify({
        tools: { foo: { repository: 'npm:foo', version: '1.0.0' } },
      }),
    )
    writeFileSync(noToolsPath, JSON.stringify({ name: 'other' }))
    writeFileSync(badJsonPath, '{broken')

    const manifests = loadExternalToolManifests([
      missingPath,
      badJsonPath,
      noToolsPath,
      validPath,
    ])
    assert.equal(manifests.length, 1)
    assert.deepEqual(manifests[0]?.tools, {
      foo: { repository: 'npm:foo', version: '1.0.0' },
    })
  })

  it('collectPublishDates resolves scoped and unscoped specs and omits misses', async () => {
    const seen: Array<[string, string]> = []
    const dates = await collectPublishDates(
      ['@scope/pkg@1.2.3', 'bare@0.1.0', 'missing@9.9.9'],
      async (name, version) => {
        seen.push([name, version])
        if (name === '@scope/pkg') {
          return '2026-01-02'
        }
        if (name === 'bare') {
          return '2026-01-03'
        }
        return undefined
      },
    )
    assert.deepEqual(seen, [
      ['@scope/pkg', '1.2.3'],
      ['bare', '0.1.0'],
      ['missing', '9.9.9'],
    ])
    assert.deepEqual(
      [...dates.entries()],
      [
        ['@scope/pkg@1.2.3', '2026-01-02'],
        ['bare@0.1.0', '2026-01-03'],
      ],
    )
  })

  it('findExternalToolBypassDefects integrates loading, dating, and scanning (explicit and default options)', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ext-find-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const manifestPath = path.join(dir, 'external-tools.json')
    writeFileSync(
      manifestPath,
      JSON.stringify({
        tools: {
          fresh: { repository: 'npm:fresh-pkg', version: '1.0.0' },
          staleBypass: {
            repository: 'npm:old-pkg',
            soakBypass: {
              published: '2026-01-01',
              removable: '2026-01-08',
              version: '2.0.0',
            },
            version: '2.0.0',
          },
        },
      }),
    )

    const explicit = await findExternalToolBypassDefects('2026-01-12', {
      fetchPublishDate: async () => '2026-01-10',
      manifestPaths: [manifestPath],
    })
    assert.equal(explicit.length, 2)
    assert.equal(explicit[0]?.kind, 'unbypassed')
    assert.equal(explicit[1]?.kind, 'stale')

    mockState.resolveManifestPaths = () => [manifestPath]
    mockState.fetchPackagePublishDate = async () => '2026-01-10'
    const defaulted = await findExternalToolBypassDefects('2026-01-12')
    assert.equal(defaulted.length, 2)
  })

  it('reportExternalToolFindings prints singular/plural sections and returns blocking status', t => {
    const chunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
      )
      return true
    })

    assert.equal(reportExternalToolFindings([]), false)
    assert.equal(chunks.length, 0)

    // Singular counts for stale, missing, and unbypassed.
    assert.equal(
      reportExternalToolFindings([
        {
          kind: 'stale',
          manifest: 'a.json',
          removable: '2026-01-01',
          tool: 's1',
          version: '1.0.0',
        },
      ]),
      false,
    )
    assert.match(
      chunks.join(''),
      /1 cleared external-tools soakBypass block \(/,
    )

    chunks.length = 0
    assert.equal(
      reportExternalToolFindings([
        {
          kind: 'missing',
          manifest: 'a.json',
          tool: 'm1',
          version: '1.0.0',
        },
        {
          kind: 'unbypassed',
          manifest: 'b.json',
          removable: '2026-01-20',
          tool: 'u1',
          version: '2.0.0',
        },
      ]),
      true,
    )
    const singularOutput = chunks.join('')
    assert.match(
      singularOutput,
      /1 malformed external-tools soakBypass block \(/,
    )
    assert.match(singularOutput, /1 external-tools pin still inside/)

    // Plural counts across all three categories.
    chunks.length = 0
    assert.equal(
      reportExternalToolFindings([
        {
          kind: 'stale',
          manifest: 'a.json',
          removable: '2026-01-01',
          tool: 's1',
          version: '1.0.0',
        },
        {
          kind: 'stale',
          manifest: 'a.json',
          removable: '2026-01-02',
          tool: 's2',
          version: '1.1.0',
        },
        {
          kind: 'missing',
          manifest: 'a.json',
          tool: 'm1',
          version: '1.0.0',
        },
        {
          kind: 'missing',
          manifest: 'a.json',
          tool: 'm2',
          version: '1.1.0',
        },
        {
          kind: 'unbypassed',
          manifest: 'b.json',
          removable: '2026-01-20',
          tool: 'u1',
          version: '2.0.0',
        },
        {
          kind: 'unbypassed',
          manifest: 'b.json',
          removable: '2026-01-21',
          tool: 'u2',
          version: '2.1.0',
        },
      ]),
      true,
    )
    const pluralOutput = chunks.join('')
    assert.match(pluralOutput, /2 cleared external-tools soakBypass blocks/)
    assert.match(pluralOutput, /2 malformed external-tools soakBypass blocks/)
    assert.match(pluralOutput, /2 external-tools pins still inside/)
  })
})
