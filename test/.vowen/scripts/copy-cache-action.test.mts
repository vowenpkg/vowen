import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  cacheActionCopyPlan,
  collectCacheRuntimeFiles,
  copyCacheAction,
} from '../../../.vowen/scripts/copy-cache-action.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/copy-cache-action.mts', import.meta.url),
)

function write(root: string, file: string, source: string): void {
  const target = path.join(root, file)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, source, 'utf8')
}

test('collectCacheRuntimeFiles follows relative imports, skips external and dynamic imports, and deduplicates', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-collect-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  write(
    root,
    '.vowen/scripts/cache/restore.mts',
    "import 'node:fs'\nimport './shared.mts'\n",
  )
  write(root, '.vowen/scripts/cache/save.mts', "import './shared.mts'\n")
  write(
    root,
    '.vowen/scripts/cache/shared.mts',
    "import './restore.mts'\nexport async function lazy() { return import('./deferred.mts') }\n",
  )
  write(
    root,
    '.vowen/scripts/cache/deferred.mts',
    'export const loaded = true\n',
  )

  assert.deepEqual(collectCacheRuntimeFiles(root), [
    'scripts/cache/restore.mts',
    'scripts/cache/save.mts',
    'scripts/cache/shared.mts',
  ])
})

test('collectCacheRuntimeFiles rejects syntax errors and imports escaping .vowen', t => {
  const syntaxRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-syntax-'))
  t.after(() => rmSync(syntaxRoot, { recursive: true, force: true }))

  write(syntaxRoot, '.vowen/scripts/cache/restore.mts', 'export const =\n')
  write(syntaxRoot, '.vowen/scripts/cache/save.mts', 'export const ok = 1\n')

  assert.throws(
    () => collectCacheRuntimeFiles(syntaxRoot),
    /scripts\/cache\/restore\.mts: source does not parse/,
  )

  const escapeRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-escape-'))
  t.after(() => rmSync(escapeRoot, { recursive: true, force: true }))

  write(
    escapeRoot,
    '.vowen/scripts/cache/restore.mts',
    "import '../../../outside.mts'\n",
  )
  write(escapeRoot, '.vowen/scripts/cache/save.mts', 'export const ok = 1\n')

  assert.throws(() => collectCacheRuntimeFiles(escapeRoot), /escapes \.vowen/)
})

test('cacheActionCopyPlan and copyCacheAction handle nested directories and custom copy callback', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-plan-'))
  const target = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-target-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  })

  write(root, '.vowen/scripts/cache/restore.mts', "import './shared.mts'\n")
  write(root, '.vowen/scripts/cache/save.mts', "import './shared.mts'\n")
  write(root, '.vowen/scripts/cache/shared.mts', 'export const ready = true\n')
  write(
    root,
    'template/base/universal/.github/actions/vowen/cache-pnpm-store/action.yml',
    'name: Cache pnpm store\n',
  )
  write(
    root,
    'template/base/universal/.github/actions/vowen/expose-actions-runtime/nested/index.cjs',
    'module.exports = {}\n',
  )
  write(
    root,
    'test/.vowen/scripts/cache/nested/client.test.mts',
    'import test from "node:test"\n',
  )

  assert.deepEqual(cacheActionCopyPlan(root), [
    '.github/actions/vowen/cache-pnpm-store/action.yml',
    '.github/actions/vowen/expose-actions-runtime/nested/index.cjs',
    '.vowen/scripts/cache/restore.mts',
    '.vowen/scripts/cache/save.mts',
    '.vowen/scripts/cache/shared.mts',
    'test/.vowen/scripts/cache/nested/client.test.mts',
  ])

  const copiedPairs: Array<[string, string]> = []
  const customFiles = copyCacheAction(root, target, (src, dst) => {
    copiedPairs.push([src, dst])
  })
  assert.equal(customFiles.length, 6)
  assert.equal(copiedPairs.length, 6)

  const defaultFiles = copyCacheAction(root, target)
  assert.equal(defaultFiles.length, 6)
  assert.equal(
    readFileSync(path.join(target, '.vowen/scripts/cache/shared.mts'), 'utf8'),
    'export const ready = true\n',
  )
  assert.equal(
    readFileSync(
      path.join(
        target,
        '.github/actions/vowen/expose-actions-runtime/nested/index.cjs',
      ),
      'utf8',
    ),
    'module.exports = {}\n',
  )
  assert.equal(
    readFileSync(
      path.join(target, 'test/.vowen/scripts/cache/nested/client.test.mts'),
      'utf8',
    ),
    'import test from "node:test"\n',
  )
})

test('CLI validates --to argument, copies to temp target, and supports --describe/--help', t => {
  const missingTarget = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
  })
  assert.equal(missingTarget.status, 2)
  assert.match(
    missingTarget.stderr,
    /Usage: node \.vowen\/scripts\/copy-cache-action\.mts --to <repo>/,
  )

  const flagAsTarget = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--to', '--json'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(flagAsTarget.status, 2)

  const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-cli-'))
  t.after(() => rmSync(tempRepo, { recursive: true, force: true }))

  const copyResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--to', tempRepo],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(copyResult.status, 0, copyResult.stderr)
  assert.match(
    copyResult.stdout,
    /Copied \d+ first-party cache action files to /,
  )

  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /copies the generated zero-dependency cache actions/,
  )
})
