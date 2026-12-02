import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { isWin32 } from './constants/platform.mts'
import { safeProcessEnv } from './env/rewire.mts'
import { spawn } from './process/child-process.mts'

import { withFilteredTlsChildEnv } from './process/tls-child-env.mts'
import { getScriptArgs, getScriptLogger } from './process/script-output.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'
import { REPO_ROOT } from './paths.mts'

export const FUZZ_LANGUAGES = ['js', 'rust', 'go', 'cpp'] as const

export type FuzzLanguage = (typeof FUZZ_LANGUAGES)[number]

export type FuzzLaneScripts = Readonly<Record<string, string>>

export function isFuzzLanguage(value: string): value is FuzzLanguage {
  return FUZZ_LANGUAGES.some(language => language === value)
}

export function discoverFuzzLanes(scripts: FuzzLaneScripts): FuzzLanguage[] {
  return FUZZ_LANGUAGES.filter(language =>
    Object.hasOwn(scripts, `test:fuzz:${language}`),
  )
}

export function selectFuzzLanes(
  available: readonly FuzzLanguage[],
  config: { all?: boolean | undefined; language?: FuzzLanguage | undefined },
): FuzzLanguage[] {
  const opts = { __proto__: null, ...config }
  if (opts.all && opts.language !== undefined) {
    return []
  }
  if (opts.language !== undefined) {
    return available.includes(opts.language) ? [opts.language] : []
  }
  if (opts.all) {
    return [...available]
  }
  return available.length === 1 ? [available[0]!] : []
}

function commandForLanguage(language: FuzzLanguage): string {
  return `test:fuzz:${language}`
}

async function packageScripts(): Promise<FuzzLaneScripts> {
  const content = await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8')
  const manifest = JSON.parse(content) as {
    scripts?: Record<string, string> | undefined
  }
  return manifest.scripts ?? {}
}

async function runScript(
  name: string,
  args: readonly string[],
): Promise<number> {
  const childArgs = ['run', name]
  if (args.length > 0) {
    childArgs.push(...args)
  }
  const result = await withFilteredTlsChildEnv(env =>
    spawn('pnpm', childArgs, {
      cwd: REPO_ROOT,
      env,
      shell: isWin32(),
      stdio: 'inherit',
      throws: false,
    }),
  )
  return result.code ?? 1
}

