import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { resolveNpmStageCommand } from '../../../../../.vowen/scripts/registry/npm/stage-command.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-stage-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('resolveNpmStageCommand prefers pnpm from PNPM_HOME before PATH on posix and win32', () => {
  const posixHome = '/custom/pnpm-home'
  const posixPathDir = '/usr/local/bin'
  const posixEnv: NodeJS.ProcessEnv = {
    PATH: posixPathDir,
    PNPM_HOME: posixHome,
  }
  const posixPnpm = path.join(posixHome, 'pnpm')
  const posixPathPnpm = path.join(posixPathDir, 'pnpm')
  const posixResult = resolveNpmStageCommand({
    env: posixEnv,
    exists: p => p === posixPnpm || p === posixPathPnpm,
    platform: 'linux',
  })
  assert.deepEqual(posixResult, {
    argsPrefix: [],
    command: posixPnpm,
    env: posixEnv,
  })

  const winHome = 'C:\\pnpm-home'
  const winPathDir = 'C:\\tools'
  const winEnv: NodeJS.ProcessEnv = {
    PNPM_HOME: winHome,
    Path: `${winPathDir};;C:\\other`,
  }
  const winPnpmInPath = path.win32.join(winPathDir, 'pnpm.cmd')
  const winResult = resolveNpmStageCommand({
    env: winEnv,
    exists: p => p === winPnpmInPath,
    platform: 'win32',
  })
  assert.deepEqual(winResult, {
    argsPrefix: [],
    command: winPnpmInPath,
    env: winEnv,
  })
})

test('resolveNpmStageCommand searches PATH on posix when PNPM_HOME is absent', () => {
  const pathDir = '/opt/pnpm/bin'
  const expectedPnpm = path.join(pathDir, 'pnpm')
  const env: NodeJS.ProcessEnv = {
    PATH: `:${pathDir}:`,
    PNPM_HOME: '   ',
  }
  const result = resolveNpmStageCommand({
    env,
    exists: p => p === expectedPnpm,
    platform: 'darwin',
  })
  assert.deepEqual(result, {
    argsPrefix: [],
    command: expectedPnpm,
    env,
  })
})

test('resolveNpmStageCommand falls back to pinned npm on posix and prepends binDir to PATH', () => {
  const npmPath = '/home/dev/.nvm/versions/node/v26.5.0/bin/npm'
  const nodePath = '/home/dev/.nvm/versions/node/v26.5.0/bin/node'
  const npmCliPath =
    '/home/dev/.nvm/versions/node/v26.5.0/lib/node_modules/npm/bin/npm-cli.js'

  const existing = new Set([npmPath, nodePath, npmCliPath])
  const envWithPath: NodeJS.ProcessEnv = {
    CUSTOM_VAR: '1',
    PATH: '/usr/bin',
  }

  let capturedPinnedOptions: { home: string; repoRoot: string } | undefined
  const resolved = resolveNpmStageCommand({
    env: envWithPath,
    exists: p => existing.has(p),
    home: '/home/dev',
    platform: 'linux',
    realpath: p => (p === npmPath ? npmCliPath : p),
    repoRoot: '/repo',
    resolvePinned: opts => {
      capturedPinnedOptions = opts
      return { npmPath, pin: '26.5.0', refusal: undefined }
    },
  })

  assert.deepEqual(capturedPinnedOptions, {
    home: '/home/dev',
    repoRoot: '/repo',
  })
  assert.deepEqual(resolved, {
    argsPrefix: [npmCliPath],
    command: nodePath,
    env: {
      CUSTOM_VAR: '1',
      PATH: `/home/dev/.nvm/versions/node/v26.5.0/bin${path.delimiter}/usr/bin`,
    },
  })

  // Without an existing PATH entry, binDir becomes PATH directly.
  const noPathResult = resolveNpmStageCommand({
    env: {},
    exists: p => existing.has(p),
    home: '/home/dev',
    platform: 'darwin',
    realpath: () => npmCliPath,
    repoRoot: '/repo',
    resolvePinned: () => ({ npmPath, pin: '26.5.0', refusal: undefined }),
  })
  assert.equal(
    noPathResult.env['PATH'],
    '/home/dev/.nvm/versions/node/v26.5.0/bin',
  )
})

test('resolveNpmStageCommand resolves win32 npm-cli.js candidates and Path casing', () => {
  const npmPath = path.join('C:', 'node', 'npm.cmd')
  const binDir = path.dirname(npmPath)
  const nodePath = path.join(binDir, 'node.exe')
  const directCli = path.join(binDir, 'node_modules/npm/bin/npm-cli.js')
  const libCli = path.resolve(binDir, '../lib/node_modules/npm/bin/npm-cli.js')

  const firstCandidateResult = resolveNpmStageCommand({
    env: { Path: 'C:\\Windows\\System32' },
    exists: p => p === nodePath || p === directCli,
    home: 'C:\\Users\\dev',
    platform: 'win32',
    repoRoot: 'C:\\repo',
    resolvePinned: () => ({ npmPath, pin: '26.5.0', refusal: undefined }),
  })
  assert.deepEqual(firstCandidateResult, {
    argsPrefix: [directCli],
    command: nodePath,
    env: {
      Path: `${binDir}${path.delimiter}C:\\Windows\\System32`,
    },
  })

  // Falls back to ../lib/node_modules/npm/bin/npm-cli.js and defaults Path key.
  const secondCandidateResult = resolveNpmStageCommand({
    env: {},
    exists: p => p === nodePath || p === libCli,
    home: 'C:\\Users\\dev',
    platform: 'win32',
    repoRoot: 'C:\\repo',
    resolvePinned: () => ({ npmPath, pin: '26.5.0', refusal: undefined }),
  })
  assert.deepEqual(secondCandidateResult, {
    argsPrefix: [libCli],
    command: nodePath,
    env: {
      Path: binDir,
    },
  })
})

