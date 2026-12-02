import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  FsLike,
  NotesResolution,
  assetRefusal as AssetRefusalDecl,
  dryRunPlan as DryRunPlanDecl,
  parseAssetList as ParseAssetListDecl,
  refusalForProbes as RefusalForProbesDecl,
  resolveNotesArgs as ResolveNotesArgsDecl,
  resolveTitle as ResolveTitleDecl,
  runCut as RunCutDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/github-release/cut-immutable-release.d.mts'
import {
  assetRefusal,
  dryRunPlan,
  parseAssetList,
  refusalForProbes,
  resolveNotesArgs,
  resolveTitle,
  runCut,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/github-release/cut-immutable-release.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-release/cut-immutable-release.d.mts',
    import.meta.url,
  ),
)

describe('cut-immutable-release.d.mts', () => {
  it('declares all exported types and functions matching cut-immutable-release.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface FsLike {',
      'export type NotesResolution =',
      'export declare function refusalForProbes(options: {',
      'export declare function resolveTitle(title: string, tag: string): string',
      'export declare function resolveNotesArgs(',
      'export declare function parseAssetList(assets: string): string[]',
      'export declare function assetRefusal(',
      'export declare function dryRunPlan(options: {',
      'export declare function runCut(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedRefusalForProbes: typeof RefusalForProbesDecl = refusalForProbes
    const typedResolveTitle: typeof ResolveTitleDecl = resolveTitle
    const typedResolveNotesArgs: typeof ResolveNotesArgsDecl = resolveNotesArgs
    const typedParseAssetList: typeof ParseAssetListDecl = parseAssetList
    const typedAssetRefusal: typeof AssetRefusalDecl = assetRefusal
    const typedDryRunPlan: typeof DryRunPlanDecl = dryRunPlan
    const typedRunCut: typeof RunCutDecl = runCut

    assert.match(
      typedRefusalForProbes({
        releaseExists: false,
        repository: 'org/repo',
        tag: 'v1.0.0',
        tagOnOrigin: false,
      }) ?? '',
      /not on origin org\/repo/u,
    )
    assert.match(
      typedRefusalForProbes({
        releaseExists: true,
        repository: 'org/repo',
        tag: 'v1.0.0',
        tagOnOrigin: true,
      }) ?? '',
      /already exists in org\/repo/u,
    )
    assert.equal(
      typedRefusalForProbes({
        releaseExists: false,
        repository: 'org/repo',
        tag: 'v1.0.0',
        tagOnOrigin: true,
      }),
      undefined,
    )

    assert.equal(typedResolveTitle('', 'v1.0.0'), 'v1.0.0')
    assert.equal(typedResolveTitle('Custom Title', 'v1.0.0'), 'Custom Title')

    const existingFs: FsLike = { existsSync: () => true }
    const missingFs: FsLike = { existsSync: () => false }

    const notesFromFile: NotesResolution = typedResolveNotesArgs(
      { notes: 'ignored', notesFile: '/tmp/notes.md', tag: 'v1.0.0' },
      existingFs,
    )
    assert.deepEqual(notesFromFile.notesArgs, ['--notes-file', '/tmp/notes.md'])
    assert.equal(notesFromFile.refusal, undefined)

    const missingNotesFile: NotesResolution = typedResolveNotesArgs(
      { notes: 'ignored', notesFile: '/tmp/missing.md', tag: 'v1.0.0' },
      missingFs,
    )
    assert.equal(missingNotesFile.notesArgs, undefined)
    assert.match(missingNotesFile.refusal ?? '', /does not exist/u)

    const inlineNotes: NotesResolution = typedResolveNotesArgs({
      notes: 'Release notes body',
      notesFile: '',
      tag: 'v1.0.0',
    })
    assert.deepEqual(inlineNotes.notesArgs, ['--notes', 'Release notes body'])

    const defaultNotes: NotesResolution = typedResolveNotesArgs({
      notes: '',
      notesFile: '',
      tag: 'v1.0.0',
    })
    assert.deepEqual(defaultNotes.notesArgs, ['--notes', 'Release v1.0.0.'])

    const assets = typedParseAssetList('  dist/a.tgz \n\n dist/b.tgz  \r\n')
    assert.deepEqual(assets, ['dist/a.tgz', 'dist/b.tgz'])

    assert.equal(typedAssetRefusal(assets, existingFs), undefined)
    assert.match(
      typedAssetRefusal(assets, missingFs) ?? '',
      /asset "dist\/a\.tgz" does not exist/u,
    )

    const plan = typedDryRunPlan({
      assetPaths: assets,
      notesArgs: ['--notes', 'hi'],
      tag: 'v1.0.0',
      title: 'v1.0.0',
    })
    assert.equal(plan.length, 5)
    assert.match(plan[2] ?? '', /gh release upload v1\.0\.0/u)

    const execCalls: string[][] = []
    const logs: string[] = []
    const errors: string[] = []
    const code = typedRunCut({
      assets: 'dist/a.tgz',
      dryRun: 'false',
      execImpl: args => {
        execCalls.push(args)
        return 0
      },
      fsLike: existingFs,
      log: message => logs.push(message),
      logError: message => errors.push(message),
      notes: 'Notes',
      notesFile: '',
      releaseExists: false,
      repository: 'org/repo',
      tag: 'v1.0.0',
      tagOnOrigin: true,
      title: 'v1.0.0',
    })
    assert.equal(code, 0)
    assert.deepEqual(errors, [])
    assert.equal(execCalls.length, 3)
    assert.ok(logs.some(line => line.includes('Created release v1.0.0.')))
  })

  it('supports typed runCut with real temp files in dry-run and refuse modes', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cut-release-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const notesPath = path.join(dir, 'notes.md')
    const assetPath = path.join(dir, 'bundle.tar.gz')
    writeFileSync(notesPath, 'Changelog\n')
    writeFileSync(assetPath, 'binary')

    const typedRunCut: typeof RunCutDecl = runCut
    const logs: string[] = []
    const errors: string[] = []

    const dryCode = typedRunCut({
      assets: assetPath,
      dryRun: 'true',
      log: message => logs.push(message),
      logError: message => errors.push(message),
      notesFile: notesPath,
      releaseExists: false,
      repository: 'org/repo',
      tag: 'v2.0.0',
      tagOnOrigin: true,
      title: '',
    })
    assert.equal(dryCode, 0)
    assert.deepEqual(errors, [])
    assert.ok(logs.some(line => line.includes(`--notes-file ${notesPath}`)))

    const refuseCode = typedRunCut({
      log: message => logs.push(message),
      logError: message => errors.push(message),
      releaseExists: false,
      repository: 'org/repo',
      tag: 'v2.0.0',
      tagOnOrigin: false,
    })
    assert.equal(refuseCode, 1)
    assert.equal(errors.length, 1)
  })
})
