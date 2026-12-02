import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import {
  buildScriptCatalog,
  buildScriptCatalogAsync,
  findCatalogMatches,
  findUndocumentedClis,
  inspectScriptSource,
  isCatalogCurrent,
  renderCatalogDts,
  renderCatalogJson,
  runCatalogCli,
  validateCatalogQuality,
} from '../../../../packages/check/codify/catalog.mts'
import { extractLeadingComment } from '../../../../packages/check/codify/catalog-inspect.mts'
import { withRepoFileIndex } from '../../../../packages/check/codify/shared.mts'
import {
  REPO_ROOT,
  findRepoRoot,
  isMainModule,
  runMain,
} from '../../../../packages/check/codify/runtime.mts'
import {
  applyScaffoldPlan,
  buildScaffoldPlan,
  normalizeScriptName,
  runScaffoldCli,
} from '../../../../packages/check/codify/scaffold.mts'

test('findRepoRoot prefers .git over nested workspace package.json', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-root-'))
  try {
    mkdirSync(path.join(root, '.git'))
    mkdirSync(path.join(root, 'packages/sub/deep'), { recursive: true })
    writeFileSync(path.join(root, 'packages/sub/package.json'), '{}')
    assert.equal(findRepoRoot(path.join(root, 'packages/sub/deep')), root)
    assert.equal(path.basename(REPO_ROOT), 'vowen')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildScriptCatalog captures named re-exports and findUndocumentedClis flags undocumented CLIs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-reexport-'))
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(root, 'scripts/reexport.mts'),
      '/** Helper module. */\nexport const alpha = 1\nexport { beta, gamma as delta, type Epsilon } from "./other.mts"\n',
    )
    writeFileSync(
      path.join(root, 'scripts/double-quoted.mts'),
      'const meta = { describe: "Double quoted tool" }\n',
    )
    writeFileSync(
      path.join(root, 'scripts/no-period.mts'),
      '/** Helper without trailing punctuation */\nexport const x = 1\n',
    )
    writeFileSync(
      path.join(root, 'scripts/line-comment.mts'),
      '// Single line description\nexport const y = 1\n',
    )
    writeFileSync(
      path.join(root, 'scripts/bare-helper.mts'),
      'const internal = 1\n',
    )
    writeFileSync(
      path.join(root, 'scripts/undoc-cli.mts'),
      '#!/usr/bin/env node\nconsole.log(1)\n',
    )
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(path.join(root, '.config/repository-commands.json'), '{}')
    const catalog = buildScriptCatalog(root, ['scripts'])
    const reexport = catalog.scripts.find(
      entry => entry.path === 'scripts/reexport.mts',
    )
    assert.deepEqual(reexport?.exports, ['Epsilon', 'alpha', 'beta', 'delta'])
    assert.deepEqual(findUndocumentedClis(catalog), ['scripts/undoc-cli.mts'])
    const emptyTasksDts = renderCatalogDts(catalog)
    assert.match(emptyTasksDts, /export type RepositoryTaskName = never/)
    assert.match(emptyTasksDts, /CLI script/)
    assert.match(emptyTasksDts, /Helper module/)
    assert.match(emptyTasksDts, /exports: never/)
    assert.equal(runCatalogCli(['--find', 'undoc'], root), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildScaffoldPlan defaults to node:test and supports vitest opt-in', () => {
  const nodePlan = buildScaffoldPlan({
    name: 'audit/check-links',
    describe: 'Check markdown links',
  })
  assert.match(nodePlan.testContent ?? '', /from 'node:test'/)
  assert.match(nodePlan.testContent ?? '', /from 'node:assert\/strict'/)

  const vitestPlan = buildScaffoldPlan({
    name: 'audit/check-links',
    describe: 'Check markdown links',
    testRunner: 'vitest',
    heavyJob: 'test',
  })
  assert.match(vitestPlan.testContent ?? '', /from 'vitest'/)
  assert.match(vitestPlan.scriptContent, /heavyJob: 'test'/)

  const noTestPlan = buildScaffoldPlan({
    name: 'solo',
    describe: 'Solo script',
    withTest: false,
  })
  assert.equal(noTestPlan.testPath, undefined)

  assert.throws(() => normalizeScriptName('!!!'), /Invalid script name/)
})

