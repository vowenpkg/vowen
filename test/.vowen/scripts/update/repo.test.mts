import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { runRepoUpdate } from '../../../../.vowen/scripts/update/repo.mts'

test('runRepoUpdate rejects invalid hook names', async () => {
  for (const bad of ['', 'Bad', 'foo_bar', '../evil', 'foo-', '-foo', 'a1']) {
    await assert.rejects(
      runRepoUpdate(bad),
      /Invalid repository update hook name/,
    )
  }
})

test('runRepoUpdate is a no-op when hook script does not exist', async () => {
  let executed = false
  await runRepoUpdate('nonexistent-hook', {
    exists: () => false,
    execute: async () => {
      executed = true
    },
  })
  assert.equal(executed, false)

  await runRepoUpdate('definitely-missing-repo-update-hook-xyz')
})

test('runRepoUpdate forwards --dry-run by default and omits it when apply is true', async () => {
  const calls: Array<{
    command: string
    args: readonly string[]
    options: { cwd: string; stdio: 'inherit' }
  }> = []

  await runRepoUpdate('sync-pins', {
    root: '/fake-root',
    exists: () => true,
    execute: async (command, args, options) => {
      calls.push({ command, args, options })
    },
  })

  await runRepoUpdate('sync-pins', {
    apply: true,
    root: '/fake-root',
    exists: () => true,
    execute: async (command, args, options) => {
      calls.push({ command, args, options })
    },
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.command, process.execPath)
  assert.deepEqual(calls[0]?.args, [
    path.join('/fake-root', 'scripts/repo/update/sync-pins.mts'),
    '--dry-run',
  ])
  assert.deepEqual(calls[0]?.options, { cwd: '/fake-root', stdio: 'inherit' })

  assert.deepEqual(calls[1]?.args, [
    path.join('/fake-root', 'scripts/repo/update/sync-pins.mts'),
  ])
})

test('runRepoUpdate uses real existsSync and spawn defaults when hook exists in temp root', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookDir = path.join(dir, 'scripts/repo/update')
  mkdirSync(hookDir, { recursive: true })
  const marker = path.join(dir, 'ran.txt')
  writeFileSync(
    path.join(hookDir, 'sample-hook.mts'),
    `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(','))\n`,
  )

  await runRepoUpdate('sample-hook', { root: dir })
  const { readFileSync } = await import('node:fs')
  assert.equal(readFileSync(marker, 'utf8'), '--dry-run')
})
