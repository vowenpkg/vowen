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
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  BALANCER_LAUNCH_MODE,
  buildBalancerLaunch,
  JEV_ROUTING_ENV,
  launchSettingsFiles,
  openCodeLaunchOverlay,
  runBalancerClient,
  selectedJevRoutingMode,
  selectedLaunchMode,
  setJevRoutingMode,
  setLaunchMode,
} from '../../../../../../.vowen/scripts/ai/balancer/launch/index.mts'
import type { BalancerLaunchContext } from '../../../../../../.vowen/scripts/ai/balancer/launch/index.mts'
import {
  sharedClaudeSettingsJsonPath,
  sharedClaudeSettingsLocalJsonPath,
} from '../../../../../../.vowen/scripts/paths/util.mts'

const launchScriptPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ai/balancer/launch/index.mts',
    import.meta.url,
  ),
)

function makeContext(
  tmp: string,
  env: NodeJS.ProcessEnv = {},
): BalancerLaunchContext {
  const repoRoot = path.join(tmp, 'repo')
  const home = path.join(tmp, 'home')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(home, { recursive: true })
  return { repoRoot, home, env }
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value), 'utf8')
}

function createFakeExecutable(filePath: string, body: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `#!/bin/sh\n${body}\n`, 'utf8')
  chmodSync(filePath, 0o755)
}

test('launchSettingsFiles resolves default, custom, and deduplicated settings paths', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-launch-files-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const ctxDefault = makeContext(tmp)
  const defaultFiles = launchSettingsFiles(ctxDefault)
  assert.equal(defaultFiles.length, 9)
  assert.equal(
    defaultFiles[0]?.path,
    path.join(ctxDefault.home, '.claude', 'settings.json'),
  )
  assert.equal(
    defaultFiles[3]?.path,
    path.join(ctxDefault.home, '.config', 'opencode', 'opencode.json'),
  )

  const customClaudeDir = path.join(tmp, 'custom-claude')
  const customXdgDir = path.join(tmp, 'custom-xdg')
  const customOpenCodeDir = path.join(tmp, 'custom-opencode')
  const ctxCustom = makeContext(tmp, {
    CLAUDE_CONFIG_DIR: customClaudeDir,
    XDG_CONFIG_HOME: customXdgDir,
    OPENCODE_CONFIG: 'opencode.json', // duplicates default repoRoot/opencode.json
    OPENCODE_CONFIG_DIR: customOpenCodeDir,
  })
  const customFiles = launchSettingsFiles(ctxCustom)
  assert.equal(
    customFiles[0]?.path,
    path.join(customClaudeDir, 'settings.json'),
  )
  assert.equal(
    customFiles[3]?.path,
    path.join(customXdgDir, 'opencode', 'opencode.json'),
  )
  assert.ok(
    customFiles.some(
      file => file.path === path.join(customOpenCodeDir, 'opencode.json'),
    ),
  )
  assert.ok(
    customFiles.some(
      file => file.path === path.join(customOpenCodeDir, 'opencode.jsonc'),
    ),
  )
  // Deduplication keeps exactly one repoRoot/opencode.json entry
  assert.equal(
    customFiles.filter(
      file => file.path === path.join(ctxCustom.repoRoot, 'opencode.json'),
    ).length,
    1,
  )
})