test('catalog rendering, query matching, currency checks, and CLI modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-cli-'))
  try {
    mkdirSync(path.join(root, '.config'), { recursive: true })
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/repository-commands.json'),
      JSON.stringify({ tasks: { lint: {}, test: {} } }),
    )
    writeFileSync(
      path.join(root, 'scripts/alpha.mts'),
      "export const alpha = 1\nconst meta = { describe: 'Alpha tool', help: 'Usage: alpha', heavyJob: 'test' }\n",
    )
    const catalog = buildScriptCatalog(root, ['scripts'])
    const dts = renderCatalogDts(catalog)
    assert.match(dts, /RepoScriptCatalog/)
    assert.match(dts, /'lint' \| 'test'/)
    assert.equal(findCatalogMatches(catalog, 'a').length, 0)
    assert.equal(findCatalogMatches(catalog, 'alpha').length, 1)

    const json = renderCatalogJson(catalog)
    assert.equal(isCatalogCurrent(json, json), true)
    assert.equal(isCatalogCurrent(JSON.stringify(catalog), json, false), true)
    assert.equal(isCatalogCurrent('{bad', json, false), false)
    assert.equal(isCatalogCurrent('', dts, true), false)

    // CLI: --check stale, --write, --check fresh, --dts, --find (hit/miss/json), stdout default
    assert.equal(runCatalogCli(['--check'], root), 1)
    assert.equal(runCatalogCli(['--write'], root), 0)
    assert.equal(runCatalogCli(['--check'], root), 0)
    assert.equal(runCatalogCli(['--check', '--quiet'], root), 0)
    assert.equal(
      runCatalogCli(
        ['--dts', '--write', '--out', 'data/cat.generated.d.ts'],
        root,
      ),
      0,
    )
    assert.equal(runCatalogCli(['--find', 'alpha'], root), 0)
    assert.equal(runCatalogCli(['--find', 'alpha', '--json'], root), 0)
    assert.equal(runCatalogCli(['--find', 'nonexistent'], root), 0)
    assert.equal(runCatalogCli([], root), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('applyScaffoldPlan and runScaffoldCli support dry-run, write, overwrite protection, --force, and --json', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-scaffold-cli-'))
  try {
    assert.equal(runScaffoldCli([], root), 2)
    assert.equal(runScaffoldCli(['demo/task', '--dry-run', '--json'], root), 0)
    assert.equal(
      runScaffoldCli(['demo/task', '--describe', 'Run demo'], root),
      0,
    )
    assert.throws(
      () =>
        applyScaffoldPlan(
          root,
          buildScaffoldPlan({ name: 'demo/task', describe: 'Again' }),
        ),
      /Refusing to overwrite/,
    )
    assert.equal(runScaffoldCli(['demo/task', '--force', '--no-test'], root), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runtime helpers findRepoRoot, isMainModule, and runMain cover help, describe, json, and error paths', async () => {
  assert.equal(isMainModule(import.meta.url, ''), false)
  assert.equal(isMainModule(import.meta.url, '/nonexistent/file.mts'), false)
  assert.equal(typeof findRepoRoot('/'), 'string')

  const origArgv = [...process.argv]
  const origExitCode = process.exitCode
  const meta = {
    describe: 'Demo CLI',
    help: 'Usage: demo',
    json: 'result' as const,
  }
  try {
    process.argv = ['node', 'demo.mts', '--describe']
    runMain(() => 0, meta)

    process.argv = ['node', 'demo.mts', '--help']
    runMain(() => 0, meta)

    process.argv = ['node', 'demo.mts', '--json']
    process.exitCode = undefined
    runMain(() => undefined, meta)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(process.exitCode, undefined)

    process.argv = ['node', 'demo.mts', '--json']
    process.exitCode = 0
    runMain(() => 0, meta)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(process.exitCode, 0)

    process.argv = ['node', 'demo.mts', '--json']
    runMain(() => {
      throw new Error('boom')
    }, meta)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(process.exitCode, 1)

    process.argv = ['node', 'demo.mts', '--json']
    runMain(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'string-boom'
    }, meta)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(process.exitCode, 1)
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }

  for (const script of [
    'packages/check/codify/catalog.mts',
    'packages/check/codify/scaffold.mts',
  ]) {
    const desc = spawnSync(process.execPath, [script, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, script)
  }
})

test('catalog indexes scripts/build, deduplicates .vowen shims, maps npmScript, and validates quality', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-upstream-'))
  try {
    mkdirSync(path.join(root, 'scripts/build'), { recursive: true })
    mkdirSync(path.join(root, 'lang/rs/scripts/build'), { recursive: true })
    mkdirSync(path.join(root, 'build'), { recursive: true })
    mkdirSync(path.join(root, 'scripts/codify'), { recursive: true })
    mkdirSync(path.join(root, '.vowen/scripts/codify'), { recursive: true })

    writeFileSync(
      path.join(root, 'scripts/build/stack.mts'),
      '#!/usr/bin/env node\n/** Build `.mts` stack without truncating on 1. first item. */\nexport const buildStack = 1\n',
    )
    writeFileSync(
      path.join(root, 'lang/rs/scripts/build/rust.mts'),
      '#!/usr/bin/env node\n/** Build Rust crate. */\nexport const buildRust = 1\n',
    )
    writeFileSync(
      path.join(root, 'build/ignored.mts'),
      'export const ignored = 1\n',
    )
    writeFileSync(
      path.join(root, '.vowen/scripts/codify/helper.mts'),
      'export const sharedHelper = 1\n',
    )
    writeFileSync(
      path.join(root, '.vowen/scripts/codify/demo.mts'),
      "#!/usr/bin/env node\nconst meta = { describe: 'Vowen demo', help: 'Usage: demo', intents: ['run demo'] }\nexport const demoHelper = 1\n",
    )
    writeFileSync(
      path.join(root, 'scripts/codify/demo.mts'),
      "#!/usr/bin/env node\nimport { sharedHelper } from '../../.vowen/scripts/codify/helper.mts'\nimport { demoHelper } from '../../.vowen/scripts/codify/demo.mts'\nexport const runDemo = () => sharedHelper + demoHelper\n",
    )
    writeFileSync(
      path.join(root, 'scripts/mid-comment.mts'),
      '#!/usr/bin/env node\nimport path from "node:path"\n// Mid-file comment should not become describe\nconsole.log(path.sep)\n',
    )
    writeFileSync(
      path.join(root, 'scripts/placeholder.mts'),
      '#!/usr/bin/env node\nconst meta = { describe: "Run ${target} tool", help: \'Usage: ${name}\' }\n',
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          'build:stack': 'node scripts/build/stack.mts',
          'build:stack:verbose': 'node scripts/build/stack.mts --verbose',
          'demo:run': 'node .vowen/scripts/codify/demo.mts',
        },
      }),
    )

    const roots = ['scripts', '.vowen/scripts', 'lang/rs/scripts']
    const syncCat = withRepoFileIndex(root, () =>
      buildScriptCatalog(root, roots),
    )
    const asyncCat = await buildScriptCatalogAsync(root, roots)

    for (const cat of [syncCat, asyncCat]) {
      const paths = cat.scripts.map(s => s.path)
      assert.ok(paths.includes('scripts/build/stack.mts'))
      assert.ok(paths.includes('lang/rs/scripts/build/rust.mts'))
      assert.ok(!paths.includes('build/ignored.mts'))
      assert.ok(paths.includes('scripts/codify/demo.mts'))
      assert.ok(!paths.includes('.vowen/scripts/codify/demo.mts'))

      const stackEntry = cat.scripts.find(
        s => s.path === 'scripts/build/stack.mts',
      )
      assert.equal(stackEntry?.npmScript, 'build:stack')
      assert.equal(
        stackEntry?.describe,
        'Build `.mts` stack without truncating on 1. first item.',
      )

      const shimEntry = cat.scripts.find(
        s => s.path === 'scripts/codify/demo.mts',
      )
      assert.equal(shimEntry?.describe, 'Vowen demo')
      assert.equal(shimEntry?.npmScript, 'demo:run')
      assert.deepEqual(shimEntry?.intents, ['run demo'])

      const midEntry = cat.scripts.find(
        s => s.path === 'scripts/mid-comment.mts',
      )
      assert.equal(midEntry?.describe, '')

      const quality = validateCatalogQuality(cat)
      assert.equal(quality.ok, false)
      assert.ok(
        quality.issues.some(
          i =>
            i.path === 'scripts/mid-comment.mts' &&
            i.reason.includes('missing describe'),
        ),
      )
      assert.ok(
        quality.issues.some(
          i =>
            i.path === 'scripts/placeholder.mts' &&
            i.reason.includes(
              'describe contains unresolved template placeholder',
            ),
        ),
      )
      assert.ok(
        quality.issues.some(
          i =>
            i.path === 'scripts/placeholder.mts' &&
            i.reason.includes('help contains unresolved template placeholder'),
        ),
      )
    }

    const longBacktickDoc = `// max-file-lines: test\n/** @file ${'word '.repeat(28)}\`very/long/path/inside/backticks.generated.json\` trailing. */\n`
    const clamped = extractLeadingComment(longBacktickDoc)
    assert.equal((clamped.match(/`/gu)?.length ?? 0) % 2, 0)

    const placeholderInspect = inspectScriptSource(
      'scripts/x.mts',
      '#!/usr/bin/env node\nconst meta = { describe: "Build ${target}", help: \'Run ${cmd}\' }\n',
    )
    assert.equal(placeholderInspect.describe, 'Build ${target}')
    assert.equal(placeholderInspect.help, 'Run ${cmd}')

    // Ignore template-string meta snippets and local indented `const meta = ...`; pick real top-level ScriptMeta
    const scaffoldLike = inspectScriptSource(
      'packages/check/codify/scaffold.mts',
      [
        '#!/usr/bin/env node',
        'function gen() {',
        '  const meta = getLocal()',
        '  return [',
        "    'const meta: ScriptMeta = {',",
        "    `  describe: '${escapedDescribe}',`,",
        "    '}',",
        '  ]',
        '}',
        'const meta: ScriptMeta = {',
        "  // don't break brace matching on quotes or {braces} in comments",
        "  describe: 'Scaffold a typed .mts script',",
        "  help: 'Usage: scaffold <name>',",
        "  replaces: ['new script'],",
        '}',
      ].join('\n'),
    )
    assert.equal(scaffoldLike.describe, 'Scaffold a typed .mts script')
    assert.equal(scaffoldLike.help, 'Usage: scaffold <name>')
    assert.deepEqual(scaffoldLike.replaces, ['new script'])

    // Regex literals containing backticks/quotes must not swallow trailing runMain()
    const regexBacktickCli = inspectScriptSource(
      '.vowen/scripts/check/demo.mts',
      [
        'const a = line.replace(/[`|].*$/, "")',
        'const b = /process\\.env\\[\\s*[\'"`][A-Z_]*_DISABLED[\'"`]\\s*\\]/',
        'const c = /\\bcommand\\s*=\\s*`add-generic-password\\b/u.test(a)',
        'const SCRIPT_META = { describe: "Check demo", help: `Usage: demo ${a}`, json: "result" }',
        'if (isMainModule(import.meta.url)) { runMain(() => main(), SCRIPT_META) }',
      ].join('\n'),
    )
    assert.equal(regexBacktickCli.isCli, true)
    assert.equal(regexBacktickCli.describe, 'Check demo')
    assert.equal(regexBacktickCli.json, 'result')

    // Library helper declaring function runMain() / isMainModule() must stay isCli: false
    const libHelper = inspectScriptSource(
      '.vowen/scripts/process/helper.mts',
      [
        'export function isMainModule(url: string) { return Boolean(url) }',
        'export function runMain(fn: () => void) { fn() }',
        'const doc = "call runMain() inside isMainModule(import.meta.url)"',
      ].join('\n'),
    )
    assert.equal(libHelper.isCli, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
