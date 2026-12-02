import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  VOWEN_OUTPUT_DIRS,
  WORKSPACE_OUTPUT_GLOBS,
  generatedPayloadDirs,
  parseCleanArgs,
  resolveCleanPlan,
  runClean,
} from '../../../.vowen/scripts/clean.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/clean.mts', import.meta.url),
)

function writeRepoFile(root: string, rel: string, content = ''): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

test('output directory constants cover expected root and workspace paths', () => {
  assert.deepEqual(VOWEN_OUTPUT_DIRS, [
    'build',
    'coverage',
    'dist',
    'target',
    'tmp',
  ])
  assert.deepEqual(
    WORKSPACE_OUTPUT_GLOBS,
    VOWEN_OUTPUT_DIRS.map(dir => `packages/*/${dir}`),
  )
})

test('generatedPayloadDirs returns sorted leaf dirs and ignores non-directories', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-clean-gen-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(generatedPayloadDirs(root), [])

  writeRepoFile(root, 'template/generated/README.md', 'ignore')
  writeRepoFile(root, 'template/generated/cond/note.txt', 'ignore')
  mkdirSync(path.join(root, 'template/generated/cond/zeta'), {
    recursive: true,
  })
  mkdirSync(path.join(root, 'template/generated/cond/alpha'), {
    recursive: true,
  })

  assert.deepEqual(generatedPayloadDirs(root), [
    path.join(root, 'template/generated/cond/alpha'),
    path.join(root, 'template/generated/cond/zeta'),
  ])
})

test('resolveCleanPlan builds target list, honors opt-in flags, and finds present entries', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-clean-plan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(root, 'dist/index.js', 'out')
  writeRepoFile(root, 'packages/pkg-a/build/app.js', 'out')
  writeRepoFile(root, 'template/generated/cond/npm/manifest.json', '{}')
  writeRepoFile(root, '.cache/vowen/item', 'cached')
  writeRepoFile(root, 'node_modules/dep/index.js', 'dep')

  const defaultPlan = resolveCleanPlan(root)
  assert.equal(defaultPlan.repoRoot, root)
  assert.ok(defaultPlan.targets.includes(path.join(root, 'dist')))
  assert.ok(
    defaultPlan.targets.includes(path.join(root, 'packages/pkg-a/build')),
  )
  assert.ok(
    defaultPlan.targets.includes(
      path.join(root, 'template/generated/cond/npm'),
    ),
  )
  assert.ok(!defaultPlan.targets.includes(path.join(root, '.cache')))
  assert.ok(!defaultPlan.targets.includes(path.join(root, 'node_modules')))
  assert.deepEqual(
    [...defaultPlan.present].toSorted(),
    [
      path.join(root, 'dist'),
      path.join(root, 'packages/pkg-a/build'),
      path.join(root, 'template/generated/cond/npm'),
    ].toSorted(),
  )

  const fullPlan = resolveCleanPlan(root, { cache: true, nodeModules: true })
  assert.ok(fullPlan.targets.includes(path.join(root, '.cache')))
  assert.ok(fullPlan.targets.includes(path.join(root, 'node_modules')))
  assert.ok(fullPlan.present.includes(path.join(root, '.cache')))
  assert.ok(fullPlan.present.includes(path.join(root, 'node_modules')))
})

test('runClean deletes planned targets while preserving unrelated files', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-clean-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(root, 'dist/bundle.js', 'remove')
  writeRepoFile(root, 'packages/pkg-a/coverage/lcov.info', 'remove')
  writeRepoFile(root, 'template/generated/cond/cargo/Cargo.toml', 'remove')
  writeRepoFile(root, 'template/generated/keep.txt', 'keep')
  writeRepoFile(root, 'src/keep.ts', 'keep')

  const plan = resolveCleanPlan(root)
  await runClean(plan)

  assert.equal(existsSync(path.join(root, 'dist')), false)
  assert.equal(existsSync(path.join(root, 'packages/pkg-a/coverage')), false)
  assert.equal(
    existsSync(path.join(root, 'template/generated/cond/cargo')),
    false,
  )
  assert.equal(existsSync(path.join(root, 'template/generated/keep.txt')), true)
  assert.equal(existsSync(path.join(root, 'src/keep.ts')), true)
})