test('selectedLaunchMode, setLaunchMode, selectedJevRoutingMode, and setJevRoutingMode read and persist modes', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-launch-modes-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  // Defaults to direct / off
  const ctx = makeContext(tmp)
  assert.equal(selectedLaunchMode(ctx), 'direct')
  assert.equal(selectedJevRoutingMode(ctx), 'off')

  // Env overrides when settings files lack values
  assert.equal(
    selectedLaunchMode(makeContext(tmp, { AI_BALANCER_ENABLED: 'true' })),
    'balanced',
  )
  assert.equal(
    selectedJevRoutingMode(makeContext(tmp, { [JEV_ROUTING_ENV]: 'shadow' })),
    'shadow',
  )

  // Settings files override env in precedence order
  writeJson(path.join(ctx.home, '.claude', 'settings.json'), {
    env: { AI_BALANCER_ENABLED: '1', [JEV_ROUTING_ENV]: 'on' },
  })
  writeJson(sharedClaudeSettingsJsonPath(ctx.repoRoot), {
    env: { UNRELATED: 'keep' },
  })
  assert.equal(selectedLaunchMode(ctx), 'balanced')
  assert.equal(selectedJevRoutingMode(ctx), 'on')

  // Local settings file overrides earlier files
  setLaunchMode(ctx, 'direct')
  assert.equal(selectedLaunchMode(ctx), 'direct')
  setLaunchMode(ctx, 'balanced')
  assert.equal(selectedLaunchMode(ctx), 'balanced')

  setJevRoutingMode(ctx, 'shadow')
  assert.equal(selectedJevRoutingMode(ctx), 'shadow')
  setJevRoutingMode(ctx, 'off')
  assert.equal(selectedJevRoutingMode(ctx), 'off')

  const localStored = JSON.parse(
    readFileSync(sharedClaudeSettingsLocalJsonPath(ctx.repoRoot), 'utf8'),
  ) as { env: Record<string, string> }
  assert.equal(localStored.env['AI_BALANCER_ENABLED'], '1')
  assert.equal(localStored.env[JEV_ROUTING_ENV], 'off')
})

test('openCodeLaunchOverlay is re-exported and buildBalancerLaunch handles claude, codex, and opencode', t => {
  assert.equal(typeof openCodeLaunchOverlay, 'function')

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-launch-build-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  // 1. Codex direct + balanced, strips ai-balancer ANTHROPIC_API_KEY
  const ctx = makeContext(tmp, {
    ANTHROPIC_API_KEY: 'ai-balancer',
    KEEP_ME: 'yes',
  })
  const codexDirect = buildBalancerLaunch(ctx, 'codex', 'direct', ['--help'])
  assert.equal(codexDirect.command, 'codex')
  assert.deepEqual(codexDirect.args, ['--help'])
  assert.equal(codexDirect.env[BALANCER_LAUNCH_MODE], 'direct')
  assert.equal(codexDirect.env['AI_BALANCER_ENABLED'], '0')
  assert.equal(codexDirect.env['ANTHROPIC_API_KEY'], undefined)
  assert.equal(codexDirect.env['KEEP_ME'], 'yes')

  const codexBalanced = buildBalancerLaunch(ctx, 'codex', 'balanced', [])
  assert.equal(codexBalanced.command, 'codex')
  assert.equal(codexBalanced.env['AI_BALANCER_API_KEY'], 'ai-balancer')

  // 2. OpenCode with default major (1) and explicit major (2) + settings
  writeJson(path.join(ctx.repoRoot, 'opencode.json'), {
    provider: { custom: {} },
  })
  const ocDefault = buildBalancerLaunch(ctx, 'opencode', 'balanced', ['run'])
  assert.equal(ocDefault.command, 'opencode')
  assert.deepEqual(ocDefault.args, ['run'])
  const oc1Config = JSON.parse(
    ocDefault.env['OPENCODE_CONFIG_CONTENT'] ?? '{}',
  ) as { provider?: Record<string, unknown> }
  assert.ok(oc1Config.provider?.['socket-balancer'])

  const oc2 = buildBalancerLaunch(
    makeContext(tmp, {
      OPENCODE_CONFIG_CONTENT: '// comment\n{"theme":"dark"}',
    }),
    'opencode',
    'direct',
    ['run'],
    { apiKey: 'custom-key', openCodeMajor: 2 },
  )
  assert.equal(oc2.command, 'opencode')
  assert.deepEqual(oc2.args, ['--standalone', 'run'])

  // 3. Claude reserved flags throw
  for (const badArgs of [
    ['--settings', '{}'],
    ['--setting-sources=user'],
    ['--dangerously-skip-permissions'],
    ['--allow-dangerously-skip-permissions=true'],
  ]) {
    assert.throws(
      () => buildBalancerLaunch(ctx, 'claude', 'direct', badArgs),
      /Claude route or permission overrides conflict with this launcher\./,
    )
  }

  // 4. Claude direct vs balanced
  const claudeDirect = buildBalancerLaunch(ctx, 'claude', 'direct', ['chat'])
  assert.equal(claudeDirect.command, 'claude')
  assert.equal(claudeDirect.env['ANTHROPIC_BASE_URL'], undefined)
  const directSettings = JSON.parse(claudeDirect.args[2] ?? '{}') as {
    env: Record<string, string>
  }
  assert.equal(directSettings.env['AI_BALANCER_ENABLED'], '0')

  const claudeBalanced = buildBalancerLaunch(ctx, 'claude', 'balanced', [
    'chat',
  ])
  assert.equal(
    claudeBalanced.env['ANTHROPIC_BASE_URL'],
    'http://localhost:7778',
  )
  assert.equal(claudeBalanced.env['ANTHROPIC_API_KEY'], 'ai-balancer')
  assert.equal(claudeBalanced.env['ANTHROPIC_AUTH_TOKEN'], '')
  assert.equal(claudeBalanced.env['CLAUDE_CODE_OAUTH_TOKEN'], '')
  const balancedSettings = JSON.parse(claudeBalanced.args[2] ?? '{}') as {
    env: Record<string, string>
  }
  assert.equal(
    balancedSettings.env['ANTHROPIC_BASE_URL'],
    'http://localhost:7778',
  )

  // 5. Headless Claude (-p / --print) requires flags and valid permission mode
  assert.throws(
    () => buildBalancerLaunch(ctx, 'claude', 'direct', ['-p']),
    /Headless Claude requires --tools\./,
  )
  assert.throws(
    () =>
      buildBalancerLaunch(ctx, 'claude', 'direct', [
        '--print',
        '--tools',
        'Read',
        '--allowedTools',
        'Read',
        '--disallowedTools',
        'Bash',
        '--permission-mode',
      ]),
    /Headless Claude requires dontAsk, plan, or acceptEdits permission mode\./,
  )
  assert.throws(
    () =>
      buildBalancerLaunch(ctx, 'claude', 'direct', [
        '-p',
        '--tools',
        'Read',
        '--allowedTools',
        'Read',
        '--disallowedTools',
        'Bash',
        '--permission-mode',
        'bypassPermissions',
      ]),
    /Headless Claude requires dontAsk, plan, or acceptEdits permission mode\./,
  )
  const headlessOk = buildBalancerLaunch(ctx, 'claude', 'balanced', [
    '-p',
    '--tools',
    'Read',
    '--allowedTools',
    'Read',
    '--disallowedTools',
    'Bash',
    '--permission-mode',
    'dontAsk',
  ])
  assert.equal(headlessOk.command, 'claude')
})

