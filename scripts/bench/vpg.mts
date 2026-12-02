import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function resolveVpgBinary(): string {
  const candidates = [
    path.join(os.homedir(), '.vowen/vpg/bin/vpg'),
    path.join(
      ROOT,
      'packages/vowen-purl-guard/vpg/target/aarch64-apple-darwin/release/vpg',
    ),
    path.join(ROOT, 'packages/vowen-purl-guard/vpg/target/release/vpg'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  throw new Error('Could not locate release vpg binary.')
}

function measure(
  command: string,
  args: string[],
  env: Record<string, string | undefined>,
  iterations = 20,
) {
  const times: number[] = []
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now()
    execFileSync(command, args, { env, stdio: 'ignore' })
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  return {
    minMs: Number(times[0]!.toFixed(2)),
    medianMs: Number(times[Math.floor(iterations / 2)]!.toFixed(2)),
    p95Ms: Number(times[Math.floor(iterations * 0.95)]!.toFixed(2)),
  }
}

export function runVpgLauncherBench(): void {
  const vpg = resolveVpgBinary()
  const cleanEnv = {
    HOME: process.env['HOME'],
    PATH: process.env['PATH'],
  }
  // Warm up the background daemon before measuring warm attach.
  execFileSync(vpg, ['--', '/usr/bin/true'], {
    env: cleanEnv,
    stdio: 'ignore',
  })

  const baseline = measure('/usr/bin/true', [], cleanEnv)
  const passthrough = measure(vpg, ['--', '/usr/bin/true'], {
    ...cleanEnv,
    VOWEN_PURL_GUARD_ACTIVE: '1',
  })
  const warmAttach = measure(vpg, ['--', '/usr/bin/true'], cleanEnv)

  console.log('vpg binary:', vpg)
  console.log('baseline (/usr/bin/true):', baseline)
  console.log('vpg passthrough:        ', passthrough)
  console.log('vpg warm daemon attach: ', warmAttach)
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runVpgLauncherBench()
}
