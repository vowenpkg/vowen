import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface HeavyJobsMockState {
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.heavyJobsAreAdmitted')
const globals = globalThis as Record<PropertyKey, unknown>

const defaultTempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-heavy-jobs-root-'),
)

const state: HeavyJobsMockState = {
  isMain: true,
  repoRoot: defaultTempRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/heavy-jobs-are-admitted.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:heavy-jobs-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:heavy-jobs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:heavy-jobs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:heavy-jobs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.heavyJobsAreAdmitted')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:heavy-jobs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.heavyJobsAreAdmitted')].isMain
          }
        `,
      }
    }
    if (url === 'mock:heavy-jobs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.heavyJobsAreAdmitted')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { HEAVY_JOB_ENTRIES, hasHeavyJobEntry, inspectHeavyJobEntries, main } =
  await import('../../../../.vowen/scripts/check/heavy-jobs-are-admitted.mts')

after(() => {
  hook.deregister()
  rmSync(defaultTempRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-heavy-jobs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function validEntrySource(kind: string): string {
  return [
    'const SCRIPT_META = {',
    `  heavyJob: '${kind}',`,
    '} satisfies ScriptMeta',
    'otherCall(SCRIPT_META)',
    'runMain(fn, SCRIPT_META)',
  ].join('\n')
}

function seedCleanRepo(
  root: string,
  options: { includeOptionalRepoEntries?: boolean; typeScript?: string } = {},
): void {
  for (const [entry, kind] of HEAVY_JOB_ENTRIES) {
    writeRepoFile(root, entry, validEntrySource(kind))
  }
  if (options.includeOptionalRepoEntries) {
    writeRepoFile(
      root,
      'scripts/repo/validate-template.mts',
      validEntrySource('build'),
    )
    writeRepoFile(root, 'scripts/repo/build/run.mts', validEntrySource('build'))
  }
  writeRepoFile(root, 'scripts/type-check.mts', validEntrySource('type'))
  writeRepoFile(
    root,
    'package.json',
    JSON.stringify({
      scripts: {
        type: options.typeScript ?? 'node scripts/type-check.mts',
      },
    }),
  )
}

describe('heavy-jobs-are-admitted', () => {
  it('hasHeavyJobEntry detects direct, TS-wrapped, and string-key metadata passed to runMain', () => {
    assert.equal(
      hasHeavyJobEntry(
        [
          "const META = ({ heavyJob: 'test' } as ScriptMeta)!",
          'runMain(main, META)',
        ].join('\n'),
        'test',
      ),
      true,
    )
    assert.equal(
      hasHeavyJobEntry(
        [
          "const META = { 'heavyJob': 'coverage' } satisfies ScriptMeta",
          'runMain(main, META)',
        ].join('\n'),
        'coverage',
      ),
      true,
    )
    assert.equal(
      hasHeavyJobEntry(
        [
          'const NOT_OBJ = 42',
          "const { a } = { heavyJob: 'build' }",
          "const WRONG_KIND = { heavyJob: 'type' }",
          'otherFn(WRONG_KIND)',
          'runMain(main)',
          'runMain(main, NOT_OBJ)',
          'runMain(main, WRONG_KIND)',
        ].join('\n'),
        'build',
      ),
      false,
    )
  })

  it('inspectHeavyJobEntries passes on valid repo with and without optional repo entries', t => {
    const basicRoot = makeTempDir(t)
    seedCleanRepo(basicRoot)
    assert.deepEqual(inspectHeavyJobEntries(basicRoot), [])

    const withOptionalRoot = makeTempDir(t)
    seedCleanRepo(withOptionalRoot, { includeOptionalRepoEntries: true })
    assert.deepEqual(inspectHeavyJobEntries(withOptionalRoot), [])
  })

  it('inspectHeavyJobEntries reports missing/invalid entries and invalid package.json type scripts', t => {
    const missingEntriesRoot = makeTempDir(t)
    writeRepoFile(missingEntriesRoot, 'package.json', JSON.stringify({}))
    const missingFindings = inspectHeavyJobEntries(missingEntriesRoot)
    assert.equal(missingFindings.length, HEAVY_JOB_ENTRIES.size + 1)
    assert.ok(
      missingFindings.includes(
        'package.json: route type through a scripts/**/*.mts entry with heavyJob metadata.',
      ),
    )

    // Traversal in type script command is rejected
    const traversalRoot = makeTempDir(t)
    seedCleanRepo(traversalRoot, { typeScript: 'node scripts/../escape.mts' })
    assert.deepEqual(inspectHeavyJobEntries(traversalRoot), [
      'package.json: route type through a scripts/**/*.mts entry with heavyJob metadata.',
    ])

    // Existing optional repo entry without heavyJob metadata is flagged
    const badOptionalRoot = makeTempDir(t)
    seedCleanRepo(badOptionalRoot)
    writeRepoFile(
      badOptionalRoot,
      'scripts/repo/validate-template.mts',
      'export function run() {}\n',
    )
    assert.deepEqual(inspectHeavyJobEntries(badOptionalRoot), [
      'scripts/repo/validate-template.mts: route the build entry through runMain with heavyJob metadata.',
    ])

    // Missing type target file is flagged
    const missingTypeFileRoot = makeTempDir(t)
    seedCleanRepo(missingTypeFileRoot, {
      typeScript: 'node scripts/missing-type.mts',
    })
    assert.deepEqual(inspectHeavyJobEntries(missingTypeFileRoot), [
      'package.json: route type through a scripts/**/*.mts entry with heavyJob metadata.',
    ])
  })

  it('main registers entrypoint and returns exitCode 0 on clean repo and 1 with error on findings', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    const cleanRoot = makeTempDir(t)
    seedCleanRepo(cleanRoot)
    state.setRepoRoot?.(cleanRoot)
    assert.deepEqual(state.runMainCalls[0]!.fn(), {
      __proto__: null,
      exitCode: 0,
    })

    const badRoot = makeTempDir(t)
    writeRepoFile(badRoot, 'package.json', JSON.stringify({ scripts: {} }))
    state.setRepoRoot?.(badRoot)
    const result = main()
    assert.equal(result.exitCode, 1)
    assert.match(result.error ?? '', /\.vowen\/scripts\/test\.mts/)
    assert.match(result.error ?? '', /package\.json: route type/)
  })
})