test('runBalancerClient runs clients, handles exit codes/signals, and prepares opencode v1 catalog', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-launch-run-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const homeMock = mock.method(os, 'homedir', () => path.join(tmp, 'home'))
  t.after(() => homeMock.mock.restore())

  const savedHome = process.env['HOME']
  process.env['HOME'] = path.join(tmp, 'home')
  t.after(() => {
    process.env['HOME'] = savedHome
  })

  const binDir = path.join(tmp, 'bin')
  const fakeClaude = path.join(binDir, 'claude')
  createFakeExecutable(
    fakeClaude,
    `if [ "$1" = "sigint" ]; then kill -INT $$; sleep 1; fi
if [ "$1" = "sigterm" ]; then kill -TERM $$; sleep 1; fi
if [ "$1" = "exit7" ]; then exit 7; fi
exit 0`,
  )

  const ctx = makeContext(tmp, {
    PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
    HOME: path.join(tmp, 'home'),
  })

  let proxyEnsured = 0
  let apiKeyCalled = 0
  assert.equal(
    await runBalancerClient(ctx, 'claude', 'balanced', ['ok'], {
      command: fakeClaude,
      ensureProxy: async () => {
        proxyEnsured += 1
      },
      apiKey: async () => {
        apiKeyCalled += 1
        return 'test-key'
      },
    }),
    0,
  )
  assert.equal(proxyEnsured, 1)
  assert.equal(apiKeyCalled, 1)

  assert.equal(
    await runBalancerClient(ctx, 'claude', 'direct', ['exit7'], {
      command: fakeClaude,
    }),
    7,
  )
  assert.equal(
    await runBalancerClient(ctx, 'claude', 'direct', ['sigint'], {
      command: fakeClaude,
    }),
    130,
  )
  assert.equal(
    await runBalancerClient(ctx, 'claude', 'direct', ['sigterm'], {
      command: fakeClaude,
    }),
    143,
  )

  // OpenCode v1 without explicit command/openCodeMajor probes version and prepares + disposes catalog
  const modelsPath = path.join(tmp, 'models.json')
  writeJson(modelsPath, {
    anthropic: {
      id: 'anthropic',
      name: 'Anthropic',
      models: {
        'claude-sonnet-4-5': {
          id: 'claude-sonnet-4-5',
          name: 'Sonnet 4.5',
        },
      },
    },
  })
  const scratchCapture = path.join(tmp, 'captured-models-path.txt')
  const fakeOpenCode = path.join(binDir, 'opencode')
  createFakeExecutable(
    fakeOpenCode,
    `if [ "$1" = "--version" ]; then echo "opencode v1.2.3"; exit 0; fi
printf '%s' "$OPENCODE_MODELS_PATH" > ${JSON.stringify(scratchCapture)}
exit 0`,
  )

  const ocCtx = makeContext(tmp, {
    PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
    HOME: path.join(tmp, 'home'),
    OPENCODE_MODELS_PATH: modelsPath,
  })
  assert.equal(await runBalancerClient(ocCtx, 'opencode', 'direct', ['run']), 0)
  const usedCatalogPath = readFileSync(scratchCapture, 'utf8')
  assert.ok(usedCatalogPath.length > 0)
  assert.equal(existsSync(usedCatalogPath), false)
})

