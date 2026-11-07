import { run } from '../../catalog/utilities/run.mjs'
import { safeDeleteSync } from '../../catalog/utilities/safe-delete.mjs'
import {
  chmodSync,
  mkdirSync,
  realpathSync,
  statSync,
  mkdtempSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { cachedDataVersionTag } from 'node:v8'
import { atomicWrite, contents, json, sha256 } from './files.mjs'
const DISPATCH = 'scripts/vowen/hooks/dispatch.cjs'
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
// Writes a launcher for the selected platform without executing it.
export function writeSnapshotLauncher(
  build,
  { platform = process.platform, node, nodeStat, blob, blobStat },
) {
  const launcher = path.join(
    build,
    platform === 'win32' ? 'vowen-hook.cmd' : 'vowen-hook',
  )
  let kind = 'native'
  if (platform !== 'win32') {
    // The native launcher avoids starting a parent Node process. A replaced Node
    // executable falls back to ordinary source execution, preserving hook failures.
    const blobValidation = blobStat
      ? ` && stat(${JSON.stringify(blob)}, &b) == 0 && b.st_size == ${blobStat.size}LL && b.st_mtime == ${blobStat.mtimeNs / 1_000_000_000n}LL && b.st_ino == ${blobStat.ino}ULL`
      : ` && stat(${JSON.stringify(blob)}, &b) == 0`
    const c = `#include <sys/stat.h>\n#include <unistd.h>\n#include <stdio.h>\n#include <stdlib.h>\nint main(int argc, char **argv) {\n struct stat s, b;\n int fast = stat(${JSON.stringify(node)}, &s) == 0 && s.st_size == ${nodeStat.size}LL && s.st_mtime == ${nodeStat.mtimeNs / 1_000_000_000n}LL && s.st_ino == ${nodeStat.ino}ULL${blobValidation};\n char **args = calloc(argc + 4, sizeof(char*));\n if (!args) return 1;\n args[0] = ${JSON.stringify(node)};\n args[1] = fast ? ${JSON.stringify('--snapshot-blob=' + blob)} : ${JSON.stringify(path.join(build, 'dispatch.cjs'))};\n args[2] = "--";\n for (int i = 1; i < argc; i++) args[i + 2] = argv[i];\n execv(args[0], args);\n perror("Vowen hook launcher"); return 1;\n}\n`
    atomicWrite(build, 'launcher.c', c)
    const compiled = spawnSync(
      'cc',
      ['-O2', '-o', launcher, path.join(build, 'launcher.c')],
      { encoding: 'utf8' },
    )
    if (compiled.error || compiled.status !== 0) {
      kind = 'shell'
      const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
      // No compatible native compiler: source fallback remains fully functional.
      atomicWrite(
        build,
        'vowen-hook',
        `#!/bin/sh\nexec ${quote(node)} ${quote(path.join(build, 'dispatch.cjs'))} "$@"\n`,
        0o755,
      )
    }
    chmodSync(launcher, 0o755)
  } else {
    kind = 'cmd'
    atomicWrite(
      build,
      'vowen-hook.cmd',
      `@echo off\r\n"${node}" "${path.join(build, 'dispatch.cjs')}" %*\r\n`,
    )
  }
  return { launcher, kind }
}

export function buildSnapshot(root, home) {
  const plan = snapshotPlan(root, home)
  // Build a private, unique directory. Failed builds never replace a working one.
  mkdirSync(plan.directory, { recursive: true, mode: 0o700 })
  const build = mkdtempSync(path.join(plan.directory, 'build-'))
  try {
    atomicWrite(build, 'dispatch.cjs', plan.source)
    const blob = path.join(build, 'hooks.blob')
    run(process.execPath, [
      `--snapshot-blob=${blob}`,
      '--build-snapshot',
      path.join(build, 'dispatch.cjs'),
    ])
    const node = realpathSync(process.execPath)
    const nodeStat = statSync(node, { bigint: true })
    const blobStat = statSync(blob, { bigint: true })
    const probe = spawnSync(
      node,
      [`--snapshot-blob=${blob}`, '--', '--vowen-snapshot-probe'],
      { encoding: 'utf8' },
    )
    if (
      probe.error ||
      probe.status !== 0 ||
      !probe.stdout.includes('VOWEN_SNAPSHOT_OK')
    ) {
      throw new Error(
        `V8 snapshot validation failed: ${probe.error?.message || probe.stderr || probe.signal || probe.status}`,
      )
    }
    const { launcher, kind } = writeSnapshotLauncher(build, {
      node,
      nodeStat,
      blob,
      blobStat,
    })
    const result = {
      schemaVersion: 1,
      launcher,
      kind,
      blob,
      sourceHash: sha256(plan.source),
      runtime: plan.runtime,
      node,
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
