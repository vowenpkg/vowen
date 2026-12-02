import assert from 'node:assert/strict'
import type * as nodeFs from 'node:fs'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type * as VowenGuardsModule from '../../../../../.vowen/scripts/gen/harness-adapters/vowen-guards.mts'
import { getDefaultLogger } from '../../../../../.vowen/scripts/logger/default.mts'

const REAL_TMPDIR = os.tmpdir()

const SCRIPT_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/gen/harness-adapters/vowen-guards.mts',
      import.meta.url,
    ),
  ),
).href
const REAL_SAFE_FS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../../.vowen/scripts/fs/safe.mts', import.meta.url),
  ),
).href
const REAL_CHILD_PROCESS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/process/child-process.mts',
      import.meta.url,
    ),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(REAL_TMPDIR, 'vowen-guards-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const fsMockPath = path.join(harnessDir, 'fs-mock.mjs')
writeFileSync(
  fsMockPath,
  `import * as realFs from 'node:fs'
export * from 'node:fs'
let existsOverride = undefined
let readFileOverride = undefined
export function __setFsOverrides(overrides = {}) {
  existsOverride = overrides.existsSync
  readFileOverride = overrides.readFileSync
}
export function __resetFsOverrides() {
  existsOverride = undefined
  readFileOverride = undefined
}
export function existsSync(target) {
  if (existsOverride) {
    return existsOverride(target, realFs.existsSync)
  }
  return realFs.existsSync(target)
}
export function readFileSync(target, options) {
  if (readFileOverride) {
    return readFileOverride(target, options, realFs.readFileSync)
  }
  return realFs.readFileSync(target, options)
}
`,
)

const safeFsMockPath = path.join(harnessDir, 'safe-fs-mock.mjs')
writeFileSync(
  safeFsMockPath,
  `export * from ${JSON.stringify(REAL_SAFE_FS_URL)}
import { safeDeleteSync as realSafeDeleteSync } from ${JSON.stringify(REAL_SAFE_FS_URL)}
let safeDeleteOverride = undefined
export function __setSafeDeleteOverride(fn) {
  safeDeleteOverride = fn
}
export function safeDeleteSync(target, options) {
  if (safeDeleteOverride) {
    return safeDeleteOverride(target, options, realSafeDeleteSync)
  }
  return realSafeDeleteSync(target, options)
}
`,
)

const childProcessMockPath = path.join(harnessDir, 'child-process-mock.mjs')
writeFileSync(
  childProcessMockPath,
  `export * from ${JSON.stringify(REAL_CHILD_PROCESS_URL)}
import { spawnSync as realSpawnSync } from ${JSON.stringify(REAL_CHILD_PROCESS_URL)}
let spawnSyncOverride = undefined
export function __setSpawnSyncOverride(fn) {
  spawnSyncOverride = fn
}
export function spawnSync(command, args, options) {
  if (spawnSyncOverride) {
    return spawnSyncOverride(command, args, options, realSpawnSync)
  }
  return realSpawnSync(command, args, options)
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: pathToFileURL(fsMockPath).href }
      }
      if (specifier === '../../fs/safe.mts') {
        return { shortCircuit: true, url: pathToFileURL(safeFsMockPath).href }
      }
      if (specifier === '../../process/child-process.mts') {
        return {
          shortCircuit: true,
          url: pathToFileURL(childProcessMockPath).href,
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const guards = (await import(SCRIPT_URL)) as typeof VowenGuardsModule
const fsMock = (await import(pathToFileURL(fsMockPath).href)) as {
  __resetFsOverrides: () => void
  __setFsOverrides: (overrides: {
    existsSync?: (
      target: Parameters<typeof nodeFs.existsSync>[0],
      real: typeof nodeFs.existsSync,
    ) => boolean
    readFileSync?: (
      target: Parameters<typeof nodeFs.readFileSync>[0],
      options: Parameters<typeof nodeFs.readFileSync>[1],
      real: typeof nodeFs.readFileSync,
    ) => unknown
  }) => void
}
const safeFsMock = (await import(pathToFileURL(safeFsMockPath).href)) as {
  __setSafeDeleteOverride: (
    fn:
      | ((
          target: string,
          options: unknown,
          real: (target: string, options?: unknown) => void,
        ) => void)
      | undefined,
  ) => void
}
const cpMock = (await import(pathToFileURL(childProcessMockPath).href)) as {
  __setSpawnSyncOverride: (
    fn:
      | ((
          command: string,
          args: readonly string[],
          options: Record<string, unknown>,
          real: (...args: unknown[]) => unknown,
        ) => unknown)
      | undefined,
  ) => void
}

const logger = getDefaultLogger()
const OPENCODE_TOOL_ERROR_KEY = Symbol.for('opencode.plugin.v2.effect')

function makeTempDir(t: test.TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(REAL_TMPDIR, 'vowen-guards-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setupMockCheckout(
  t: test.TestContext,
  opts: { withDispatcher?: boolean; withBundle?: boolean } = {},
): {
  root: string
  dispatcher: string
  bundle: string
  providerCalls: unknown[]
  modelConfigs: unknown[]
  catalogCallbacks: unknown[]
  disposeCalls: number[]
} {
  const root = makeTempDir(t)
  const tmpRoot = path.join(root, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  t.mock.method(os, 'tmpdir', () => tmpRoot)

  mkdirSync(path.join(root, '.git'), { recursive: true })
  const hooksDir = path.join(root, '.claude', 'hooks', 'vowen')
  const distDir = path.join(hooksDir, '_dist')
  mkdirSync(distDir, { recursive: true })
  const dispatcher = path.join(hooksDir, 'index.cjs')
  const bundle = path.join(distDir, 'vowen-pack.generated.cjs')

  if (opts.withDispatcher !== false) {
    writeFileSync(dispatcher, '// fake dispatcher\n')
  }
  if (opts.withBundle !== false) {
    writeFileSync(bundle, '// vowen-dispatch-single-hook-v1\n')
  }

  const providerCalls: unknown[] = []
  const modelConfigs: unknown[] = []
  const catalogCallbacks: unknown[] = []
  const disposeCalls: number[] = []

  const balancerDir = path.join(root, '.vowen', 'scripts', 'ai', 'balancer')
  const opencodeDir = path.join(balancerDir, 'opencode')
  mkdirSync(opencodeDir, { recursive: true })
  writeFileSync(
    path.join(balancerDir, 'provider-policy.mts'),
    `globalThis.__vowenTestProviderCalls ??= []
export function assertProviderAllowed(ref) {
  globalThis.__vowenTestProviderCalls.push(ref)
}
`,
  )
  writeFileSync(
    path.join(opencodeDir, 'models.mts'),
    `globalThis.__vowenTestModelConfigs ??= []
export function filterOpenCodeV1Models(config, settings) {
  globalThis.__vowenTestModelConfigs.push({ config, settings })
}
`,
  )
  writeFileSync(
    path.join(opencodeDir, 'catalog.mts'),
    `globalThis.__vowenTestCatalogCalls ??= []
export async function registerOpenCodeCatalogPolicy(catalog) {
  globalThis.__vowenTestCatalogCalls.push(catalog)
  const reg = await catalog.transform(() => {})
  return reg.dispose
}
`,
  )
  Reflect.set(globalThis, '__vowenTestProviderCalls', providerCalls)
  Reflect.set(globalThis, '__vowenTestModelConfigs', modelConfigs)
  Reflect.set(globalThis, '__vowenTestCatalogCalls', catalogCallbacks)
  t.after(() => {
    Reflect.deleteProperty(globalThis, '__vowenTestProviderCalls')
    Reflect.deleteProperty(globalThis, '__vowenTestModelConfigs')
    Reflect.deleteProperty(globalThis, '__vowenTestCatalogCalls')
    fsMock.__resetFsOverrides()
    safeFsMock.__setSafeDeleteOverride(undefined)
    cpMock.__setSpawnSyncOverride(undefined)
  })

  // Redirect findCheckoutRoot(import.meta.dirname) to the temp checkout root.
  const guardsDir = path.dirname(fileURLToPath(SCRIPT_URL))
  const realDirname = path.dirname
  t.mock.method(path, 'dirname', (p: string) => {
    if (p === guardsDir) {
      return root
    }
    return realDirname(p)
  })
  fsMock.__setFsOverrides({
    existsSync(target, real) {
      if (target === path.join(guardsDir, '.git')) {
        return false
      }
      return real(target)
    },
  })

  return {
    root,
    dispatcher,
    bundle,
    providerCalls,
    modelConfigs,
    catalogCallbacks,
    disposeCalls,
  }
}

test('unclassifiedToolId, warnUnclassifiedTool, and selfSourcePath', t => {
  const errors: string[] = []
  t.mock.method(logger, 'error', (msg: unknown) => {
    errors.push(String(msg))
    return logger
  })

  assert.equal(guards.unclassifiedToolId('bash'), undefined)
  assert.equal(guards.unclassifiedToolId('list'), undefined)
  assert.equal(guards.unclassifiedToolId('vowen-mcp_ping'), undefined)
  assert.equal(
    guards.unclassifiedToolId('custom_unknown_tool'),
    'custom_unknown_tool',
  )

  guards.warnUnclassifiedTool('bash')
  assert.equal(errors.length, 0)

  guards.warnUnclassifiedTool('unclassified_once_tool')
  assert.equal(errors.length, 1)
  assert.match(errors[0]!, /unclassified_once_tool/)
  assert.match(errors[0]!, /vowen-guards\.mts/)

  // Second warning for same tool is suppressed.
  guards.warnUnclassifiedTool('unclassified_once_tool')
  assert.equal(errors.length, 1)

  // When no .git exists up to filesystem root, selfSourcePath falls back to full path.
  t.after(() => fsMock.__resetFsOverrides())
  fsMock.__setFsOverrides({
    existsSync(target, real) {
      if (typeof target === 'string' && target.endsWith(`${path.sep}.git`)) {
        return false
      }
      return real(target)
    },
  })
  guards.warnUnclassifiedTool('unclassified_no_git_tool')
  assert.equal(errors.length, 2)
  assert.match(errors[1]!, /unclassified_no_git_tool/)
})

test('recordTypedPromptForTest and consumeMissingDispatcherBypass', () => {
  assert.equal(
    guards.consumeMissingDispatcherBypass('missing-dispatcher-no-grant'),
    false,
  )

  // Empty session or blank prompt is ignored.
  guards.recordTypedPromptForTest('', 'Allow missing-vowen-dispatcher bypass')
  assert.equal(guards.consumeMissingDispatcherBypass(''), false)
  guards.recordTypedPromptForTest('blank-prompt-session', '   \n\t  ')
  assert.equal(
    guards.consumeMissingDispatcherBypass('blank-prompt-session'),
    false,
  )

  // Only the last 8 prompts are retained.
  const limitSession = 'prompt-limit-session'
  guards.recordTypedPromptForTest(
    limitSession,
    'Allow missing-vowen-dispatcher bypass',
  )
  for (let i = 0; i < 8; i += 1) {
    guards.recordTypedPromptForTest(limitSession, `ordinary-${i}`)
  }
  assert.equal(guards.consumeMissingDispatcherBypass(limitSession), false)

  // Consumes the phrase once and leaves other recent prompts intact.
  const oneShotSession = 'missing-dispatcher-one-shot'
  guards.recordTypedPromptForTest(oneShotSession, 'ordinary request')
  guards.recordTypedPromptForTest(
    oneShotSession,
    'Allow missing-vowen-dispatcher bypass',
  )
  guards.recordTypedPromptForTest(
    oneShotSession,
    'Allow missing-vowen-dispatcher bypass',
  )
  assert.equal(guards.consumeMissingDispatcherBypass(oneShotSession), true)
  assert.equal(guards.consumeMissingDispatcherBypass(oneShotSession), true)
  assert.equal(guards.consumeMissingDispatcherBypass(oneShotSession), false)
})

test('runDispatcher executes real node child processes and handles protocol, errors, signals, and crashes', t => {
  const dir = makeTempDir(t)
  const dispatcher = path.join(dir, 'dispatcher.cjs')
  writeFileSync(
    dispatcher,
    `const fs = require('node:fs')
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
if (input.mode === 'allow') {
  process.stdout.write('ok-out')
  process.exit(0)
}
if (input.mode === 'block-protocol') {
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: 'Run \`Allow test bypass\` now',
    presentation: { kind: 'bypass', phrases: ['Allow test bypass'] },
  }))
  process.exit(2)
}
if (input.mode === 'exit3') {
  process.stderr.write('err-exit3')
  process.exit(3)
}
`,
  )

  // Real subprocess: status 0 with stdout and onlyHook + authorization_harness.
  const ok = guards.runDispatcher(
    dispatcher,
    'PreToolUse',
    { mode: 'allow', authorization_harness: 'opencode' },
    { onlyHook: 'custom-hook' },
  )
  assert.deepEqual(ok, { blocked: false, text: 'ok-out' })

  // Real subprocess: status 2 with structured bypass protocol.
  const blocked = guards.runDispatcher(dispatcher, 'PreToolUse', {
    mode: 'block-protocol',
  })
  assert.equal(blocked.blocked, true)
  assert.match(
    blocked.text,
    /\[Allow test bypass\]\(x-vowen-security--vowen:\/\/copy\?text=/,
  )

  // Real subprocess: non-0/non-2 status.
  const exit3 = guards.runDispatcher(dispatcher, 'PreToolUse', {
    mode: 'exit3',
  })
  assert.deepEqual(exit3, { blocked: true, text: 'err-exit3' })

  // Test nodeBinary() fallback when execPath basename is not node/node.exe, plus mocked spawnSync branches.
  t.after(() => cpMock.__setSpawnSyncOverride(undefined))
  t.mock.method(path, 'basename', () => 'custom-bin')

  cpMock.__setSpawnSyncOverride((_cmd, args, options) => {
    assert.equal(_cmd, 'node')
    assert.deepEqual(args, [dispatcher, 'PostToolUse'])
    assert.equal(
      (options.env as Record<string, string>)['VOWEN_AUTHORIZATION_HARNESS'],
      undefined,
    )
    return {
      error: new Error('ENOENT'),
      signal: null,
      status: null,
      stdout: '',
      stderr: '',
    }
  })
  assert.deepEqual(guards.runDispatcher(dispatcher, 'PostToolUse', {}), {
    blocked: true,
    text: 'Vowen guard evaluation failed. Run pnpm run doctor.',
  })

  cpMock.__setSpawnSyncOverride(() => ({
    error: undefined,
    signal: 'SIGTERM',
    status: null,
    stdout: 'partial-out',
    stderr: '',
  }))
  assert.deepEqual(guards.runDispatcher(dispatcher, 'PostToolUse', {}), {
    blocked: true,
    text: 'partial-out',
  })

  cpMock.__setSpawnSyncOverride(() => ({
    error: undefined,
    signal: null,
    status: 5,
    stdout: '',
    stderr: '',
  }))
  assert.deepEqual(guards.runDispatcher(dispatcher, 'PostToolUse', {}), {
    blocked: true,
    text: 'Vowen guard evaluation exited 5. Run pnpm run doctor.',
  })

  cpMock.__setSpawnSyncOverride(() => {
    throw new Error('spawn crash')
  })
  assert.deepEqual(guards.runDispatcher(dispatcher, 'PostToolUse', {}), {
    blocked: true,
    text: 'Vowen guard evaluation crashed. Run pnpm run doctor.',
  })
})

test('readOutputStyle and keepProseFindings handle frontmatter, missing/unreadable files, and blocks', t => {
  const root = makeTempDir(t)
  const stylesDir = path.join(root, '.claude', 'output-styles')
  mkdirSync(stylesDir, { recursive: true })

  assert.equal(guards.readOutputStyle(root, 'missing'), '')

  writeFileSync(
    path.join(stylesDir, 'frontmatter.md'),
    '---\nname: test\n---\n\n  Style Body  \n',
  )
  assert.equal(guards.readOutputStyle(root, 'frontmatter'), 'Style Body')

  writeFileSync(path.join(stylesDir, 'plain.md'), '  Plain Style  \n')
  assert.equal(guards.readOutputStyle(root, 'plain'), 'Plain Style')

  // Directory at style path existsSync=true and readFileSync throws EISDIR.
  mkdirSync(path.join(stylesDir, 'unreadable.md'))
  assert.equal(guards.readOutputStyle(root, 'unreadable'), '')

  const proseInput = [
    'other-hook: ignored',
    'anti-prose-guard: line 1',
    '  indented detail',
    '',
    'non-prose-line: stops block',
    'reply-prose-nudge: line 2',
    '  more detail',
  ].join('\n')
  assert.equal(
    guards.keepProseFindings(proseInput),
    [
      'anti-prose-guard: line 1',
      '  indented detail',
      '',
      'reply-prose-nudge: line 2',
      '  more detail',
    ].join('\n'),
  )
})

test('reviewAssistantProse handles blank text, bundle states, hook statuses, and cleanup errors', t => {
  const dir = makeTempDir(t)
  const tmpRoot = path.join(dir, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  t.mock.method(os, 'tmpdir', () => tmpRoot)

  const warnings: string[] = []
  t.mock.method(logger, 'warn', (msg: unknown) => {
    warnings.push(String(msg))
    return logger
  })
  t.after(() => {
    cpMock.__setSpawnSyncOverride(undefined)
    safeFsMock.__setSafeDeleteOverride(undefined)
  })

  const hooksDir = path.join(dir, '.claude', 'hooks', 'vowen')
  const distDir = path.join(hooksDir, '_dist')
  mkdirSync(distDir, { recursive: true })
  const dispatcher = path.join(hooksDir, 'index.cjs')
  const bundle = path.join(distDir, 'vowen-pack.generated.cjs')

  // Blank text or missing dispatcher.
  assert.equal(guards.reviewAssistantProse(dispatcher, dir, '   '), '')
  assert.equal(guards.reviewAssistantProse(dispatcher, dir, 'hello'), '')

  writeFileSync(dispatcher, '// dispatcher\n')

  // Bundle missing -> outer catch logs warn.
  assert.equal(guards.reviewAssistantProse(dispatcher, dir, 'hello'), '')
  assert.match(warnings.at(-1)!, /prose review failed/)

  // Bundle lacks marker -> warns and returns ''.
  writeFileSync(bundle, '// old bundle\n')
  assert.equal(guards.reviewAssistantProse(dispatcher, dir, 'hello'), '')
  assert.match(warnings.at(-1)!, /prose review unavailable/)

  // Valid bundle with mixed hook statuses and cleanup error in finally.
  writeFileSync(bundle, '// vowen-dispatch-single-hook-v1\n')
  cpMock.__setSpawnSyncOverride((_cmd, args) => {
    const hook = args[2]
    if (hook === 'anti-prose-guard') {
      return { status: 0, stdout: 'finding 0', stderr: '' }
    }
    if (hook === 'convo-prose-nudge') {
      return { status: 2, stdout: '', stderr: 'finding 2' }
    }
    if (hook === 'outbound-voice-nudge') {
      return { status: 0, stdout: '', stderr: '' }
    }
    if (hook === 'reply-prose-nudge') {
      return { status: 3, stdout: 'ignored', stderr: '' }
    }
    return { status: 1, stdout: '', stderr: '' }
  })
  safeFsMock.__setSafeDeleteOverride(() => {
    throw new Error('cleanup failed')
  })

  const result = guards.reviewAssistantProse(dispatcher, dir, 'hello world')
  assert.equal(
    result,
    '[anti-prose-guard] finding 0\n[convo-prose-nudge] finding 2',
  )
  assert.ok(
    warnings.some(w => w.includes('prose hook self-narration-nudge failed')),
  )
  assert.ok(warnings.some(w => w.includes('prose transcript cleanup failed')))
})

test('dispatchTool handles unguarded, unclassified, missing dispatcher, bypass, and Pre/PostToolUse dispatch', async t => {
  const dir = makeTempDir(t)
  const tmpRoot = path.join(dir, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  t.mock.method(os, 'tmpdir', () => tmpRoot)

  const warnings: string[] = []
  const errors: string[] = []
  t.mock.method(logger, 'warn', (msg: unknown) => {
    warnings.push(String(msg))
    return logger
  })
  t.mock.method(logger, 'error', (msg: unknown) => {
    errors.push(String(msg))
    return logger
  })
  t.after(() => {
    cpMock.__setSpawnSyncOverride(undefined)
    Reflect.deleteProperty(globalThis, OPENCODE_TOOL_ERROR_KEY)
  })

  const dispatcher = path.join(dir, 'index.cjs')

  // Unguarded tool exits immediately.
  await guards.dispatchTool(dir, dispatcher, 'PreToolUse', 'list', {})

  // Unclassified tool: PostToolUse warns & returns; PreToolUse throws standard Error.
  await guards.dispatchTool(
    dir,
    dispatcher,
    'PostToolUse',
    'unknown_dispatch_tool',
    {},
  )
  assert.equal(errors.length, 1)

  await assert.rejects(
    guards.dispatchTool(
      dir,
      dispatcher,
      'PreToolUse',
      'unknown_dispatch_tool',
      {},
    ),
    /do not classify the OpenCode tool/,
  )

  // Missing dispatcher: PostToolUse returns; PreToolUse throws unless bypass granted.
  await guards.dispatchTool(dir, dispatcher, 'PostToolUse', 'bash', {
    command: 'ls',
  })
  await assert.rejects(
    guards.dispatchTool(dir, dispatcher, 'PreToolUse', 'bash', {
      command: 'ls',
    }),
    /dispatcher is missing/,
  )

  guards.recordTypedPromptForTest(
    'bypass-session',
    'Allow missing-vowen-dispatcher bypass',
  )
  await guards.dispatchTool(
    dir,
    dispatcher,
    'PreToolUse',
    'bash',
    { command: 'ls' },
    { sessionID: 'bypass-session' },
  )

  // Existing dispatcher with synthetic transcript + custom OpenCode Tool.Error constructor.
  writeFileSync(dispatcher, '// dispatcher\n')
  class CustomToolError extends Error {
    constructor(opts: { message: string }) {
      super(opts.message)
    }
  }
  Reflect.set(globalThis, OPENCODE_TOOL_ERROR_KEY, {
    Tool: { Error: CustomToolError },
  })

  guards.recordTypedPromptForTest('active-session', 'please proceed')
  let lastPayload: Record<string, unknown> | undefined
  cpMock.__setSpawnSyncOverride((_cmd, _args, options) => {
    lastPayload = JSON.parse(String(options.input))
    return { status: 2, stdout: '', stderr: 'blocked by policy' }
  })

  await assert.rejects(
    guards.dispatchTool(dir, dispatcher, 'PreToolUse', 'bash', null, {
      agent: 'agent-1',
      messageID: 'm1',
      sessionID: 'active-session',
      toolCallID: 't1',
    }),
    err =>
      err instanceof CustomToolError && err.message === 'blocked by policy',
  )
  assert.equal(typeof lastPayload?.['transcript_path'], 'string')
  assert.deepEqual(lastPayload?.['tool_input'], {})

  // Non-blocked PreToolUse with text logs warning.
  cpMock.__setSpawnSyncOverride(() => ({
    status: 0,
    stdout: 'soft advisory',
    stderr: '',
  }))
  await guards.dispatchTool(
    dir,
    dispatcher,
    'PreToolUse',
    'read',
    { path: 'a.txt' },
    { status: 'completed', result: 'ok' },
  )
  assert.ok(warnings.includes('soft advisory'))

  // PostToolUse with status='error' passes details.error and logs even if status=2.
  cpMock.__setSpawnSyncOverride((_cmd, _args, options) => {
    lastPayload = JSON.parse(String(options.input))
    return { status: 2, stdout: '', stderr: 'post-warning' }
  })
  await guards.dispatchTool(
    dir,
    dispatcher,
    'PostToolUse',
    'read',
    { path: 'a.txt' },
    { status: 'error', error: 'boom' },
  )
  assert.equal(lastPayload?.['tool_response'], 'boom')
  assert.ok(warnings.includes('post-warning'))
})

test('VowenGuards.server covers missing git root and all OpenCode server bridge hooks', async t => {
  // Missing git root throws.
  t.after(() => fsMock.__resetFsOverrides())
  fsMock.__setFsOverrides({
    existsSync(target, real) {
      if (typeof target === 'string' && target.endsWith(`${path.sep}.git`)) {
        return false
      }
      return real(target)
    },
  })
  await assert.rejects(
    guards.VowenGuards.server(),
    /Vowen guards require a Git checkout/,
  )
  fsMock.__resetFsOverrides()

  // Setup temp checkout root.
  const ctx = setupMockCheckout(t)
  const stylesDir = path.join(ctx.root, '.claude', 'output-styles')
  mkdirSync(stylesDir, { recursive: true })
  writeFileSync(path.join(stylesDir, 'custom.md'), 'Custom Output Style')

  const infos: string[] = []
  const warnings: string[] = []
  t.mock.method(logger, 'info', (msg: unknown) => {
    infos.push(String(msg))
    return logger
  })
  let throwNextWarn = false
  t.mock.method(logger, 'warn', (msg: unknown) => {
    if (throwNextWarn) {
      throwNextWarn = false
      throw new Error('warn failure')
    }
    warnings.push(String(msg))
    return logger
  })

  cpMock.__setSpawnSyncOverride((_cmd, args) => {
    const event = args[1]
    if (event === 'SessionStart') {
      return { status: 0, stdout: 'session started banner', stderr: '' }
    }
    if (event === 'UserPromptSubmit') {
      return { status: 0, stdout: 'prompt warning', stderr: '' }
    }
    if (event === 'Stop') {
      return { status: 0, stdout: 'prose warning', stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  })

  const server = await guards.VowenGuards.server()
  assert.ok(infos.includes('session started banner'))

  await server.config({ provider: {} })
  assert.equal(ctx.modelConfigs.length, 1)

  await server['tool.execute.before'](
    { tool: 'bash', id: 'c1', sessionID: 's1' },
    { args: { command: 'echo hi' } },
  )
  await server['chat.params']({ model: { id: 'm1', providerID: 'p1' } })
  assert.deepEqual(ctx.providerCalls, ['m1', 'p1'])

  await server['chat.message'](
    { sessionID: 's1' },
    { parts: [{ type: 'text', text: 'hello' }] },
  )
  assert.ok(warnings.includes('prompt warning'))

  const systemOutput = { system: [] as string[] }
  await withEnv({ VOWEN_OUTPUT_STYLE: 'custom' }, async () => {
    await server['experimental.chat.system.transform']({}, systemOutput)
  })
  assert.deepEqual(systemOutput.system, ['Custom Output Style'])

  await server['experimental.text.complete'](
    { sessionID: 's1', messageID: 'm1', partID: 'p1' },
    { text: 'assistant text' },
  )
  await server.event({
    event: { type: 'session.idle', properties: { sessionID: 's1' } },
  })
  assert.ok(warnings.some(w => w.includes('prose warning')))

  // Trigger reviewFailure when review throws.
  await server['experimental.text.complete'](
    { sessionID: 's2', messageID: 'm2', partID: 'p2' },
    { text: 'more assistant text' },
  )
  throwNextWarn = true
  await server.event({
    event: { type: 'session.idle', properties: { sessionID: 's2' } },
  })
  assert.ok(warnings.some(w => w.includes('Vowen prose review failed')))
  await server.dispose()
})

test('VowenGuards.setup covers no-git, catalog-only, missing APIs, session hooks, events, and catalog disposal/error', async t => {
  const warnings: string[] = []
  const infos: string[] = []
  t.mock.method(logger, 'warn', (msg: unknown) => {
    warnings.push(String(msg))
    return logger
  })
  t.mock.method(logger, 'info', (msg: unknown) => {
    infos.push(String(msg))
    return logger
  })

  // 1. No git checkout -> warns and returns undefined.
  t.after(() => fsMock.__resetFsOverrides())
  fsMock.__setFsOverrides({
    existsSync(target, real) {
      if (typeof target === 'string' && target.endsWith(`${path.sep}.git`)) {
        return false
      }
      return real(target)
    },
  })
  assert.equal(await guards.VowenGuards.setup({}), undefined)
  assert.ok(warnings.some(w => w.includes('guards are OFF')))
  fsMock.__resetFsOverrides()

  // 1b. Also exercise findCheckoutRoot 64-hop limit branch.
  const dirnameMock = t.mock.method(path, 'dirname', (p: string) => `${p}/up`)
  fsMock.__setFsOverrides({
    existsSync() {
      return false
    },
  })
  assert.equal(await guards.VowenGuards.setup({}), undefined)
  dirnameMock.mock.restore()
  fsMock.__resetFsOverrides()

  // 2. Temp checkout: !hasOpenCodeSessionHooks without catalog -> throws.
  const ctxEnv = setupMockCheckout(t, {
    withDispatcher: false,
    withBundle: false,
  })
  await assert.rejects(
    guards.VowenGuards.setup({}),
    /OpenCode plugin context has no supported APIs/,
  )

  // 3. !hasOpenCodeSessionHooks with catalog -> returns dispose.
  let disposed = 0
  const catalogDispose = await guards.VowenGuards.setup({
    catalog: {
      async transform() {
        return {
          async dispose() {
            disposed += 1
          },
        }
      },
    },
  })
  assert.equal(typeof catalogDispose, 'function')
  await catalogDispose!()
  assert.equal(disposed, 1)

  // 4. Full PluginContext with missing dispatcher, event stream (text, failure, success), no catalog, and no style.
  cpMock.__setSpawnSyncOverride(() => ({
    status: 0,
    stdout: 'setup start info',
    stderr: '',
  }))
  const toolHooks = new Map<
    string,
    (e: Record<string, unknown>) => Promise<void>
  >()
  const sessionHooks = new Map<string, (e: Record<string, unknown>) => void>()
  const eventList: Array<{ type?: string; data?: unknown }> = [
    { type: 'unrelated.event', data: null },
    {
      type: 'session.text.ended',
      data: { sessionID: 's-fail', text: 'aborted' },
    },
    { type: 'session.execution.failed', data: { sessionID: 's-fail' } },
    { type: 'session.text.ended', data: { sessionID: '', text: 'ignored' } },
    { type: 'session.text.ended', data: { sessionID: 's-ok', text: 'part 1' } },
    { type: 'session.text.ended', data: { sessionID: 's-ok', text: 'part 2' } },
    { type: 'session.execution.succeeded', data: { sessionID: 's-ok' } },
  ]

  const disposeNoCatalog = await guards.VowenGuards.setup({
    event: {
      async *subscribe() {
        for (const ev of eventList) {
          yield ev
        }
      },
    },
    tool: {
      hook(name, cb) {
        toolHooks.set(name, cb as (e: Record<string, unknown>) => Promise<void>)
      },
    },
    session: {
      hook(name, cb) {
        sessionHooks.set(name, cb as (e: Record<string, unknown>) => void)
      },
    },
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(infos.includes('setup start info'))
  assert.equal(sessionHooks.has('context'), false)

  // Exercise prompt hook when dispatcher is missing -> early return after recording prompt.
  sessionHooks.get('prompt')!({
    sessionID: 's-missing',
    prompt: { text: 'Allow missing-vowen-dispatcher bypass' },
  })
  assert.equal(guards.consumeMissingDispatcherBypass('s-missing'), true)

  // Exercise execute.before and execute.after (completed + error) with unguarded tool.
  await toolHooks.get('execute.before')!({ tool: 'list', input: {} })
  await toolHooks.get('execute.after')!({
    tool: 'list',
    input: {},
    status: 'completed',
    result: 'ok',
  })
  await toolHooks.get('execute.after')!({
    tool: 'list',
    input: {},
    status: 'error',
    error: 'err',
  })
  disposeNoCatalog!()

  // 5. Full PluginContext with existing dispatcher, bundle, style, event stream, handoff + prose warnings, and catalog.
  writeFileSync(ctxEnv.dispatcher, '// dispatcher\n')
  writeFileSync(ctxEnv.bundle, '// vowen-dispatch-single-hook-v1\n')
  const stylesDir = path.join(ctxEnv.root, '.claude', 'output-styles')
  mkdirSync(stylesDir, { recursive: true })
  writeFileSync(path.join(stylesDir, 'vowen.md'), 'Vowen Default Style')

  cpMock.__setSpawnSyncOverride((_cmd, args) => {
    if (args[1] === 'UserPromptSubmit') {
      return { status: 0, stdout: 'prompt spoke', stderr: '' }
    }
    if (args[1] === 'Stop' && args[2] === 'session-handoff-nudge') {
      return { status: 0, stdout: 'handoff warning', stderr: '' }
    }
    if (args[1] === 'Stop') {
      return { status: 0, stdout: 'prose warning', stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  })

  let handoffCleanupFailures = 0
  safeFsMock.__setSafeDeleteOverride((target, options, real) => {
    if (handoffCleanupFailures === 0 && target.includes('vowen-opencode-')) {
      handoffCleanupFailures += 1
      throw new Error('handoff cleanup failed')
    }
    real(target, options)
  })

  const sessionHooks2 = new Map<string, (e: Record<string, unknown>) => void>()
  let abortedSignals = 0
  let catalogDisposed = 0
  const disposeWithCatalog = await guards.VowenGuards.setup({
    catalog: {
      async transform() {
        return {
          async dispose() {
            catalogDisposed += 1
          },
        }
      },
    },
    event: {
      async *subscribe(opts) {
        opts?.signal?.addEventListener('abort', () => {
          abortedSignals += 1
        })
        yield {
          type: 'session.text.ended',
          data: { sessionID: 's-full', text: 'hello' },
        }
        yield {
          type: 'session.execution.succeeded',
          data: { sessionID: 's-full' },
        }
      },
    },
    tool: {
      hook() {},
    },
    session: {
      hook(name, cb) {
        sessionHooks2.set(name, cb as (e: Record<string, unknown>) => void)
      },
    },
  })
  await new Promise(resolve => setTimeout(resolve, 30))

  assert.ok(warnings.includes('handoff warning'))
  assert.ok(warnings.some(w => w.includes('prose warning')))
  assert.ok(
    warnings.some(w =>
      w.includes('OpenCode handoff transcript cleanup failed'),
    ),
  )

  sessionHooks2.get('prompt')!({
    sessionID: 's-full',
    prompt: { text: 'user prompt' },
  })
  assert.ok(warnings.includes('prompt spoke'))

  const contextEvent = { system: [] as Array<{ text: string; type: string }> }
  sessionHooks2.get('context')!(contextEvent)
  assert.deepEqual(contextEvent.system, [
    { text: 'Vowen Default Style', type: 'text' },
  ])

  await disposeWithCatalog!()
  assert.equal(abortedSignals, 1)
  assert.equal(catalogDisposed, 1)

  // 6. Also test dispatchSessionHandoff when bundle lacks marker / missing, and setup catalog rejection + subscribe catch.
  writeFileSync(ctxEnv.bundle, '// no marker\n')
  let abortedOnError = 0
  await assert.rejects(
    guards.VowenGuards.setup({
      catalog: {
        async transform() {
          throw new Error('catalog transform failed')
        },
      },
      event: {
        async *subscribe(opts) {
          opts?.signal?.addEventListener('abort', () => {
            abortedOnError += 1
          })
          yield {
            type: 'session.text.ended',
            data: { sessionID: 's-nomarker', text: 'hello' },
          }
          yield {
            type: 'session.execution.succeeded',
            data: { sessionID: 's-nomarker' },
          }
          throw new Error('subscribe stream error')
        },
      },
      tool: { hook() {} },
      session: { hook() {} },
    }),
    /catalog transform failed/,
  )
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(abortedOnError, 1)

  // Missing bundle -> dispatchSessionHandoff catch returns ''.
  rmSync(ctxEnv.bundle)
  const disposeMissingBundle = await guards.VowenGuards.setup({
    event: {
      async *subscribe() {
        yield {
          type: 'session.text.ended',
          data: { sessionID: 's-nobundle', text: 'hello' },
        }
        yield {
          type: 'session.execution.succeeded',
          data: { sessionID: 's-nobundle' },
        }
      },
    },
    tool: { hook() {} },
    session: { hook() {} },
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  disposeMissingBundle!()
})
