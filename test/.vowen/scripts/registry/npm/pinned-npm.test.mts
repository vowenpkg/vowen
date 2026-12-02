import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  NPM_STAGE_SUBCOMMANDS,
  isNpmStageSubcommand,
  pinnedNpmCandidates,
  readNodePin,
  resolvePinnedNpm,
} from '../../../../../.vowen/scripts/registry/npm/pinned-npm.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pinned-npm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('readNodePin trims .node-version and returns undefined when missing, empty, or unreadable', t => {
  const dir = makeTempRepo(t)
  assert.equal(readNodePin(dir), undefined)

  const pinPath = path.join(dir, '.node-version')
  writeFileSync(pinPath, '  \n\t  ', 'utf8')
  assert.equal(readNodePin(dir), undefined)

  writeFileSync(pinPath, ' 26.5.0 \n', 'utf8')
  assert.equal(readNodePin(dir), '26.5.0')

  const dirPinRoot = makeTempRepo(t)
  mkdirSync(path.join(dirPinRoot, '.node-version'))
  assert.equal(readNodePin(dirPinRoot), undefined)
})

test('pinnedNpmCandidates builds fnm, nvm, and asdf paths for posix and win32', () => {
  const home = '/home/dev'
  const posix = pinnedNpmCandidates('26.5.0', home, 'linux')
  assert.deepEqual(posix, [
    path.join(
      home,
      '.local/share/fnm/node-versions/v26.5.0/installation/bin/npm',
    ),
    path.join(home, '.fnm/node-versions/v26.5.0/installation/bin/npm'),
    path.join(home, '.nvm/versions/node/v26.5.0/bin/npm'),
    path.join(home, '.asdf/installs/nodejs/26.5.0/bin/npm'),
  ])

  const win = pinnedNpmCandidates('v26.5.0', home, 'win32')
  assert.deepEqual(win, [
    path.join(
      home,
      '.local/share/fnm/node-versions/v26.5.0/installation/bin/npm.cmd',
    ),
    path.join(home, '.fnm/node-versions/v26.5.0/installation/bin/npm.cmd'),
    path.join(home, '.nvm/versions/node/v26.5.0/bin/npm.cmd'),
    path.join(home, '.asdf/installs/nodejs/26.5.0/bin/npm.cmd'),
  ])

  const defaulted = pinnedNpmCandidates('24.0.0', home)
  assert.equal(defaulted.length, 4)
  const expectedBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  assert.ok(defaulted.every(candidate => candidate.endsWith(expectedBin)))
})

test('resolvePinnedNpm refuses when .node-version is missing', t => {
  const dir = makeTempRepo(t)
  const result = resolvePinnedNpm({
    home: dir,
    repoRoot: dir,
  })
  assert.equal(result.npmPath, undefined)
  assert.equal(result.pin, undefined)
  assert.match(result.refusal ?? '', /no \.node-version pin\./)
  assert.match(
    result.refusal ?? '',
    new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  )
})

test('resolvePinnedNpm prefers active Node bundled npm when version matches', t => {
  const dir = makeTempRepo(t)
  writeFileSync(path.join(dir, '.node-version'), 'v26.5.0\n', 'utf8')

  const posixActive = path.join(dir, 'node-bin', 'node')
  const expectedPosixNpm = path.join(dir, 'node-bin', 'npm')
  const probed: string[] = []
  const resolvedPosix = resolvePinnedNpm({
    activeNodePath: posixActive,
    activeNodeVersion: '26.5.0',
    exists: p => {
      probed.push(p)
      return p === expectedPosixNpm
    },
    home: dir,
    platform: 'darwin',
    repoRoot: dir,
  })
  assert.deepEqual(resolvedPosix, {
    npmPath: expectedPosixNpm,
    pin: 'v26.5.0',
    refusal: undefined,
  })
  assert.deepEqual(probed, [expectedPosixNpm])

  const winActive = path.join(dir, 'win-node', 'node.exe')
  const expectedWinNpm = path.join(dir, 'win-node', 'npm.cmd')
  const resolvedWin = resolvePinnedNpm({
    activeNodePath: winActive,
    activeNodeVersion: 'v26.5.0',
    exists: p => p === expectedWinNpm,
    home: dir,
    platform: 'win32',
    repoRoot: dir,
  })
  assert.deepEqual(resolvedWin, {
    npmPath: expectedWinNpm,
    pin: 'v26.5.0',
    refusal: undefined,
  })
})

