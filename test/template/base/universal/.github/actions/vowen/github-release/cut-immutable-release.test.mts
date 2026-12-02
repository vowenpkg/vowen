import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

interface SpawnCall {
  args: string[]
  command: string
  options: unknown
}

interface SpawnMockResult {
  error?: { code?: string } | undefined
  status: number | null
}

interface CutMockState {
  calls: SpawnCall[]
  handler: (
    command: string,
    args: string[],
    options: unknown,
  ) => SpawnMockResult
}

const MOCK_KEY = Symbol.for('vowen.test.cutImmutableRelease')

const mockState: CutMockState = {
  calls: [],
  handler: () => ({ status: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-release/cut-immutable-release.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cut-immutable-release-cp') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cutImmutableRelease')]
          export function spawnSync(command, args, options) {
            state.calls.push({ command, args, options })
            return state.handler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(TARGET_URL) &&
      specifier === 'node:child_process'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:cut-immutable-release-cp',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  assetRefusal,
  dryRunPlan,
  parseAssetList,
  refusalForProbes,
  resolveNotesArgs,
  resolveTitle,
  runCut,
} = await import(TARGET_URL)

function withSavedEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T,
): T {
  const keys = Object.keys(overrides)
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    return fn()
  } finally {
    for (const key of keys) {
      const prior = previous.get(key)
      if (prior === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prior
      }
    }
  }
}

function runEntrypointWorker(
  argv1: string,
  envOverrides: Record<string, string | undefined>,
): Promise<{ exitCode: number | string | undefined; logs: string[] }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `
      import process from 'node:process'
      import { parentPort, workerData } from 'node:worker_threads'

      process.argv[1] = workerData.argv1
      for (const [key, value] of Object.entries(workerData.envOverrides)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
      const logs = []
      const origLog = console.log
      console.log = (...args) => logs.push(args.map(String).join(' '))
      try {
        await import(workerData.targetUrl)
      } finally {
        console.log = origLog
      }
      parentPort.postMessage({ exitCode: process.exitCode, logs })
      `,
      {
        eval: true,
        workerData: { argv1, envOverrides, targetUrl: TARGET_URL },
      },
    )
    worker.on('message', resolve)
    worker.on('error', reject)
  })
}

