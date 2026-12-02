import { run } from '../../packages/pasta/src/run.mts'
import { safeDeleteSync } from '../../packages/pasta/src/safe-delete.mts'
import { mkdirSync, realpathSync, mkdtempSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { cachedDataVersionTag } from 'node:v8'
import { atomicWrite, contents, json, sha256 } from './files.mts'
const DISPATCH = '.vowen/scripts/hooks/dispatch.cjs'
export function snapshotPlan(
  root,
  home = process.env.VOWEN_HOME || path.join(os.homedir(), '.vowen'),
) {
  root = realpathSync(root)
  const source = contents(root, DISPATCH)
  if (source === null) {
    throw new Error('Generate a hook first: vowen inline hook/check --apply')
  }
  const runtime = [
    process.platform,
    process.arch,
    process.versions.node,
    cachedDataVersionTag(),
  ].join('-')
  const key = sha256(source + '\n' + realpathSync(process.execPath))
  return {
    root,
    source,
    home: path.resolve(home),
    runtime,
    directory: path.join(path.resolve(home), 'snapshots', runtime, key),
    dispatcher: path.join(root, DISPATCH),
  }
}
function miseCommand(nodeVersion, blob) {
  return [
    'mise',
    'exec',
    `node@${nodeVersion}`,
    '--',
    'node',
    `--snapshot-blob=${blob}`,
  ]
}

export function buildSnapshot(root, home) {
  const plan = snapshotPlan(root, home)
  // Build a private, unique directory. Failed builds never replace a working one.
  mkdirSync(plan.directory, { recursive: true, mode: 0o700 })
  const build = mkdtempSync(path.join(plan.directory, 'build-'))
  try {
    atomicWrite(build, 'dispatch.cjs', plan.source)
    const blob = path.join(build, 'hooks.blob')
    const snapshotEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => key !== 'NODE_USE_ENV_PROXY',
      ),
    )
    run(
      process.execPath,
      [
        '--no-use-env-proxy',
        `--snapshot-blob=${blob}`,
        '--build-snapshot',
        path.join(build, 'dispatch.cjs'),
      ],
      { env: snapshotEnv },
    )
    const probe = run(process.execPath, [
      `--snapshot-blob=${blob}`,
      'VOWEN_SNAPSHOT_PROBE',
    ])
    if (!probe.includes('VOWEN_SNAPSHOT_OK')) {
      throw new Error(`V8 snapshot validation failed: ${probe}`)
    }
    const result = {
      schemaVersion: 1,
      blob,
      sourceHash: sha256(plan.source),
      runtime: plan.runtime,
      nodeVersion: process.versions.node,
      command: miseCommand(process.versions.node, blob),
    }
    atomicWrite(build, 'build.json', json(result))
    return result
  } catch (error) {
    safeDeleteSync(path.basename(build), {
      root: plan.directory,
      recursive: true,
    })
    throw error
  }
}