test('resolvePinnedNpm uses default process version/execPath and real existsSync', t => {
  const dir = makeTempRepo(t)
  writeFileSync(path.join(dir, '.node-version'), `${process.version}\n`, 'utf8')

  const defaultResult = resolvePinnedNpm({
    home: dir,
    repoRoot: dir,
  })
  const activeNpm = path.join(
    path.dirname(process.execPath),
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
  )
  // Whether activeNpm exists on this host depends on the Node install, so verify
  // the resolution is consistent with either finding activeNpm or refusing.
  if (defaultResult.npmPath !== undefined) {
    assert.equal(defaultResult.pin, process.version)
    assert.equal(defaultResult.refusal, undefined)
  } else {
    assert.equal(defaultResult.pin, process.version)
    assert.match(
      defaultResult.refusal ?? '',
      /no npm found for the pinned Node/,
    )
    assert.ok(activeNpm.length > 0)
  }
})

test('resolvePinnedNpm falls back through version-manager candidates and refuses if none exist', t => {
  const dir = makeTempRepo(t)
  writeFileSync(path.join(dir, '.node-version'), '26.5.0\n', 'utf8')
  const home = path.join(dir, 'home')
  const candidates = pinnedNpmCandidates('26.5.0', home, 'linux')

  // Active version matches, but active npm is missing -> falls back to candidate[2] (nvm).
  const activeMissing = resolvePinnedNpm({
    activeNodePath: path.join(dir, 'active', 'node'),
    activeNodeVersion: 'v26.5.0',
    exists: p => p === candidates[2],
    home,
    platform: 'linux',
    repoRoot: dir,
  })
  assert.deepEqual(activeMissing, {
    npmPath: candidates[2],
    pin: '26.5.0',
    refusal: undefined,
  })

  // Active version differs -> finds candidate[3] (asdf).
  const mismatchFound = resolvePinnedNpm({
    activeNodePath: path.join(dir, 'active', 'node'),
    activeNodeVersion: 'v22.0.0',
    exists: p => p === candidates[3],
    home,
    platform: 'linux',
    repoRoot: dir,
  })
  assert.deepEqual(mismatchFound, {
    npmPath: candidates[3],
    pin: '26.5.0',
    refusal: undefined,
  })

  // None found -> refusal names pin and candidate count.
  const noneFound = resolvePinnedNpm({
    activeNodePath: path.join(dir, 'active', 'node'),
    activeNodeVersion: 'v22.0.0',
    exists: () => false,
    home,
    platform: 'linux',
    repoRoot: dir,
  })
  assert.equal(noneFound.npmPath, undefined)
  assert.equal(noneFound.pin, '26.5.0')
  assert.match(
    noneFound.refusal ?? '',
    /no npm found for the pinned Node 26\.5\.0\./,
  )
  assert.match(noneFound.refusal ?? '', /none of 4 candidate paths exist\./)
})

test('NPM_STAGE_SUBCOMMANDS and isNpmStageSubcommand allow only supported stage subcommands', () => {
  assert.deepEqual(NPM_STAGE_SUBCOMMANDS, [
    'approve',
    'download',
    'list',
    'reject',
    'view',
  ])
  for (const subcommand of NPM_STAGE_SUBCOMMANDS) {
    assert.equal(isNpmStageSubcommand(subcommand), true)
  }
  assert.equal(isNpmStageSubcommand('publish'), false)
  assert.equal(isNpmStageSubcommand(''), false)
  assert.equal(isNpmStageSubcommand('unknown'), false)
})
