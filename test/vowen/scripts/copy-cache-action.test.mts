import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  cacheActionCopyPlan,
  collectCacheRuntimeFiles,
  copyCacheAction,
} from '../../../.vowen/scripts/copy-cache-action.mts'

function write(root: string, file: string, source: string): void {
  const target = path.join(root, file)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, source)
}

test('cache runtime copy plan follows relative imports from restore and save', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-plan-'))
  try {
    write(root, '.vowen/scripts/cache/restore.mts', "import './shared.mts'\n")
    write(root, '.vowen/scripts/cache/save.mts', "import './shared.mts'\n")
    write(
      root,
      '.vowen/scripts/cache/shared.mts',
      "export async function lazy() { return import('./deferred.mts') }\n",
    )
    write(
      root,
      '.vowen/scripts/cache/deferred.mts',
      'export const loaded = true\n',
    )
    write(
      root,
      'template/base/universal/.github/actions/vowen/cache-pnpm-store/action.yml',
      'name: Cache pnpm store\n',
    )
    write(
      root,
      'template/base/universal/.github/actions/vowen/expose-actions-runtime/action.yml',
      'name: Expose runtime\n',
    )
    write(
      root,
      'test/.vowen/scripts/cache/client.test.mts',
      'import test from "node:test"\n',
    )

    assert.deepEqual(collectCacheRuntimeFiles(root), [
      'scripts/cache/restore.mts',
      'scripts/cache/save.mts',
      'scripts/cache/shared.mts',
    ])
    assert.deepEqual(cacheActionCopyPlan(root), [
      '.github/actions/vowen/cache-pnpm-store/action.yml',
      '.github/actions/vowen/expose-actions-runtime/action.yml',
      '.vowen/scripts/cache/restore.mts',
      '.vowen/scripts/cache/save.mts',
      '.vowen/scripts/cache/shared.mts',
      'test/.vowen/scripts/cache/client.test.mts',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('cache action copier writes the exact generated files to a repository', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-copy-'))
  const target = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-target-'))
  try {
    write(root, '.vowen/scripts/cache/restore.mts', "import './shared.mts'\n")
    write(root, '.vowen/scripts/cache/save.mts', "import './shared.mts'\n")
    write(
      root,
      '.vowen/scripts/cache/shared.mts',
      'export const ready = true\n',
    )
    write(
      root,
      'template/base/universal/.github/actions/vowen/cache-pnpm-store/action.yml',
      'name: Cache pnpm store\n',
    )
    write(
      root,
      'template/base/universal/.github/actions/vowen/expose-actions-runtime/index.cjs',
      'module.exports = {}\n',
    )
    write(
      root,
      'test/.vowen/scripts/cache/client.test.mts',
      'import test from "node:test"\n',
    )

    const files = copyCacheAction(root, target)
    assert.equal(files.length, 6)
    assert.equal(
      readFileSync(
        path.join(target, '.vowen/scripts/cache/shared.mts'),
        'utf8',
      ),
      'export const ready = true\n',
    )
    assert.equal(
      readFileSync(
        path.join(target, 'test/.vowen/scripts/cache/client.test.mts'),
        'utf8',
      ),
      'import test from "node:test"\n',
    )
    assert.equal(
      readFileSync(
        path.join(
          target,
          '.github/actions/vowen/expose-actions-runtime/index.cjs',
        ),
        'utf8',
      ),
      'module.exports = {}\n',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})
