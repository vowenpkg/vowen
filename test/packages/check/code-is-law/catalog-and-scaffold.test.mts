import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import {
  buildScriptCatalog,
  findCatalogMatches,
  findUndocumentedClis,
  isCatalogCurrent,
  renderCatalogDts,
  renderCatalogJson,
  runCatalogCli,
} from '../../../../packages/check/code-is-law/catalog.mts'
import {
  REPO_ROOT,
  findRepoRoot,
  isMainModule,
  runMain,
} from '../../../../packages/check/code-is-law/runtime.mts'
import {
  applyScaffoldPlan,
  buildScaffoldPlan,
  normalizeScriptName,
  runScaffoldCli,
} from '../../../../packages/check/code-is-law/scaffold.mts'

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
      runCatalogCli(['--dts', '--write', '--out', 'data/cat.generated.d.ts'], root),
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
    assert.equal(
      runScaffoldCli(['demo/task', '--dry-run', '--json'], root),
      0,
    )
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
    assert.equal(
      runScaffoldCli(['demo/task', '--force', '--no-test'], root),
      0,
    )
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
    'packages/check/code-is-law/catalog.mts',
    'packages/check/code-is-law/scaffold.mts',
  ]) {
    const desc = spawnSync(process.execPath, [script, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, script)
  }
})