describe('cut-immutable-release.mjs', () => {
  it('refusalForProbes enforces tag-on-origin before release-exists', () => {
    const missingTag = refusalForProbes({
      releaseExists: true,
      repository: 'owner/repo',
      tag: 'v1.2.3',
      tagOnOrigin: false,
    })
    assert.equal(
      missingTag,
      [
        '× tag "v1.2.3" is not on origin owner/repo.',
        '  A release must tie to an already-pushed tag; this action never creates tags.',
        '  Fix: create + push the signed tag first, then re-run:',
        '    git tag -s v1.2.3 -m "release v1.2.3" && git push origin v1.2.3',
      ].join('\n'),
    )

    const existingRelease = refusalForProbes({
      releaseExists: true,
      repository: 'owner/repo',
      tag: 'v1.2.3',
      tagOnOrigin: true,
    })
    assert.equal(
      existingRelease,
      [
        '× a GitHub Release for "v1.2.3" already exists in owner/repo.',
        '  Releases are immutable: never re-cut an existing version.',
        '  Fix: bump the version, push a new tag, and release that instead.',
      ].join('\n'),
    )

    assert.equal(
      refusalForProbes({
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.2.3',
        tagOnOrigin: true,
      }),
      undefined,
    )
  })

  it('resolveTitle uses explicit title or falls back to tag', () => {
    assert.equal(resolveTitle('Custom Title', 'v1.2.3'), 'Custom Title')
    assert.equal(resolveTitle('', 'v1.2.3'), 'v1.2.3')
  })

  it('resolveNotesArgs honors notes-file > notes > default using real or mocked fs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cut-release-notes-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const realNotes = path.join(dir, 'NOTES.md')
    writeFileSync(realNotes, 'Release body')
    const missingNotes = path.join(dir, 'MISSING.md')

    assert.deepEqual(
      {
        ...resolveNotesArgs({
          notes: 'inline',
          notesFile: realNotes,
          tag: 'v1.0.0',
        }),
      },
      { notesArgs: ['--notes-file', realNotes] },
    )
    assert.deepEqual(
      {
        ...resolveNotesArgs({
          notes: 'inline',
          notesFile: missingNotes,
          tag: 'v1.0.0',
        }),
      },
      {
        refusal: [
          `× notes-file "${missingNotes}" does not exist.`,
          '  Fix: point notes-file at a real file, or pass notes instead.',
        ].join('\n'),
      },
    )
    assert.deepEqual(
      {
        ...resolveNotesArgs(
          { notes: 'Release notes body', notesFile: '', tag: 'v1.0.0' },
          { existsSync: () => false },
        ),
      },
      { notesArgs: ['--notes', 'Release notes body'] },
    )
    assert.deepEqual(
      {
        ...resolveNotesArgs(
          { notes: '', notesFile: '', tag: 'v1.0.0' },
          { existsSync: () => false },
        ),
      },
      { notesArgs: ['--notes', 'Release v1.0.0.'] },
    )
  })

  it('parseAssetList trims lines, drops blanks, and preserves interior whitespace', () => {
    assert.deepEqual(
      parseAssetList('  dist/a.tgz \r\n\n  dist/my file "1".tgz  \n   \r\n'),
      ['dist/a.tgz', 'dist/my file "1".tgz'],
    )
    assert.deepEqual(parseAssetList(''), [])
  })

  it('assetRefusal reports the first missing asset or undefined when all exist', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cut-release-assets-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const first = path.join(dir, 'first.tgz')
    const secondMissing = path.join(dir, 'second.tgz')
    const thirdMissing = path.join(dir, 'third.tgz')
    writeFileSync(first, 'tar')

    assert.equal(assetRefusal([]), undefined)
    assert.equal(assetRefusal([first]), undefined)
    assert.equal(
      assetRefusal([first, secondMissing, thirdMissing]),
      [
        `× asset "${secondMissing}" does not exist.`,
        '  Fix: build the asset before cutting the release, or drop it from assets.',
      ].join('\n'),
    )
  })

  it('dryRunPlan includes upload step only when assets are present', () => {
    assert.deepEqual(
      dryRunPlan({
        assetPaths: [],
        notesArgs: ['--notes', 'Release v1.0.0.'],
        tag: 'v1.0.0',
        title: 'v1.0.0',
      }),
      [
        '[dry-run] tag v1.0.0 is on origin and unreleased. Would run, in order:',
        '  gh release create v1.0.0 --draft --title "v1.0.0" --notes Release v1.0.0.',
        '  gh release edit v1.0.0 --draft=false',
        'Pass dry-run: false to execute the 3-step immutable release.',
      ],
    )

    assert.deepEqual(
      dryRunPlan({
        assetPaths: ['a.tgz', 'b.tgz'],
        notesArgs: ['--notes-file', 'NOTES.md'],
        tag: 'v2.0.0',
        title: 'Release 2',
      }),
      [
        '[dry-run] tag v2.0.0 is on origin and unreleased. Would run, in order:',
        '  gh release create v2.0.0 --draft --title "Release 2" --notes-file NOTES.md',
        '  gh release upload v2.0.0 a.tgz b.tgz --clobber',
        '  gh release edit v2.0.0 --draft=false',
        'Pass dry-run: false to execute the 3-step immutable release.',
      ],
    )
  })

  it('runCut refuses on probe, notes, and asset checks before executing gh', () => {
    const errors: string[] = []
    const execCalls: string[][] = []
    const fsNever = { existsSync: () => false }

    assert.equal(
      runCut({
        execImpl: args => {
          execCalls.push(args)
          return 0
        },
        fsLike: fsNever,
        logError: msg => errors.push(msg),
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.0.0',
        tagOnOrigin: false,
      }),
      1,
    )
    assert.match(errors[0] ?? '', /not on origin/)

    errors.length = 0
    assert.equal(
      runCut({
        execImpl: args => {
          execCalls.push(args)
          return 0
        },
        fsLike: fsNever,
        logError: msg => errors.push(msg),
        notesFile: 'missing.md',
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.0.0',
        tagOnOrigin: true,
      }),
      1,
    )
    assert.match(errors[0] ?? '', /notes-file "missing\.md" does not exist/)

    errors.length = 0
    assert.equal(
      runCut({
        assets: 'dist/missing.tgz',
        execImpl: args => {
          execCalls.push(args)
          return 0
        },
        fsLike: fsNever,
        logError: msg => errors.push(msg),
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.0.0',
        tagOnOrigin: true,
      }),
      1,
    )
    assert.match(errors[0] ?? '', /asset "dist\/missing\.tgz" does not exist/)
    assert.equal(execCalls.length, 0)
  })

  it('runCut prints dry-run lines from env defaults and respects undefined option fallbacks', () => {
    const logs: string[] = []
    const errors: string[] = []
    const code = withSavedEnv(
      {
        ASSETS: 'a.tgz\nb.tgz',
        DRY_RUN: undefined,
        GITHUB_REPOSITORY: 'owner/repo',
        NOTES: 'Env notes',
        NOTES_FILE: undefined,
        RELEASE_EXISTS: 'false',
        TAG: 'v3.0.0',
        TAG_ON_ORIGIN: 'true',
        TITLE: undefined,
      },
      () =>
        runCut({
          dryRun: undefined,
          fsLike: { existsSync: () => true },
          log: msg => logs.push(msg),
          logError: msg => errors.push(msg),
          tag: undefined,
        }),
    )

    assert.equal(code, 0)
    assert.deepEqual(errors, [])
    assert.equal(
      logs[0],
      '[dry-run] tag v3.0.0 is on origin and unreleased. Would run, in order:',
    )
    assert.equal(
      logs[1],
      '  gh release create v3.0.0 --draft --title "v3.0.0" --notes Env notes',
    )
    assert.equal(logs[2], '  gh release upload v3.0.0 a.tgz b.tgz --clobber')
  })

  it('runCut executes the 3-step release and stops immediately on step failures', () => {
    const logs: string[] = []
    const executed: string[][] = []
    const fsAlways = { existsSync: () => true }

    const okWithAssets = runCut({
      assets: 'pkg.tgz',
      dryRun: 'false',
      execImpl: args => {
        executed.push(args)
        return 0
      },
      fsLike: fsAlways,
      log: msg => logs.push(msg),
      notes: 'Notes',
      releaseExists: false,
      repository: 'owner/repo',
      tag: 'v1.0.0',
      tagOnOrigin: true,
      title: 'v1.0.0',
    })
    assert.equal(okWithAssets, 0)
    assert.deepEqual(executed, [
      [
        'release',
        'create',
        'v1.0.0',
        '--draft',
        '--title',
        'v1.0.0',
        '--notes',
        'Notes',
      ],
      ['release', 'upload', 'v1.0.0', 'pkg.tgz', '--clobber'],
      ['release', 'edit', 'v1.0.0', '--draft=false'],
    ])
    assert.deepEqual(logs, [
      'creating draft release v1.0.0…',
      'uploading 1 asset(s)…',
      'publishing (un-drafting)…',
      'Created release v1.0.0.',
    ])

    executed.length = 0
    logs.length = 0
    const okNoAssets = runCut({
      assets: '',
      dryRun: 'false',
      execImpl: args => {
        executed.push(args)
        return 0
      },
      fsLike: fsAlways,
      log: msg => logs.push(msg),
      releaseExists: false,
      repository: 'owner/repo',
      tag: 'v1.0.1',
      tagOnOrigin: true,
    })
    assert.equal(okNoAssets, 0)
    assert.deepEqual(executed, [
      [
        'release',
        'create',
        'v1.0.1',
        '--draft',
        '--title',
        'v1.0.1',
        '--notes',
        'Release v1.0.1.',
      ],
      ['release', 'edit', 'v1.0.1', '--draft=false'],
    ])

    assert.equal(
      runCut({
        assets: 'pkg.tgz',
        dryRun: 'false',
        execImpl: args => (args[1] === 'create' ? 2 : 0),
        fsLike: fsAlways,
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.0.2',
        tagOnOrigin: true,
      }),
      2,
    )

    assert.equal(
      runCut({
        assets: 'pkg.tgz',
        dryRun: 'false',
        execImpl: args => (args[1] === 'upload' ? 3 : 0),
        fsLike: fsAlways,
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.0.3',
        tagOnOrigin: true,
      }),
      3,
    )

    assert.equal(
      runCut({
        assets: '',
        dryRun: 'false',
        execImpl: args => (args[1] === 'edit' ? 4 : 0),
        fsLike: fsAlways,
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v1.0.4',
        tagOnOrigin: true,
      }),
      4,
    )
  })

  it('defaultExec delegates to spawnSync and maps numeric status, ENOENT, and generic errors', () => {
    mockState.calls.length = 0
    mockState.handler = () => ({ status: 0 })
    assert.equal(
      runCut({
        assets: '',
        dryRun: 'false',
        fsLike: { existsSync: () => true },
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v4.0.0',
        tagOnOrigin: true,
      }),
      0,
    )
    assert.equal(mockState.calls.length, 2)
    assert.equal(mockState.calls[0]?.command, 'gh')
    assert.deepEqual(mockState.calls[0]?.options, { stdio: 'inherit' })

    mockState.handler = () => ({ status: 7 })
    assert.equal(
      runCut({
        dryRun: 'false',
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v4.0.1',
        tagOnOrigin: true,
      }),
      7,
    )

    mockState.handler = () => ({ error: { code: 'ENOENT' }, status: null })
    assert.equal(
      runCut({
        dryRun: 'false',
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v4.0.2',
        tagOnOrigin: true,
      }),
      127,
    )

    mockState.handler = () => ({ error: { code: 'EACCES' }, status: null })
    assert.equal(
      runCut({
        dryRun: 'false',
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v4.0.3',
        tagOnOrigin: true,
      }),
      1,
    )

    mockState.handler = () => ({ status: null })
    assert.equal(
      runCut({
        dryRun: 'false',
        log: () => {},
        releaseExists: false,
        repository: 'owner/repo',
        tag: 'v4.0.4',
        tagOnOrigin: true,
      }),
      1,
    )
  })

  it('runCut() with no arguments reads unset env defaults', () => {
    const errors: string[] = []
    const origError = console.error
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '))
    }
    try {
      const code = withSavedEnv(
        {
          ASSETS: undefined,
          DRY_RUN: undefined,
          GITHUB_REPOSITORY: undefined,
          NOTES: undefined,
          NOTES_FILE: undefined,
          RELEASE_EXISTS: undefined,
          TAG: undefined,
          TAG_ON_ORIGIN: undefined,
          TITLE: undefined,
        },
        () => runCut(),
      )
      assert.equal(code, 1)
      assert.equal(errors.length, 1)
      assert.match(errors[0] ?? '', /tag "" is not on origin/)
    } finally {
      console.error = origError
    }
  })

  it('entrypoint guard handles empty argv[1], missing path, and symlinked main execution', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cut-release-entry-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const symlinkPath = path.join(dir, 'cut-link.mjs')
    symlinkSync(TARGET_PATH, symlinkPath)
    const missingPath = path.join(dir, 'does-not-exist.mjs')

    const emptyResult = await runEntrypointWorker('', {})
    assert.equal(emptyResult.exitCode, undefined)
    assert.deepEqual(emptyResult.logs, [])

    const missingResult = await runEntrypointWorker(missingPath, {})
    assert.equal(missingResult.exitCode, undefined)
    assert.deepEqual(missingResult.logs, [])

    const symlinkResult = await runEntrypointWorker(symlinkPath, {
      ASSETS: '',
      DRY_RUN: 'true',
      GITHUB_REPOSITORY: 'owner/repo',
      NOTES: '',
      NOTES_FILE: '',
      RELEASE_EXISTS: 'false',
      TAG: 'v9.9.9',
      TAG_ON_ORIGIN: 'true',
      TITLE: '',
    })
    assert.equal(symlinkResult.exitCode, 0)
    assert.equal(
      symlinkResult.logs[0],
      '[dry-run] tag v9.9.9 is on origin and unreleased. Would run, in order:',
    )
  })
})
