#!/usr/bin/env node
/*
 * @file Integration check for the Mise command wrapper used by hook snapshots.
 * Builds a tiny V8 snapshot in a temporary directory and invokes it through a
 * temporary Mise command wrapper. It does not touch project settings or caches.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()
const NODE_VERSION = readFileSync(
  path.join(REPO_ROOT, '.node-version'),
  'utf8',
).trim()
const MISE_BIN = process.env.VOWEN_TEST_MISE_BIN || 'mise'
const SOURCE = `
const { startupSnapshot } = require('node:v8')
if (startupSnapshot.isBuildingSnapshot()) startupSnapshot.setDeserializeMainFunction(() => {
  if (process.argv.includes('VOWEN_SNAPSHOT_PROBE')) {
    process.stdout.write('VOWEN_SNAPSHOT_OK\\n')
    return
  }
  process.stdout.write(process.argv.slice(1).join(' ') + '\\n')
})
`

function main(): number {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-mise-snapshot-'))
  const blob = path.join(root, 'hook.snapshot.blob')
  const config = path.join(root, 'mise.toml')
  try {
    const lock = readFileSync(path.join(REPO_ROOT, 'mise.lock'), 'utf8')
    writeFileSync(path.join(root, 'mise.lock'), lock)
    writeFileSync(path.join(root, 'entry.cjs'), SOURCE)
    writeFileSync(
      config,
      [
        `min_version = "2026.8.16"`,
        `[tools]`,
        `node = "${NODE_VERSION}"`,
        `[wrappers.vowen-hook-snapshot]`,
        `command = "node"`,
        `args = ["--snapshot-blob=${blob}"]`,
        '',
      ].join('\n'),
    )

    const env = {
      ...process.env,
      MISE_CONFIG_FILE: config,
      MISE_TRUSTED_CONFIG_PATHS: root,
      MISE_SAFE: '0',
      MISE_DATA_DIR: path.join(root, 'mise-data'),
    }
    const run = (args: string[]) =>
      spawnSync(MISE_BIN, args, { cwd: root, encoding: 'utf8', env })
    const build = run([
      'exec',
      `node@${NODE_VERSION}`,
      '--',
      'node',
      '--no-use-env-proxy',
      `--snapshot-blob=${blob}`,
      '--build-snapshot',
      path.join(root, 'entry.cjs'),
    ])
    if (build.error || build.status !== 0) {
      logger.error(
        `[mise-snapshot-wrapper] snapshot build failed: ${build.error?.message ?? build.stderr ?? build.status}`,
      )
      return 1
    }

    const reshim = run(['reshim', '--force'])
    if (reshim.error || reshim.status !== 0) {
      logger.error(
        `[mise-snapshot-wrapper] shim creation failed: ${reshim.stderr ?? reshim.status}`,
      )
      return 1
    }
    const invokeWrapper = (args: string[]) =>
      spawnSync(MISE_BIN, args, {
        argv0: 'vowen-hook-snapshot',
        cwd: root,
        encoding: 'utf8',
        env,
      })
    const probe = invokeWrapper(['VOWEN_SNAPSHOT_PROBE'])
    if (
      probe.error ||
      probe.status !== 0 ||
      !probe.stdout.includes('VOWEN_SNAPSHOT_OK')
    ) {
      logger.error(
        `[mise-snapshot-wrapper] wrapper probe failed: ${JSON.stringify({ error: probe.error?.message, status: probe.status, signal: probe.signal, stderr: probe.stderr, stdout: probe.stdout })}`,
      )
      return 1
    }

    const dispatch = invokeWrapper(['PreToolUse', 'probe'])
    if (
      dispatch.error ||
      dispatch.status !== 0 ||
      dispatch.stdout.trim() !== 'PreToolUse probe'
    ) {
      logger.error(
        `[mise-snapshot-wrapper] wrapper did not pass arguments through: ${JSON.stringify({ error: dispatch.error?.message, status: dispatch.status, stderr: dispatch.stderr, stdout: dispatch.stdout })}`,
      )
      return 1
    }
    logger.log(
      '[mise-snapshot-wrapper] build, probe, and argument forwarding passed.',
    )
    return 0
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks Mise snapshot wrapper build and argument forwarding',
  help: 'Usage: node .vowen/scripts/check/mise-snapshot-wrapper.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