test('ensureLaunchProxy, signal forwarding, main(), and CLI entrypoint work via registerHooks', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-launch-hooks-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const repoRoot = path.join(tmp, 'repo')
  const home = path.join(tmp, 'home')
  const binDir = path.join(tmp, 'bin')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(home, { recursive: true })
  mkdirSync(binDir, { recursive: true })

  const pathsMock = path.join(tmp, 'paths-mock.mjs')
  const probeMock = path.join(tmp, 'probe-mock.mjs')
  const serviceMock = path.join(tmp, 'service-mock.mjs')
  const routingCliMock = path.join(tmp, 'routing-cli-mock.mjs')
  const scriptOutputMock = path.join(tmp, 'script-output-mock.mjs')
  const timersMock = path.join(tmp, 'timers-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')
  const preloadWithLoggerPath = path.join(tmp, 'preload-logger.mjs')
  const realScriptOutputUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../../../.vowen/scripts/process/script-output.mts',
        import.meta.url,
      ),
    ),
  ).href

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = process.env.VOWEN_TEST_REPO_ROOT\n`,
  )
  writeFileSync(
    probeMock,
    `import { writeFileSync } from 'node:fs'
let calls = 0
export async function probeHealth() {
  calls += 1
  const mode = process.env.VOWEN_PROBE_MODE || 'ok'
  if (mode === 'ok') return true
  if (mode === 'after1') return calls >= 2
  return false
}
export function spawnProxyDetached() {
  if (process.env.VOWEN_SPAWN_LOG) {
    writeFileSync(process.env.VOWEN_SPAWN_LOG, 'spawned', 'utf8')
  }
}
`,
  )
  writeFileSync(
    serviceMock,
    `export function reviveViaService() {
  return process.env.VOWEN_REVIVE === '1'
}
`,
  )
  writeFileSync(
    routingCliMock,
    `export async function runRoutingCommand(action, args, context) {
  return { action, args, context }
}
`,
  )
  writeFileSync(
    scriptOutputMock,
    `import process from 'node:process'
import * as real from ${JSON.stringify(realScriptOutputUrl)}
export const { getScriptArgs, scriptStdio } = real
export function getScriptLogger(options) {
  const base = real.getScriptLogger(options)
  return {
    ...base,
    write(message) {
      return process.stdout.write(message)
    },
  }
}
`,
  )
  writeFileSync(
    timersMock,
    `export async function setTimeout() {}