function parseLaneArguments(argv: string[]): {
  all: boolean
  args: string[]
  language: FuzzLanguage | undefined
  runLanguage: FuzzLanguage | undefined
} {
  const parsed = parseArgs({
    args: argv,
    options: {
      all: { type: 'boolean' },
      lane: { type: 'string' },
      'run-lane': { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  })
  const laneValue = parsed.values['lane']
  const language =
    typeof laneValue === 'string' && isFuzzLanguage(laneValue)
      ? laneValue
      : undefined
  if (laneValue !== undefined && language === undefined) {
    throw new Error(`Unknown fuzz lane: ${String(laneValue)}.`)
  }
  const runLaneValue = parsed.values['run-lane']
  const runLanguage =
    typeof runLaneValue === 'string' && isFuzzLanguage(runLaneValue)
      ? runLaneValue
      : undefined
  if (runLaneValue !== undefined && runLanguage === undefined) {
    throw new Error(`Unknown fuzz lane: ${String(runLaneValue)}.`)
  }
  return {
    all: parsed.values['all'] === true,
    args: parsed.positionals,
    language,
    runLanguage,
  }
}

export function rustFuzzTargets(manifest: string): string[] {
  const sections = manifest.split(/(?=^\[\[bin\]\]\s*$)/mu)
  const targets: string[] = []
  for (let i = 0, { length } = sections; i < length; i += 1) {
    const section = sections[i]!
    if (!/^\[\[bin\]\]\s*$/mu.test(section.split(/\r?\n/u, 1)[0] ?? '')) {
      continue
    }
    const name = section.match(/^name\s*=\s*["'](?<name>[^"']+)["']\s*$/mu)
      ?.groups?.['name']
    if (name && !targets.includes(name)) {
      targets.push(name)
    }
  }
  return targets
}

async function rustHost(toolchain: string): Promise<string> {
  const result = await withFilteredTlsChildEnv(env =>
    spawn('rustup', ['run', toolchain, 'rustc', '-vV'], {
      cwd: REPO_ROOT,
      env,
      stdio: 'pipe',
      stdioString: true,
      throws: false,
    }),
  )
  if (result.code !== 0) {
    throw new Error(
      `Rust fuzz toolchain ${toolchain} is not ready. Where: rustc -vV. Saw exit ${result.code}; wanted an installed nightly compiler. Fix: install the toolchain and retry.`,
    )
  }
  const host = String(result.stdout ?? '')
    .split(/\r?\n/u)
    .find(line => line.startsWith('host: '))
    ?.slice('host: '.length)
  if (!host) {
    throw new Error('Rust fuzz compiler did not report its host target.')
  }
  return host
}

interface RustFuzzSetup {
  readonly dictionary: string
  readonly targetTriple: string
  readonly targets: readonly string[]
  readonly toolchain: string
}

interface RustFuzzRequest {
  readonly duration: number
  readonly input: string | undefined
  readonly targets: readonly string[]
}

async function loadRustFuzzSetup(): Promise<RustFuzzSetup> {
  const environment = safeProcessEnv() ?? {}
  const toolchain = environment['FUZZ_TOOLCHAIN'] ?? 'nightly'
  const targetTriple =
    environment['FUZZ_TARGET_TRIPLE'] ?? (await rustHost(toolchain))
  const manifestPath = path.join(REPO_ROOT, 'fuzz', 'Cargo.toml')
  const manifest = await readFile(manifestPath, 'utf8')
  const targets = rustFuzzTargets(manifest)
  if (targets.length === 0) {
    throw new Error(
      `No Rust fuzz targets found in ${manifestPath}. Where: cargo-fuzz manifest. Saw no [[bin]] entries; wanted at least one target. Fix: add a fuzz target and retry.`,
    )
  }
  return {
    dictionary: path.join(REPO_ROOT, 'fuzz', 'tokens.dict'),
    targetTriple,
    targets,
    toolchain,
  }
}

function selectRustFuzzTargets(
  requestedTarget: string | undefined,
  availableTargets: readonly string[],
): string[] {
  if (requestedTarget === undefined || requestedTarget === 'all') {
    return [...availableTargets]
  }
  if (availableTargets.includes(requestedTarget)) {
    return [requestedTarget]
  }
  throw new Error(
    `Unknown Rust fuzz target ${requestedTarget}. Where: ${path.join(REPO_ROOT, 'fuzz', 'Cargo.toml')}. Saw a target outside the manifest; wanted one of ${availableTargets.join(', ')}.`,
  )
}

async function parseRustFuzzRequest(
  argv: string[],
  availableTargets: readonly string[],
): Promise<RustFuzzRequest> {
  const [targetArg, durationArg, inputArg, ...extraArgs] = argv
  const replay = targetArg === 'replay'
  const requestedTarget = replay ? durationArg : targetArg
  const input = replay ? inputArg : undefined
  if (replay && (!input || extraArgs.length > 0)) {
    throw new Error('Usage: pnpm run test:fuzz:rust replay <target> <input>')
  }
  if (!replay && extraArgs.length > 0) {
    throw new Error(
      'Rust fuzz accepts one target and an optional duration. Use a saved input with the replay command.',
    )
  }
  const targets = selectRustFuzzTargets(requestedTarget, availableTargets)
  let duration = 600
  if (!replay && durationArg !== undefined) {
    duration = Number(durationArg)
    if (!Number.isInteger(duration) || duration <= 0 || inputArg) {
      throw new Error(
        'Rust fuzz duration must be a positive integer number of seconds.',
      )
    }
  }
  if (replay) {
    try {
      await access(path.resolve(REPO_ROOT, input!))
    } catch {
      throw new Error(
        `Fuzz replay input is missing. Where: ${path.resolve(REPO_ROOT, input!)}. Saw no readable input; wanted a saved crash artifact. Fix: restore the artifact path and retry.`,
      )
    }
  }
  return { duration, input, targets }
}

function rustFuzzArguments(
  setup: RustFuzzSetup,
  request: RustFuzzRequest,
): string[] {
  const args = [
    request.input ? '-runs=1' : `-max_total_time=${request.duration}`,
    `-dict=${setup.dictionary}`,
    '-print_final_stats=1',
    '-timeout=10',
    '-rss_limit_mb=2048',
  ]
  if (request.input) {
    args.push(request.input)
  }
  return args
}

async function runRustFuzzTarget(
  setup: RustFuzzSetup,
  target: string,
  request: RustFuzzRequest,
): Promise<number> {
  const result = await withFilteredTlsChildEnv(env =>
    spawn(
      'rustup',
      [
        'run',
        setup.toolchain,
        'cargo',
        'fuzz',
        'run',
        '--target',
        setup.targetTriple,
        target,
        '--',
        ...rustFuzzArguments(setup, request),
      ],
      {
        cwd: REPO_ROOT,
        env: { ...env, RUSTUP_TOOLCHAIN: setup.toolchain },
        stdio: 'inherit',
        throws: false,
      },
    ),
  )
  return result.code ?? 1
}

async function runRustFuzz(argv: string[]): Promise<number> {
  const setup = await loadRustFuzzSetup()
  const request = await parseRustFuzzRequest(argv, setup.targets)
  for (const target of request.targets) {
    const exitCode = await runRustFuzzTarget(setup, target, request)
    if (exitCode !== 0) {
      return exitCode
    }
  }
  return 0
}

export async function main(): Promise<number> {
  const { all, args, language, runLanguage } =
    parseLaneArguments(getScriptArgs())
  if (runLanguage === 'rust') {
    return await runRustFuzz(args)
  }
  if (language === undefined && args[0] === 'rust') {
    return await runRustFuzz(args.slice(1))
  }
  const scripts = await packageScripts()
  const available = discoverFuzzLanes(scripts)
  const selected = selectFuzzLanes(available, { all, language })
  if (selected.length === 0) {
    const requested = language
      ? commandForLanguage(language)
      : 'test:fuzz:<language>'
    throw new Error(
      `No fuzz lane selected. Where: ${REPO_ROOT}/package.json. Saw ${requested} was unavailable or ambiguous; wanted a configured language lane. Fix: add a test:fuzz:<language> script, select --lane <language>, or pass --all.`,
    )
  }
  const logger = getScriptLogger()
  for (const lane of selected) {
    const command = commandForLanguage(lane)
    logger.log(`fuzz: ${command}`)
    const exitCode = await runScript(command, args)
    if (exitCode !== 0) {
      return exitCode
    }
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'dispatches fuzz runs to configured language-specific lanes',
  help: `Usage: pnpm run test:fuzz [--lane js|rust|go|cpp] [--all]
       pnpm run test:fuzz rust [target|all] [seconds]
       pnpm run test:fuzz:rust replay <target> <input>

With one configured language lane, test:fuzz selects it. Repositories with
multiple lanes must select --lane <language> or --all; --all runs lanes one at a time.
The Rust lane defaults to nightly and a 600 second budget per target.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
