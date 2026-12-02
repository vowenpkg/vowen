import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as InstallClonedModuleNamespace from '../../../../.vowen/scripts/external-tools/install-cloned.mts'
import { clearPath, setPath } from '../../../../.vowen/scripts/paths.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const INSTALL_CLONED_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/external-tools/install-cloned.mts',
)
const INSTALL_CLONED_URL = pathToFileURL(INSTALL_CLONED_PATH).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/process/script-output.mts'),
).href

const VIRTUAL_SCRIPT_OUTPUT_URL =
  'vowen-test://install-cloned-script-output-proxy.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../process/script-output.mts' &&
      context.parentURL === INSTALL_CLONED_URL
    ) {
      return { url: VIRTUAL_SCRIPT_OUTPUT_URL, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === VIRTUAL_SCRIPT_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(SCRIPT_OUTPUT_URL)};
          export * from ${JSON.stringify(SCRIPT_OUTPUT_URL)};
          export function getScriptLogger(options) {
            const logger = real.getScriptLogger(options);
            const logs = () => globalThis.__vowenInstallClonedLogs;
            return {
              ...logger,
              success(message) {
                const l = logs();
                if (l) { l.push(message); } else { logger.info(message); }
              },
            };
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

type InstallClonedModule = typeof InstallClonedModuleNamespace
let cachedModule: InstallClonedModule | undefined

async function loadInstallClonedModule(): Promise<InstallClonedModule> {
  if (!cachedModule) {
    cachedModule = (await import(INSTALL_CLONED_URL)) as InstallClonedModule
  }
  return cachedModule
}

function captureSuccessLogs(t: test.TestContext): string[] {
  const logs: string[] = []
  const g = globalThis as { __vowenInstallClonedLogs?: string[] | undefined }
  g.__vowenInstallClonedLogs = logs
  t.after(() => {
    g.__vowenInstallClonedLogs = undefined
  })
  return logs
}

function createFakeBinHarness(t: test.TestContext): {
  binDir: string
  homeDir: string
  logPath: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-cloned-'))
  const binDir = path.join(dir, 'bin')
  const homeDir = path.join(dir, 'home')
  const logPath = path.join(dir, 'invocations.jsonl')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(homeDir, { recursive: true })

  const gitBin = path.join(binDir, 'git')
  writeFileSync(
    gitBin,
    `#!${process.execPath}
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_LOG_PATH, JSON.stringify({ cmd: 'git', args }) + '\\n')

if (args[0] === 'clone') {
  const dest = args[args.length - 1]
  mkdirSync(dest, { recursive: true })
  if (process.env.FAKE_GIT_WITH_INSTALLER === '1') {
    writeFileSync(path.join(dest, 'install.sh'), '#!/bin/sh\\nexit 0\\n')
  }
  process.exit(0)
}
if (args[0] === '-C' && args[2] === 'rev-parse' && args[3] === 'HEAD') {
  process.stdout.write((process.env.FAKE_GIT_HEAD_SHA ?? '') + '\\n')
  process.exit(0)
}
process.exit(1)
`,
    'utf8',
  )
  chmodSync(gitBin, 0o755)

  const bashBin = path.join(binDir, 'bash')
  writeFileSync(
    bashBin,
    `#!${process.execPath}
import { appendFileSync } from 'node:fs'

const args = process.argv.slice(2)
appendFileSync(
  process.env.FAKE_LOG_PATH,
  JSON.stringify({
    cmd: 'bash',
    args,
    sourceDir: process.env.TOOL_SRC_DIR,
  }) + '\\n',
)
process.exit(Number(process.env.FAKE_BASH_EXIT ?? '0'))
`,
    'utf8',
  )
  chmodSync(bashBin, 0o755)

  const originalPath = process.env['PATH']
  const originalLog = process.env['FAKE_LOG_PATH']
  const originalHeadSha = process.env['FAKE_GIT_HEAD_SHA']
  const originalWithInstaller = process.env['FAKE_GIT_WITH_INSTALLER']
  const originalBashExit = process.env['FAKE_BASH_EXIT']

  setPath('socket-user-dir', homeDir)
  process.env['PATH'] = `${binDir}${path.delimiter}${originalPath ?? ''}`
  process.env['FAKE_LOG_PATH'] = logPath

  t.after(() => {
    clearPath('socket-user-dir')
    process.env['PATH'] = originalPath
    if (originalLog === undefined) {
      delete process.env['FAKE_LOG_PATH']
    } else {
      process.env['FAKE_LOG_PATH'] = originalLog
    }
    if (originalHeadSha === undefined) {
      delete process.env['FAKE_GIT_HEAD_SHA']
    } else {
      process.env['FAKE_GIT_HEAD_SHA'] = originalHeadSha
    }
    if (originalWithInstaller === undefined) {
      delete process.env['FAKE_GIT_WITH_INSTALLER']
    } else {
      process.env['FAKE_GIT_WITH_INSTALLER'] = originalWithInstaller
    }
    if (originalBashExit === undefined) {
      delete process.env['FAKE_BASH_EXIT']
    } else {
      process.env['FAKE_BASH_EXIT'] = originalBashExit
    }
    rmSync(dir, { recursive: true, force: true })
  })

  return { binDir, homeDir, logPath }
}

test('clonedToolsDir uses explicit home or falls back to getVowenHomePath', async t => {
  const { clonedToolsDir } = await loadInstallClonedModule()
  const customHome = path.join(os.tmpdir(), 'custom-vowen-home')
  assert.equal(
    clonedToolsDir(customHome),
    path.join(customHome, '_state', 'cloned-tools'),
  )

  const overrideHome = path.join(os.tmpdir(), 'override-vowen-home')
  setPath('socket-user-dir', overrideHome)
  t.after(() => {
    clearPath('socket-user-dir')
  })
  assert.equal(
    clonedToolsDir(),
    path.join(overrideHome, '_state', 'cloned-tools'),
  )
})

test('installClonedTool clones, verifies SHA, runs installer, and keeps checkout on success', async t => {
  const {
    INSTALLER_RELATIVE_PATH,
    SCRIPT_META,
    clonedToolsDir,
    installClonedTool,
  } = await loadInstallClonedModule()
  const { homeDir, logPath } = createFakeBinHarness(t)
  const logs = captureSuccessLogs(t)

  assert.equal(INSTALLER_RELATIVE_PATH, 'install.sh')
  assert.equal(SCRIPT_META.json, 'result')

  process.env['FAKE_GIT_HEAD_SHA'] = 'abc123def'
  process.env['FAKE_GIT_WITH_INSTALLER'] = '1'
  process.env['FAKE_BASH_EXIT'] = '0'

  await installClonedTool({
    name: 'demo-tool',
    spec: {
      sourceEnvVar: 'TOOL_SRC_DIR',
      ref: 'v1.0.0',
      repository: 'https://example.invalid/demo-tool.git',
      sha: 'abc123def',
    },
  })

  const checkout = path.join(clonedToolsDir(homeDir), 'demo-tool')
  assert.equal(existsSync(checkout), true)
  assert.deepEqual(logs, ['demo-tool: verified v1.0.0 at abc123def'])

  const events = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map(
      line =>
        JSON.parse(line) as { cmd: string; args: string[]; sourceDir?: string },
    )
  const bashEvent = events.find(e => e.cmd === 'bash')
  assert.ok(bashEvent)
  assert.deepEqual(bashEvent.args, [path.join(checkout, 'install.sh')])
  assert.equal(bashEvent.sourceDir, path.resolve(checkout))
})

test('installClonedTool cleans up checkout when installer is missing or fails', async t => {
  const { clonedToolsDir, installClonedTool } = await loadInstallClonedModule()
  const { homeDir } = createFakeBinHarness(t)
  captureSuccessLogs(t)

  process.env['FAKE_GIT_HEAD_SHA'] = 'abc123def'
  process.env['FAKE_GIT_WITH_INSTALLER'] = '0'

  await assert.rejects(
    installClonedTool({
      name: 'missing-installer',
      spec: {
        sourceEnvVar: 'TOOL_SRC_DIR',
        ref: 'v1.0.0',
        repository: 'https://example.invalid/demo-tool.git',
        sha: 'abc123def',
      },
    }),
    /No installer in the pinned checkout for missing-installer/,
  )
  assert.equal(
    existsSync(path.join(clonedToolsDir(homeDir), 'missing-installer')),
    false,
  )

  process.env['FAKE_GIT_WITH_INSTALLER'] = '1'
  process.env['FAKE_BASH_EXIT'] = '2'

  await assert.rejects(
    installClonedTool({
      name: 'failing-installer',
      spec: {
        sourceEnvVar: 'TOOL_SRC_DIR',
        ref: 'v1.0.0',
        repository: 'https://example.invalid/demo-tool.git',
        sha: 'abc123def',
      },
    }),
    /bash exited with code 2/,
  )
  assert.equal(
    existsSync(path.join(clonedToolsDir(homeDir), 'failing-installer')),
    false,
  )
})

test('installClonedTool CLI entrypoint handles --describe and missing args', () => {
  const describeResult = spawnSync(
    process.execPath,
    [INSTALL_CLONED_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  assert.match(describeResult.stdout, /installs a clone-shaped external tool/)

  const failResult = spawnSync(process.execPath, [INSTALL_CLONED_PATH], {
    encoding: 'utf8',
  })
  assert.equal(failResult.status, 1)
  assert.match(failResult.stderr, /Pass a tool name/)
})