`,
  )
  const makePreloadSource = (
    withScriptOutput: boolean,
  ) => `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/launch/index.mts')) {
      if (specifier === '../../../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../probe.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(probeMock).href)} }
      }
      if (specifier === '../service/index.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(serviceMock).href)} }
      }
      if (specifier === '../routing/cli.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(routingCliMock).href)} }
      }
      ${
        withScriptOutput
          ? `if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(scriptOutputMock).href)} }
      }`
          : ''
      }
      if (specifier === 'node:timers/promises') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(timersMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`
  writeFileSync(preloadPath, makePreloadSource(false))
  writeFileSync(preloadWithLoggerPath, makePreloadSource(true))

  // 1. ensureLaunchProxy branches + signal forwarding in runBalancerClient
  const spawnLog = path.join(tmp, 'spawn-log.txt')
  const unitRunner = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import process from 'node:process'
import { ensureLaunchProxy, runBalancerClient } from ${JSON.stringify(pathToFileURL(launchScriptPath).href)}

// immediate healthy
process.env.VOWEN_PROBE_MODE = 'ok'
await ensureLaunchProxy()

// fails first, revived via service (no detached spawn)
process.env.VOWEN_PROBE_MODE = 'after1'
process.env.VOWEN_REVIVE = '1'
await ensureLaunchProxy()
assert.equal(existsSync(${JSON.stringify(spawnLog)}), false)

// fails first, revive false -> detached spawn, succeeds on poll
// Note: use fresh child for reset call count; here after1 already >=2, so test via fresh import query or separate spawn.
`,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        VOWEN_TEST_REPO_ROOT: repoRoot,
        VOWEN_SPAWN_LOG: spawnLog,
      },
    },
  )
  assert.equal(unitRunner.status, 0, unitRunner.stderr)

  // Spawn fallback path (fresh module instance so probeHealth call counter starts at 0)
  const spawnPathRunner = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ensureLaunchProxy } from ${JSON.stringify(pathToFileURL(launchScriptPath).href)}
await ensureLaunchProxy()
assert.equal(readFileSync(${JSON.stringify(spawnLog)}, 'utf8'), 'spawned')
`,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        VOWEN_TEST_REPO_ROOT: repoRoot,
        VOWEN_PROBE_MODE: 'after1',
        VOWEN_REVIVE: '0',
        VOWEN_SPAWN_LOG: spawnLog,
      },
    },
  )
  assert.equal(spawnPathRunner.status, 0, spawnPathRunner.stderr)

  // Never starts -> throws after 20 attempts
  const failRunner = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { ensureLaunchProxy } from ${JSON.stringify(pathToFileURL(launchScriptPath).href)}
await assert.rejects(
  () => ensureLaunchProxy(),
  /AI balancer did not start on localhost:7778/,
)
`,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        VOWEN_TEST_REPO_ROOT: repoRoot,
        VOWEN_PROBE_MODE: 'never',
        VOWEN_REVIVE: '1',
      },
    },
  )
  assert.equal(failRunner.status, 0, failRunner.stderr)

  // Signal forwarding in runBalancerClient (SIGINT + SIGTERM) + default ensureProxy
  const fakeSignalForward = path.join(binDir, 'signal-forward')
  createFakeExecutable(
    fakeSignalForward,
    `exec ${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 5000)"`,
  )

  const forwardRunner = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import process from 'node:process'