test('resolveNpmStageCommand throws clear errors when pinned npm, node, or npm-cli.js is missing', () => {
  assert.throws(
    () =>
      resolveNpmStageCommand({
        env: {},
        exists: () => false,
        home: '/home/dev',
        platform: 'linux',
        repoRoot: '/repo',
        resolvePinned: () => ({
          npmPath: undefined,
          pin: undefined,
          refusal: 'No .node-version found.',
        }),
      }),
    /Cannot run npm staging\.\nNo \.node-version found\./,
  )

  assert.throws(
    () =>
      resolveNpmStageCommand({
        env: {},
        exists: () => false,
        home: '/home/dev',
        platform: 'linux',
        repoRoot: '/repo',
        resolvePinned: () => ({
          npmPath: undefined,
          pin: undefined,
          refusal: undefined,
        }),
      }),
    /Cannot run npm staging\.\n$/,
  )

  const npmPath = '/pin/bin/npm'
  const nodePath = '/pin/bin/node'
  const npmCliPath = '/pin/lib/node_modules/npm/bin/npm-cli.js'

  // Node missing, npm-cli.js resolved; pin defined.
  assert.throws(
    () =>
      resolveNpmStageCommand({
        env: {},
        exists: p => p === npmCliPath,
        home: '/home/dev',
        platform: 'linux',
        realpath: () => npmCliPath,
        repoRoot: '/repo',
        resolvePinned: () => ({ npmPath, pin: '26.5.0', refusal: undefined }),
      }),
    /Saw:\s+no pinned Node and the npm CLI module; wanted both\.\n\s+Fix:\s+reinstall the pinned Node 26\.5\.0, then retry\./,
  )

  // Node present, realpath resolves to missing file; pin undefined.
  assert.throws(
    () =>
      resolveNpmStageCommand({
        env: {},
        exists: p => p === nodePath,
        home: '/home/dev',
        platform: 'linux',
        realpath: () => npmCliPath,
        repoRoot: '/repo',
        resolvePinned: () => ({ npmPath, pin: undefined, refusal: undefined }),
      }),
    /Saw:\s+the pinned Node and no npm CLI module; wanted both\.\n\s+Fix:\s+reinstall the pinned Node version, then retry\./,
  )

  // realpath throws on posix.
  assert.throws(
    () =>
      resolveNpmStageCommand({
        env: {},
        exists: () => false,
        home: '/home/dev',
        platform: 'darwin',
        realpath: () => {
          throw new Error('ENOENT')
        },
        repoRoot: '/repo',
        resolvePinned: () => ({ npmPath, pin: '26.5.0', refusal: undefined }),
      }),
    /no pinned Node and no npm CLI module/,
  )
})

test('resolveNpmStageCommand uses default options with real temp filesystem', t => {
  const dir = makeTempDir(t)
  const binDir = path.join(dir, 'pnpm-home')
  mkdirSync(binDir, { recursive: true })
  const pnpmBin = path.join(
    binDir,
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
  )
  writeFileSync(pnpmBin, '', 'utf8')

  const originalPnpmHome = process.env['PNPM_HOME']
  process.env['PNPM_HOME'] = binDir
  t.after(() => {
    if (originalPnpmHome === undefined) {
      delete process.env['PNPM_HOME']
    } else {
      process.env['PNPM_HOME'] = originalPnpmHome
    }
  })

  const defaultResult = resolveNpmStageCommand()
  assert.equal(defaultResult.command, pnpmBin)
  assert.deepEqual(defaultResult.argsPrefix, [])

  // Exercise default resolvePinned, existsSync, realpathSync, platform, and home/repoRoot fallbacks.
  const nvmBinDir = path.join(dir, '.nvm/versions/node/v26.5.0/bin')
  mkdirSync(nvmBinDir, { recursive: true })
  writeFileSync(path.join(dir, '.node-version'), '26.5.0\n', 'utf8')
  const npmName = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node'
  const npmFile = path.join(nvmBinDir, npmName)
  const nodeFile = path.join(nvmBinDir, nodeName)
  writeFileSync(npmFile, '', 'utf8')
  writeFileSync(nodeFile, '', 'utf8')
  if (process.platform === 'win32') {
    const cliDir = path.join(nvmBinDir, 'node_modules/npm/bin')
    mkdirSync(cliDir, { recursive: true })
    writeFileSync(path.join(cliDir, 'npm-cli.js'), '', 'utf8')
  }

  const fallbackResult = resolveNpmStageCommand({
    env: {},
    home: dir,
    repoRoot: dir,
  })
  assert.equal(fallbackResult.command, nodeFile)
  assert.equal(fallbackResult.argsPrefix.length, 1)
})