test('parseCleanArgs parses dry-run, quiet, cache, node-modules, and all flags', () => {
  assert.deepEqual(parseCleanArgs([]), {
    dryRun: false,
    options: { cache: false, nodeModules: false },
    quiet: false,
  })
  assert.deepEqual(parseCleanArgs(['--dry-run', '--quiet', '--cache']), {
    dryRun: true,
    options: { cache: true, nodeModules: false },
    quiet: true,
  })
  assert.deepEqual(parseCleanArgs(['--node-modules']), {
    dryRun: false,
    options: { cache: false, nodeModules: true },
    quiet: false,
  })
  assert.deepEqual(parseCleanArgs(['--all']), {
    dryRun: false,
    options: { cache: true, nodeModules: true },
    quiet: false,
  })
})

test('clean CLI handles --help, --dry-run, quiet, and clean runs in an isolated repo', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-clean-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(helpResult.stdout, /Usage: node \.vowen\/scripts\/clean\.mts/)

  const fakeRepo = path.join(tmpdir, 'repo')
  mkdirSync(fakeRepo, { recursive: true })
  const pathsMock = path.join(tmpdir, 'paths-mock.mjs')
  const preloadPathsOnly = path.join(tmpdir, 'preload-paths.mjs')
  writeFileSync(
    pathsMock,
    `import path from 'node:path'
export const REPO_ROOT = ${JSON.stringify(fakeRepo)}
export const TOOL_CACHE_DIR = path.join(REPO_ROOT, '.cache')
export const NODE_MODULES_DIR = path.join(REPO_ROOT, 'node_modules')
`,
  )
  writeFileSync(
    preloadPathsOnly,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/clean.mts') && specifier === './paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const dryEmpty = spawnSync(
    process.execPath,
    ['--import', preloadPathsOnly, SCRIPT_PATH, '--dry-run'],
    { encoding: 'utf8' },
  )
  assert.equal(dryEmpty.status, 0, dryEmpty.stderr)
  assert.match(dryEmpty.stdout, /\[clean\] nothing to remove\./)

  const runEmpty = spawnSync(
    process.execPath,
    ['--import', preloadPathsOnly, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(runEmpty.status, 0, runEmpty.stderr)
  assert.match(runEmpty.stdout, /\[clean\] nothing to remove\./)

  writeRepoFile(fakeRepo, 'dist/a.js', 'a')
  writeRepoFile(fakeRepo, 'coverage/b.json', 'b')
  const dryPopulated = spawnSync(
    process.execPath,
    ['--import', preloadPathsOnly, SCRIPT_PATH, '--dry-run'],
    { encoding: 'utf8' },
  )
  assert.equal(dryPopulated.status, 0, dryPopulated.stderr)
  assert.match(dryPopulated.stdout, /\[clean\] would remove 2 path\(s\):/)
  assert.match(dryPopulated.stdout, /coverage/)
  assert.match(dryPopulated.stdout, /dist/)
  assert.equal(existsSync(path.join(fakeRepo, 'dist')), true)

  const runQuiet = spawnSync(
    process.execPath,
    ['--import', preloadPathsOnly, SCRIPT_PATH, '--quiet'],
    { encoding: 'utf8' },
  )
  assert.equal(runQuiet.status, 0, runQuiet.stderr)
  assert.equal(runQuiet.stdout, '')
  assert.equal(existsSync(path.join(fakeRepo, 'dist')), false)
  assert.equal(existsSync(path.join(fakeRepo, 'coverage')), false)

  const outputMock = path.join(tmpdir, 'output-mock.mjs')
  const preloadWithLogger = path.join(tmpdir, 'preload-logger.mjs')
  writeFileSync(
    outputMock,
    `import process from 'node:process'
export function getScriptArgs() {
  return process.argv.slice(2).filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  return {
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preloadWithLogger,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/clean.mts')) {
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  writeRepoFile(fakeRepo, 'tmp/scratch.txt', 'tmp')
  const runRemoved = spawnSync(
    process.execPath,
    ['--import', preloadWithLogger, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(runRemoved.status, 0, runRemoved.stderr)
  assert.match(runRemoved.stdout, /\[clean\] removed 1 path\(s\)\./)
  assert.equal(existsSync(path.join(fakeRepo, 'tmp')), false)
})
