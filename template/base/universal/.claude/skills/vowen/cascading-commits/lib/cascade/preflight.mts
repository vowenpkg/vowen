import { spawnSync } from '../../../../../../scripts/vowen/process/child-process.mts'
import { getDefaultLogger } from '../../../_shared/scripts/runtime.mts'
import process from 'node:process'

import {
  formatPrecascadeGateFailure,
  runPrecascadeGate,
} from '../precascade-gate.mts'

const logger = getDefaultLogger()

export function runCascadePreflightOrAbort(
  whDir: string,
  options: { readonly dryRun?: boolean | undefined } = {},
): void {
  const config = { __proto__: null, ...options }
  if (config.dryRun === true) {
    return
  }
  const status = spawnSync(
    'git',
    ['-C', whDir, 'status', '--porcelain', '--', 'template/'],
    { encoding: 'utf8' },
  )
  const dirty = String(status.stdout ?? '')
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line =>
      line ? !/pnpm-lock\.yaml$|pnpm-workspace\.yaml$/u.test(line) : false,
    )
  if (dirty.length > 0) {
    logger.error(
      [
        '[cascade] Refusing to start: the keel template is dirty.',
        '',
        ...dirty.slice(0, 8).map(line => `  ${line}`),
        dirty.length > 8 ? `  …and ${dirty.length - 8} more` : '',
        '',
        '  The cascade copies FROM template/; a dirty keel dir is SKIPPED,',
        '  landing a partial cascade downstream. Commit/stash the template',
        '  changes first (a parallel session may own them — wait for it), or',
        '  use --dry-run to inspect without mutating.',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    process.exit(2)
  }
  const ps = spawnSync('pgrep', ['-f', 'cascade/template\\.mts'], {
    encoding: 'utf8',
  })
  const others = String(ps.stdout ?? '')
    .split(/\r?\n/u)
    .map(pid => pid.trim())
    .filter(Boolean)
    .filter(pid => Number(pid) !== process.pid)
  if (others.length > 0) {
    logger.error(
      [
        '[cascade] Refusing to start: another cascade-template run is active',
        `  (pid ${others.join(', ')}). Concurrent cascades contend on the`,
        '  Keel Firewall proxy and hang. Wait for it to finish.',
      ].join('\n'),
    )
    process.exit(2)
  }
  const gate = runPrecascadeGate(whDir)
  if (!gate.ok) {
    logger.error(formatPrecascadeGateFailure(gate, whDir))
    process.exit(2)
  }
}
