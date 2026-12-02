import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '../../../../../../../.vowen/scripts/fs/safe.mts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const MIRROR_GLOBS_MODULE =
  '../../../../.vowen/scripts/lockstep/mirror-globs.mts'
const EMIT_MODULE = '../../../../.vowen/scripts/lockstep/emit-mirror-globs.mts'
const FIXTURE_MIRROR = {
  id: 'example-parser',
  local: 'conformance/shims/example-parser.ts',
  sha: 'a'.repeat(40),
  upstreamPath: 'packages/core/src/example-parser.ts',
}
const directories: string[] = []

function makeFixture(content?: string | undefined): {
  file: string
  writes: number
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mirror-globs-'))
  directories.push(root)
  const configDir = path.join(root, '.config', 'vowen')
  mkdirSync(configDir, { recursive: true })
  const file = path.join(configDir, '.prettierignore')
  if (content !== undefined) {
    writeFileSync(file, content)
  }
  const state = { file, writes: 0 }
  vi.doMock(
    import('../../../../../../../.vowen/scripts/paths.mts'),
    async importOriginal => ({
      ...(await importOriginal()),
      CONFIG_VOWEN_DIR: configDir,
      REPO_ROOT: root,
    }),
  )
  vi.doMock(
    import('../../../../../../../.vowen/scripts/fs/mirror-lock.mts'),
    async importOriginal => {
      const actual = await importOriginal()
      return {
        ...actual,
        writeThroughMirrorLock(
          ...args: Parameters<typeof actual.writeThroughMirrorLock>
        ) {
          state.writes += 1
          actual.writeThroughMirrorLock(...args)
        },
      }
    },
  )
  vi.doMock(import(MIRROR_GLOBS_MODULE), async importOriginal => ({
    ...(await importOriginal()),
    collectDeclaredMirrors: () => [FIXTURE_MIRROR],
  }))
  return state
}

beforeEach(() => {
  vi.resetModules()
})
afterEach(async () => {
  vi.doUnmock(import('../../../../../../../.vowen/scripts/paths.mts'))
  vi.doUnmock(import('../../../../../../../.vowen/scripts/fs/mirror-lock.mts'))
  vi.doUnmock(import(MIRROR_GLOBS_MODULE))
  for (const directory of directories.splice(0)) {
    await safeDelete(directory)
  }
})

test('main is a no-op when the vowen ignore file does not exist', async () => {
  const fixture = makeFixture()
  const { main } = await import(EMIT_MODULE)
  main()
  expect(fixture.writes).toBe(0)
  expect(existsSync(fixture.file)).toBe(false)
})

test('main splices the anchored mirror block and preserves existing entries', async () => {
  const fixture = makeFixture('node_modules\n')
  const { main } = await import(EMIT_MODULE)
  main()
  expect(fixture.writes).toBe(1)
  const contents = readFileSync(fixture.file, 'utf8')
  const { extractMirrorBlock, mirrorGlob } = await import(MIRROR_GLOBS_MODULE)
  assert.deepEqual(extractMirrorBlock(contents), [
    mirrorGlob(FIXTURE_MIRROR.local),
  ])
  assert.ok(contents.startsWith('node_modules\n'))
})

test('main writes nothing when the block is already current', async () => {
  const { spliceMirrorBlock, derivedMirrorGlobs } = await import(
    MIRROR_GLOBS_MODULE
  )
  const current = spliceMirrorBlock(
    'node_modules\n',
    derivedMirrorGlobs([FIXTURE_MIRROR]),
  )
  vi.resetModules()
  const fixture = makeFixture(current)
  const { main } = await import(EMIT_MODULE)
  main()
  expect(fixture.writes).toBe(0)
  expect(readFileSync(fixture.file, 'utf8')).toBe(current)
})

test('importing the module without running its entrypoint never writes', async () => {
  const fixture = makeFixture('node_modules\n')
  await import(EMIT_MODULE)
  expect(fixture.writes).toBe(0)
  expect(readFileSync(fixture.file, 'utf8')).toBe('node_modules\n')
})
