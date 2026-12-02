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

import '../../../../.vowen/scripts/gen/glyph.mts'
import { glyphAssetPath } from '../../../../.vowen/scripts/gen/glyph-store.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gen/glyph.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_PATHS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/paths.mts', import.meta.url),
  ),
).href

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-glyph-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runGit(cwd: string, args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
}

function setupGlyphRepo(t: test.TestContext): {
  preloadPath: string
  repoRoot: string
} {
  const repoRoot = makeTempDir(t)
  runGit(repoRoot, ['init'])
  runGit(repoRoot, ['config', 'user.name', 'Test User'])
  runGit(repoRoot, ['config', 'user.email', 'test@example.com'])
  runGit(repoRoot, ['config', 'commit.gpgsign', 'false'])

  const glyphDef = path.join(repoRoot, 'scripts', 'repo', 'gen', 'glyph.mts')
  mkdirSync(path.dirname(glyphDef), { recursive: true })
  writeFileSync(
    glyphDef,
    `export const REPO_GLYPH = {
  label: 'CLI test glyph',
  parts: [{ paths: ['M2 2h20v20H2z'] }],
  source: 'cli test',
  viewBox: '0 0 24 24',
}
`,
  )
  runGit(repoRoot, ['add', 'scripts'])
  runGit(repoRoot, ['commit', '-m', 'add glyph'])

  const pathsMockPath = path.join(repoRoot, 'paths-mock.mjs')
  const preloadPath = path.join(repoRoot, 'preload.mjs')
  writeFileSync(
    pathsMockPath,
    `export * from ${JSON.stringify(REAL_PATHS_URL)}
export const REPO_ROOT = ${JSON.stringify(repoRoot)}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(SCRIPT_URL)} && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMockPath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  return { preloadPath, repoRoot }
}

test('glyph CLI handles --describe, invalid args, generation, and --check', t => {
  const { preloadPath, repoRoot } = setupGlyphRepo(t)

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /generates repository glyph assets/)

  const invalidRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--bogus'],
    { encoding: 'utf8' },
  )
  assert.equal(invalidRes.status, 1)
  assert.match(invalidRes.stderr, /Invalid glyph arguments/)

  const checkDriftRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(checkDriftRes.status, 1)
  assert.match(checkDriftRes.stderr, /2 glyph asset\(s\) differ/)

  const writeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(writeRes.status, 0, writeRes.stderr)
  assert.equal(existsSync(glyphAssetPath(repoRoot, 'inverse')), true)
  assert.equal(existsSync(glyphAssetPath(repoRoot, 'transparent')), true)

  const checkOkRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(checkOkRes.status, 0, checkOkRes.stderr)

  const checkJsonRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(checkJsonRes.status, 0, checkJsonRes.stderr)
  assert.match(checkJsonRes.stdout, /"exitCode":\s*0/)
})
