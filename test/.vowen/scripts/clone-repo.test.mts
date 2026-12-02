import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  parseCloneArgs,
  repoSlug,
} from '../../../.vowen/scripts/clone-repo.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/clone-repo.mts', import.meta.url),
)

test('repoSlug derives org-repo slugs for GitHub HTTPS, SSH, and bare shorthands', () => {
  assert.equal(repoSlug('https://github.com/appium/appium'), 'appium-appium')
  assert.equal(
    repoSlug('https://github.com/NomicFoundation/hardhat.git'),
    'NomicFoundation-hardhat',
  )
  assert.equal(repoSlug('git@github.com:v8/v8'), 'v8-v8')
  assert.equal(repoSlug('git@github.com:v8/v8.git'), 'v8-v8')
  assert.equal(repoSlug('org/repo'), 'org-repo')
  assert.equal(repoSlug('org/repo.git'), 'org-repo')
  assert.equal(repoSlug('not-a-repo'), undefined)
  assert.equal(repoSlug('https://example.com/a/b'), undefined)
  assert.equal(repoSlug(''), undefined)
})

test('parseCloneArgs extracts repo URL, slug, and repeated --submodule flags', () => {
  assert.equal(parseCloneArgs([]), undefined)
  assert.equal(parseCloneArgs(['--unknown']), undefined)
  assert.equal(parseCloneArgs(['invalid']), undefined)

  assert.deepEqual(
    parseCloneArgs(['v8/v8', '--submodule', 'test/test262', '--submodule']),
    {
      slug: 'v8-v8',
      submodules: ['test/test262'],
      url: 'https://github.com/v8/v8',
    },
  )
  assert.deepEqual(
    parseCloneArgs(['https://github.com/NomicFoundation/hardhat']),
    {
      slug: 'NomicFoundation-hardhat',
      submodules: [],
      url: 'https://github.com/NomicFoundation/hardhat',
    },
  )
  assert.deepEqual(parseCloneArgs(['git@github.com:org/repo']), {
    slug: 'org-repo',
    submodules: [],
    url: 'git@github.com:org/repo',
  })
})

test('clone-repo CLI handles --help, invalid args, existing clones, failures, and shallow submodules', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-clone-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/clone-repo\.mts/,
  )

  const gitMock = path.join(tmpdir, 'git-mock.mjs')
  const childMock = path.join(tmpdir, 'child-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')
  const logPath = path.join(tmpdir, 'spawn-log.jsonl')
  const vowenHome = path.join(tmpdir, 'vowen-home')

  writeFileSync(
    gitMock,
    `import process from 'node:process'
export function gitSync() {
  return { status: process.env.TEST_EXISTING_CLONE === '1' ? 0 : 128 }
}
`,
  )
  writeFileSync(
    childMock,
    `import { appendFileSync } from 'node:fs'
import process from 'node:process'
export function spawnSync(cmd, args) {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ cmd, args }) + '\\n')
  if (args[0] === 'clone') {
    return { status: process.env.TEST_CLONE_FAIL === '1' ? 128 : 0 }
  }
  if (args.includes('sub-fail')) {
    return { status: 1 }
  }
  return { status: 0 }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/clone-repo.mts')) {
      if (specifier === './git/exec.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(gitMock).href)} }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const baseEnv = { ...process.env, VOWEN_HOME: vowenHome }
  const expectedTarget = path
    .join(vowenHome, '_vowen', 'repo-clones', 'org-repo')
    .replaceAll('\\', '/')

  const missingArgs = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH],
    { encoding: 'utf8', env: baseEnv },
  )
  assert.equal(missingArgs.status, 2)
  assert.match(
    missingArgs.stderr,
    /Usage: node \.vowen\/scripts\/clone-repo\.mts/,
  )

  const existingClone = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'org/repo'],
    {
      encoding: 'utf8',
      env: { ...baseEnv, TEST_EXISTING_CLONE: '1' },
    },
  )
  assert.equal(existingClone.status, 0, existingClone.stderr)
  assert.match(existingClone.stdout, /clone already exists:/)
  assert.ok(existingClone.stdout.trimEnd().endsWith(expectedTarget))

  const cloneFail = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'org/repo'],
    {
      encoding: 'utf8',
      env: { ...baseEnv, TEST_CLONE_FAIL: '1' },
    },
  )
  assert.equal(cloneFail.status, 1)
  assert.match(cloneFail.stderr, /git clone failed \(exit 128\)\./)

  const cloneWithSubs = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      SCRIPT_PATH,
      'org/repo',
      '--submodule',
      'sub-ok',
      '--submodule',
      'sub-fail',
    ],
    {
      encoding: 'utf8',
      env: baseEnv,
    },
  )
  assert.equal(cloneWithSubs.status, 0, cloneWithSubs.stderr)
  assert.match(
    cloneWithSubs.stderr,
    /submodule init failed for sub-fail \(exit 1\)\./,
  )
  assert.ok(cloneWithSubs.stdout.trimEnd().endsWith(expectedTarget))

  const entries = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { cmd: string; args: string[] })
  const cloneCall = entries.find(
    entry => entry.args[0] === 'clone' && entries.indexOf(entry) > 0,
  )
  assert.ok(cloneCall)
  assert.deepEqual(cloneCall.args, [
    'clone',
    '--depth=1',
    '--single-branch',
    '--filter=blob:none',
    'https://github.com/org/repo',
    expectedTarget,
  ])
  const subCalls = entries.filter(entry => entry.args.includes('submodule'))
  assert.equal(subCalls.length, 2)
  assert.deepEqual(subCalls[0]!.args, [
    '-C',
    expectedTarget,
    'submodule',
    'update',
    '--init',
    '--depth=1',
    '--single-branch',
    '--',
    'sub-ok',
  ])
  assert.deepEqual(subCalls[1]!.args, [
    '-C',
    expectedTarget,
    'submodule',
    'update',
    '--init',
    '--depth=1',
    '--single-branch',
    '--',
    'sub-fail',
  ])
})
