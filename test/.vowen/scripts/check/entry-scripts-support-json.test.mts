import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SupportJsonMockState {
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.entryScriptsSupportJson')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-entry-support-json-root-'),
)

const state: SupportJsonMockState = {
  debugs: [],
  errors: [],
  isMain: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/entry-scripts-support-json.mts'),
).href
const AST_CORE_URL = pathToFileURL(
  path.resolve(
    SCRIPTS_DIR,
    '../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:support-json-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:support-json-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:support-json-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:support-json-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:support-json-run-main' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
      ) {
        return { shortCircuit: true, url: 'mock:support-json-ast-core' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:support-json-ast-core') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { tryParse as realTryParse } from ${JSON.stringify(AST_CORE_URL)}
          export function tryParse(source, options) {
            if (source === '__MALFORMED_AST_SENTINEL__') {
              return {
                type: 'Program',
                start: 0,
                end: 0,
                body: [
                  {
                    type: 'IfStatement',
                    start: 0,
                    end: 10,
                    test: {
                      type: 'CallExpression',
                      start: 1,
                      end: 5,
                      callee: { type: 'Identifier', start: 1, end: 4, name: 'isMainModule' },
                    },
                    consequent: null,
                  },
                  {
                    type: 'ExpressionStatement',
                    start: 11,
                    end: 20,
                    expression: null,
                  },
                ],
              }
            }
            return realTryParse(source, options)
          }
        `,
      }
    }
    if (url === 'mock:support-json-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsSupportJson')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:support-json-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsSupportJson')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.errors.push(String(msg)),
              warn: msg => s.errors.push(String(msg)),
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:support-json-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsSupportJson')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:support-json-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.entryScriptsSupportJson')].isMain
          }
        `,
      }
    }
    if (url === 'mock:support-json-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsSupportJson')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { classifyEntryJson, main, scanEntryJson } =
  await import('../../../../.vowen/scripts/check/entry-scripts-support-json.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-entry-support-json-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('entry-scripts-support-json', () => {
  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.setRepoRoot!(tempRepoRoot)
    rmSync(tempRepoRoot, { recursive: true, force: true })
    mkdirSync(tempRepoRoot, { recursive: true })
  })

  it('classifies unparseable files, libraries, missing runners, and metadata variants', () => {
    // Unparseable non-entry -> undefined
    assert.equal(classifyEntryJson('const = ;'), undefined)
    // Unparseable explicit entry or shebang -> missing-runner
    assert.equal(
      classifyEntryJson('const = ;', { entry: true }),
      'missing-runner',
    )
    assert.equal(
      classifyEntryJson('#!/usr/bin/env node\nconst = ;'),
      'missing-runner',
    )

    // Parseable non-entry library -> undefined
    assert.equal(
      classifyEntryJson(
        'export function add(a: number, b: number) { return a + b }',
      ),
      undefined,
    )

    // Entry without runner call or with non-shared runner -> missing-runner
    assert.equal(
      classifyEntryJson(`
        if (isMainModule(import.meta.url)) {
          main()
        }
      `),
      'missing-runner',
    )
    assert.equal(
      classifyEntryJson(`
        import { runMain } from './other-runner.mts'
        import { helper, runMain as aliased } from '../process/main/run.mts'
        if (isMainModule(import.meta.url)) {
          runMain(main, SCRIPT_META)
        }
      `),
      'missing-runner',
    )

    // Valid inline SCRIPT_META with wrapped types, string key, and different runners
    assert.equal(
      classifyEntryJson(`
        import { runMain } from '../process/main/run.mts'
        const UNRELATED = 1
        export const OTHER = 1, SCRIPT_META = ({
          describe: 'ok',
          'json': ('result' as const),
        } satisfies ScriptMeta)
        if (isMainModule(import.meta.url)) {
          runMain(main, SCRIPT_META)
        }
      `),
      undefined,
    )
    assert.equal(
      classifyEntryJson('__MALFORMED_AST_SENTINEL__', { entry: true }),
      'missing-runner',
    )
    assert.equal(
      classifyEntryJson(`
        import { runMainMinimalAsync } from '../process/bootstrap/run.mts'
        const SCRIPT_META = { describe: 'ok', json: 'native' }
        if (isMainModule(import.meta.url)) runMainMinimalAsync(main, SCRIPT_META)
      `),
      undefined,
    )
    assert.equal(
      classifyEntryJson(`
        import { runMainAsync } from '../process/main/run.mts'
        const SCRIPT_META = { json: 'result' }
        isMainModule(import.meta.url) && runMainAsync(main, SCRIPT_META)
      `),
      undefined,
    )
    assert.equal(
      classifyEntryJson(`
        import { runMainMinimal } from '../process/main/run.mts'
        const SCRIPT_META = { json: 'result' }
        console.log('prep')
        runMainMinimal(main, SCRIPT_META)
      `),
      undefined,
    )

    // Invalid SCRIPT_META shapes -> missing-json-capability
    const invalidMetaBodies = [
      // Missing SCRIPT_META (and no file path for import lookup)
      `
        import { runMain } from '../process/main/run.mts'
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // let instead of const
      `
        import { runMain } from '../process/main/run.mts'
        let SCRIPT_META = { json: 'result' }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // non-ObjectExpression init
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = buildMeta()
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // SpreadElement in properties
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { ...base, json: 'result' }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // Bracket / computed key starting with '['
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { ['json']: 'result' }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // Getter property
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { get json() { return 'result' } }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // Duplicate json property
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { json: 'result', json: 'native' }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // Invalid json literal value
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { json: 'stream' }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // Missing json property
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { describe: 'no json' }
        if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }
      `,
      // Second arg is not SCRIPT_META identifier
      `
        import { runMain } from '../process/main/run.mts'
        const SCRIPT_META = { json: 'result' }
        if (isMainModule(import.meta.url)) { runMain(main, { json: 'result' }) }
      `,
    ]
    for (const source of invalidMetaBodies) {
      assert.equal(classifyEntryJson(source), 'missing-json-capability')
    }
  })

  it('resolves imported SCRIPT_META across relative modules and guards against invalid/cyclic imports', t => {
    const dir = makeTempDir(t)

    // Direct export const SCRIPT_META
    writeRepoFile(
      dir,
      'direct-meta.mts',
      "export const SCRIPT_META = { describe: 'd', json: 'result' }\n",
    )
    // Specifier export { SCRIPT_META }
    writeRepoFile(
      dir,
      'specifier-meta.mts',
      "const SCRIPT_META = { describe: 's', json: 'native' }\nexport { SCRIPT_META }\n",
    )
    // Re-export chain (a -> b -> direct-meta) where b re-exports via import+export
    writeRepoFile(
      dir,
      'chained-meta.mts',
      "import { SCRIPT_META } from './direct-meta.mts'\nexport { SCRIPT_META }\n",
    )
    // Unsupported re-export-from-source syntax
    writeRepoFile(
      dir,
      'reexport-source.mts',
      "export { SCRIPT_META } from './direct-meta.mts'\n",
    )
    // Type-only export
    writeRepoFile(
      dir,
      'type-export.mts',
      'export type SCRIPT_META = { json: "result" }\n',
    )
    // Cyclic import without SCRIPT_META definition
    writeRepoFile(
      dir,
      'cycle-a.mts',
      "import { SCRIPT_META } from './cycle-b.mts'\nexport { SCRIPT_META }\n",
    )
    writeRepoFile(
      dir,
      'cycle-b.mts',
      "import { SCRIPT_META } from './cycle-a.mts'\nexport { SCRIPT_META }\n",
    )
    // Unparseable imported file
    writeRepoFile(dir, 'broken-meta.mts', 'export const = ;\n')

    const validEntryUsing = (metaImport: string): string => `
      import { runMain } from '../process/main/run.mts'
      import type { ScriptMeta } from '../process/main/run.mts'
      import { type SCRIPT_META as TypeOnly } from './direct-meta.mts'
      import { OTHER } from './direct-meta.mts'
      ${metaImport}
      if (isMainModule(import.meta.url)) {
        runMain(main, SCRIPT_META)
      }
    `

    assert.equal(
      classifyEntryJson(
        `
        import { runMain } from '../process/main/run.mts'
        import { SCRIPT_META } from 'external-pkg'
        if (isMainModule(import.meta.url)) {
          runMain(main, SCRIPT_META)
        }
      `,
        { entry: true, file: path.join(dir, 'entry.mts') },
      ),
      'missing-json-capability',
    )

    assert.equal(
      classifyEntryJson(
        validEntryUsing("import { SCRIPT_META } from './direct-meta.mts'"),
        { entry: true, file: path.join(dir, 'entry.mts') },
      ),
      undefined,
    )
    assert.equal(
      classifyEntryJson(
        validEntryUsing("import { SCRIPT_META } from './specifier-meta.mts'"),
        { entry: true, file: path.join(dir, 'entry.mts') },
      ),
      undefined,
    )
    assert.equal(
      classifyEntryJson(
        validEntryUsing("import { SCRIPT_META } from './chained-meta.mts'"),
        { entry: true, file: path.join(dir, 'entry.mts') },
      ),
      undefined,
    )

    for (const badImport of [
      "import { SCRIPT_META } from './reexport-source.mts'",
      "import { SCRIPT_META } from './type-export.mts'",
      "import { SCRIPT_META } from './cycle-a.mts'",
      "import { SCRIPT_META } from './broken-meta.mts'",
      "import { SCRIPT_META } from './does-not-exist.mts'",
    ]) {
      assert.equal(
        classifyEntryJson(validEntryUsing(badImport), {
          entry: true,
          file: path.join(dir, 'entry.mts'),
        }),
        'missing-json-capability',
      )
    }
  })

  it('scans temp-repo scripts and handles clean/failing main() runs and entrypoint wiring', t => {
    const dir = makeTempDir(t)
    writeRepoFile(
      dir,
      'package.json',
      JSON.stringify({ scripts: { ok: 'node scripts/ok.mts' } }),
    )
    writeRepoFile(
      dir,
      'scripts/ok.mts',
      [
        "import { runMain } from '../process/main/run.mts'",
        "const SCRIPT_META = { describe: 'ok', help: 'ok', json: 'result' }",
        'export function main() { return 0 }',
        'if (isMainModule(import.meta.url)) {',
        '  runMain(main, SCRIPT_META)',
        '}',
      ].join('\n'),
    )
    writeRepoFile(
      dir,
      'scripts/bad.mts',
      [
        '#!/usr/bin/env node',
        "import { runMain } from '../process/main/run.mts'",
        "const SCRIPT_META = { describe: 'bad', help: 'bad' }",
        'if (isMainModule(import.meta.url)) {',
        '  runMain(main, SCRIPT_META)',
        '}',
      ].join('\n'),
    )

    assert.deepEqual(scanEntryJson({ repoRoot: dir }), [
      { file: 'scripts/bad.mts', kind: 'missing-json-capability' },
    ])

    assert.deepEqual(
      scanEntryJson({
        repoRoot: dir,
        entries: [
          { file: 'scripts/missing.mts', text: undefined, parseable: true },
          { file: 'scripts/broken.mts', text: 'const = ;', parseable: false },
          {
            file: 'scripts/ok.mts',
            text: [
              "import { runMain } from '../process/main/run.mts'",
              "const SCRIPT_META = { json: 'result' }",
              'if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }',
            ].join('\n'),
            parseable: true,
          },
        ],
      }),
      [
        { file: 'scripts/missing.mts', kind: 'missing-runner' },
        { file: 'scripts/broken.mts', kind: 'missing-runner' },
      ],
    )

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    // Clean run via captured runMain callback (uses mocked REPO_ROOT = tempRepoRoot)
    writeRepoFile(
      tempRepoRoot,
      'scripts/clean.mts',
      [
        "import { runMain } from '../process/main/run.mts'",
        "const SCRIPT_META = { json: 'result' }",
        'if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }',
      ].join('\n'),
    )
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(state.debugs, [
      ['vowen:check', 'CLI entries declare JSON capability'],
    ])
    assert.deepEqual(state.errors, [])

    // Failing run logs findings
    const exitCode = main({
      entries: [
        {
          file: 'scripts/no-json.mts',
          parseable: true,
          text: [
            "import { runMain } from '../process/main/run.mts'",
            "const SCRIPT_META = { describe: 'x' }",
            'if (isMainModule(import.meta.url)) { runMain(main, SCRIPT_META) }',
          ].join('\n'),
        },
      ],
    })
    assert.equal(exitCode, 1)
    assert.deepEqual(state.errors, [
      "scripts/no-json.mts: missing-json-capability. Use shared runMain(() => main(), SCRIPT_META) with json: 'result' or 'native'.",
    ])
  })
})