import { runBalancerClient } from ${JSON.stringify(pathToFileURL(launchScriptPath).href)}
const ctx = { repoRoot: ${JSON.stringify(repoRoot)}, home: ${JSON.stringify(home)}, env: { ...process.env } }
setTimeout(() => process.emit('SIGINT'), 100)
assert.equal(await runBalancerClient(ctx, 'claude', 'balanced', [], { command: ${JSON.stringify(fakeSignalForward)} }), 130)
setTimeout(() => process.emit('SIGTERM'), 100)
assert.equal(await runBalancerClient(ctx, 'claude', 'direct', [], { command: ${JSON.stringify(fakeSignalForward)} }), 143)
`,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        VOWEN_TEST_REPO_ROOT: repoRoot,
        VOWEN_PROBE_MODE: 'ok',
      },
    },
  )
  assert.equal(forwardRunner.status, 0, forwardRunner.stderr)

  // 2. CLI entrypoint tests covering isMainModule + main() + runLaunchControl + runRoutingControl
  const runCli = (
    cliArgs: string[],
    { withLoggerShim = false }: { withLoggerShim?: boolean } = {},
  ) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        withLoggerShim ? preloadWithLoggerPath : preloadPath,
        launchScriptPath,
        ...cliArgs,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: home,
          PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
          VOWEN_TEST_REPO_ROOT: repoRoot,
          VOWEN_PROBE_MODE: 'ok',
        },
      },
    )

  const statusDefault = runCli([], { withLoggerShim: true })
  assert.equal(statusDefault.status, 0, statusDefault.stderr)
  assert.match(statusDefault.stdout, /AI balancer mode: direct/)

  const onRes = runCli(['on'], { withLoggerShim: true })
  assert.equal(onRes.status, 0, onRes.stderr)
  assert.match(onRes.stdout, /AI balancer on/)

  const statusAfterOn = runCli(['status'], { withLoggerShim: true })
  assert.equal(statusAfterOn.status, 0, statusAfterOn.stderr)
  assert.match(statusAfterOn.stdout, /AI balancer mode: balanced/)

  const offRes = runCli(['off'], { withLoggerShim: true })
  assert.equal(offRes.status, 0, offRes.stderr)
  assert.match(offRes.stdout, /AI balancer off/)

  const routingStatus = runCli(['routing', 'status'], { withLoggerShim: true })
  assert.equal(routingStatus.status, 0, routingStatus.stderr)
  assert.match(routingStatus.stdout, /Jev routing mode: off/)

  const routingShadow = runCli(['routing', 'shadow'], { withLoggerShim: true })
  assert.equal(routingShadow.status, 0, routingShadow.stderr)
  assert.match(routingShadow.stdout, /Jev routing shadow/)

  const routingBad = runCli(['routing', 'bogus'], { withLoggerShim: true })
  assert.equal(routingBad.status, 1)
  assert.match(routingBad.stderr, /Unknown routing mode/)

  const modelsRes = runCli(['models'], { withLoggerShim: true })
  assert.equal(modelsRes.status, 0, modelsRes.stderr)
  assert.deepEqual(JSON.parse(modelsRes.stdout), {
    action: 'models',
    args: [],
    context: { repoRoot, mode: 'shadow' },
  })

  const routeRes = runCli(['route', 'task.json'], { withLoggerShim: true })
  assert.equal(routeRes.status, 0, routeRes.stderr)
  assert.deepEqual(JSON.parse(routeRes.stdout), {
    action: 'route',
    args: ['task.json'],
    context: { repoRoot, mode: 'shadow' },
  })

  const badCmd = runCli(['bogus'])
  assert.equal(badCmd.status, 1)
  assert.match(badCmd.stderr, /Unknown ai-balancer command/)

  const badClient = runCli(['run', 'not-a-client'])
  assert.equal(badClient.status, 1)
  assert.match(badClient.stderr, /Unknown ai-balancer command/)

  const perLaunchFlag = runCli(['run', 'claude', '--balanced'])
  assert.equal(perLaunchFlag.status, 1)
  assert.match(perLaunchFlag.stderr, /Per-launch routing is unsupported/)

  const perLaunchDirect = runCli(['run', 'claude', '--direct'])
  assert.equal(perLaunchDirect.status, 1)
  assert.match(perLaunchDirect.stderr, /Per-launch routing is unsupported/)

  const fakeClaudeBin = path.join(binDir, 'claude')
  createFakeExecutable(fakeClaudeBin, `exit 0`)
  const runClaudeRes = runCli(['run', 'claude', 'hello'])
  assert.equal(runClaudeRes.status, 0, runClaudeRes.stderr)
})
