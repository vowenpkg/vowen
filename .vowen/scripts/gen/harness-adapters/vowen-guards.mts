import {
  createOpenCodeServer,
  hasOpenCodeSessionHooks,
} from '../_shared/opencode/server.mts'
import type {
  OpenCodeToolDetails,
  PluginContext,
} from '../_shared/opencode/server.mts'
import { resolveToolName, toClaudeCodeArgs } from '../_shared/opencode/tool.mts'
export {
  resolveToolName,
  toClaudeCodeArgs,
  TOOL_NAMES,
} from '../_shared/opencode/tool.mts'
import { normalizeToolWorkingDir } from '../../cross-cli/util.mts'

import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import process from 'node:process'

import { safeDeleteSync } from '../../fs/safe.mts'
import { getDefaultLogger } from '../../logger/default.mts'
import { spawnSync } from '../../process/child-process.mts'
import { getEnvValue } from '../../env/rewire.mts'
import { sharedVowenHookBundlePath } from '../../paths/util.mts'
import {
  parseBypassProtocol,
  renderBypassMarkdownMessage,
} from '../../cli/terminal-link.mts'

const logger = getDefaultLogger()

function nodeBinary(): string {
  const execName = path.basename(process.execPath).toLowerCase()
  return execName === 'node' || execName === 'node.exe'
    ? process.execPath
    : 'node'
}

function findCheckoutRoot(from: string): string | undefined {
  let dir = from
  for (let hops = 0; hops < 64; hops += 1) {
    if (existsSync(path.join(dir, '.git'))) {
      return dir
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      return undefined
    }
    dir = parent
  }
  return undefined
}

const DISPATCHER_REL = ['.claude', 'hooks', 'vowen', 'index.cjs']

const GUARD_TIMEOUT_MS = 10_000

export const UNGUARDED_TOOL_IDS: ReadonlySet<string> = new Set([
  'list',
  'lsp_diagnostics',
  'lsp_hover',
  'opencode_session_move',
  'opencode_session_rename',
  'todoread',
  'todowrite',
  'websearch',
])

export function unclassifiedToolId(tool: string): string | undefined {
  if (resolveToolName(tool) !== undefined || UNGUARDED_TOOL_IDS.has(tool)) {
    return undefined
  }
  return tool
}

const reportedUnclassifiedIds = new Set<string>()

// Feeds the synthetic transcript guards read for typed bypass grants.
// See docs/vowen/agents.md/bypass-phrases.md.
const TYPED_PROMPT_LIMIT = 8
const typedPrompts = new Map<string, string[]>()

export function recordTypedPromptForTest(
  sessionID: string,
  prompt: string,
): void {
  if (!sessionID || !prompt.trim()) {
    return
  }
  const prompts = typedPrompts.get(sessionID) ?? []
  prompts.push(prompt)
  typedPrompts.set(sessionID, prompts.slice(-TYPED_PROMPT_LIMIT))
}

export function consumeMissingDispatcherBypass(sessionID: string): boolean {
  const prompts = typedPrompts.get(sessionID)
  if (!prompts) {
    return false
  }
  const phrase = 'Allow missing-vowen-dispatcher bypass'
  let found = false
  const retained: string[] = []
  for (const prompt of prompts) {
    if (!found && prompt.includes(phrase)) {
      found = true
      continue
    }
    retained.push(prompt)
  }
  if (found) {
    typedPrompts.set(sessionID, retained)
  }
  return found
}

// User-turn JSONL for the shared transcript reader. The path is DETERMINISTIC
// per session and never deleted: ledger actor identity keys on its hash.
function syntheticPromptTranscript(sessionID: string): string | undefined {
  const prompts = typedPrompts.get(sessionID)
  if (!prompts?.length) {
    return undefined
  }
  const key = crypto
    .createHash('sha256')
    .update(sessionID)
    .digest('hex')
    .slice(0, 16)
  const dir = path.join(os.tmpdir(), `vowen-opencode-${key}`)
  mkdirSync(dir, { recursive: true })
  const lines = prompts.map(prompt =>
    JSON.stringify({ content: prompt, role: 'user' }),
  )
  writeFileSync(path.join(dir, 'prompts.jsonl'), lines.join('\n') + '\n')
  return dir
}

function selfSourcePath(): string {
  const self = fileURLToPath(import.meta.url)
  const root = findCheckoutRoot(path.dirname(self))
  return root ? path.relative(root, self) : self
}

export function warnUnclassifiedTool(tool: string): void {
  const unknown = unclassifiedToolId(tool)
  if (unknown === undefined || reportedUnclassifiedIds.has(unknown)) {
    return
  }
  reportedUnclassifiedIds.add(unknown)
  logger.error(
    `[vowen-guards] tool \`${unknown}\` is in neither TOOL_NAMES nor ` +
      `UNGUARDED_TOOL_IDS, so it runs UNGUARDED. Add it to one of them in ${selfSourcePath()}.`,
  )
}

export function runDispatcher(
  dispatcher: string,
  event: string,
  payload: Record<string, unknown>,
  options?: { onlyHook?: string | undefined } | undefined,
): { blocked: boolean; text: string } {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const { onlyHook } = opts
  try {
    const args = [dispatcher, event]
    if (onlyHook !== undefined) {
      args.push(onlyHook)
    }
    const result = spawnSync(nodeBinary(), args, {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...(typeof payload['authorization_harness'] === 'string'
          ? {
              VOWEN_AUTHORIZATION_HARNESS: payload[
                'authorization_harness'
              ] as string,
            }
          : {}),
      },
      input: JSON.stringify(payload),
      timeout: GUARD_TIMEOUT_MS,
    })
    const stdout = String(result.stdout || '').trim()
    const protocol = parseBypassProtocol(stdout)
    const text =
      protocol === undefined
        ? String(result.stderr || stdout || '').trim()
        : renderBypassMarkdownMessage(protocol.reason, protocol.presentation)
    if (result.error || result.signal || result.status === null) {
      return {
        blocked: true,
        text: text || 'Vowen guard evaluation failed. Run pnpm run doctor.',
      }
    }
    if (result.status !== 0 && result.status !== 2) {
      return {
        blocked: true,
        text:
          text ||
          `Vowen guard evaluation exited ${result.status}. Run pnpm run doctor.`,
      }
    }
    return { blocked: result.status === 2, text }
  } catch {
    return {
      blocked: true,
      text: 'Vowen guard evaluation crashed. Run pnpm run doctor.',
    }
  }
}

export function readOutputStyle(root: string, name: string): string {
  const file = path.join(root, '.claude', 'output-styles', `${name}.md`)
  if (!existsSync(file)) {
    return ''
  }
  try {
    const raw = readFileSync(file, 'utf8')
    const body = raw.startsWith('---')
      ? raw.slice(raw.indexOf('---', 3) + 3)
      : raw
    return body.trim()
  } catch {
    return ''
  }
}

const PROSE_HOOK_NAMES: readonly string[] = [
  'anti-prose-guard',
  'convo-prose-nudge',
  'outbound-voice-nudge',
  'reply-prose-nudge',
  'self-narration-nudge',
]

export function keepProseFindings(output: string): string {
  const kept: string[] = []
  let inProseBlock = false
  const lines = output.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const named = PROSE_HOOK_NAMES.some(name => line.includes(name))
    if (named) {
      inProseBlock = true
      kept.push(line)
      continue
    }
    if (inProseBlock && (line.startsWith(' ') || line.trim() === '')) {
      kept.push(line)
      continue
    }
    inProseBlock = false
  }
  return kept.join('\n').trim()
}

export function reviewAssistantProse(
  dispatcher: string,
  root: string,
  text: string,
): string {
  if (!text.trim() || !existsSync(dispatcher)) {
    return ''
  }
  let dir = ''
  try {
    const bundle = sharedVowenHookBundlePath(path.dirname(dispatcher))
    if (
      !readFileSync(bundle, 'utf8').includes('vowen-dispatch-single-hook-v1')
    ) {
      logger.warn(
        'vowen-guards: prose review unavailable; rebuild the hook bundle for single-hook dispatch.',
      )
      return ''
    }
    dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prose-'))
    const transcript = path.join(dir, 'turn.jsonl')
    writeFileSync(
      transcript,
      `${JSON.stringify({
        message: { content: [{ text, type: 'text' }] },
        role: 'assistant',
      })}\n`,
      'utf8',
    )
    const input = JSON.stringify({
      cwd: root,
      hook_event_name: 'Stop',
      transcript_path: transcript,
    })
    const findings: string[] = []
    for (let i = 0, { length } = PROSE_HOOK_NAMES; i < length; i += 1) {
      const hook = PROSE_HOOK_NAMES[i]!
      const result = spawnSync(nodeBinary(), [dispatcher, 'Stop', hook], {
        encoding: 'utf8',
        input,
        timeout: GUARD_TIMEOUT_MS,
      })
      if (result.status === 0 || result.status === 2) {
        const finding = `${result.stderr || ''}\n${result.stdout || ''}`.trim()
        if (finding) {
          findings.push(`[${hook}] ${finding}`)
        }
      } else if (result.status !== 3) {
        logger.warn(
          `vowen-guards: prose hook ${hook} failed; inspect the dispatcher.`,
        )
      }
    }
    return findings.join('\n')
  } catch {
    logger.warn(
      'vowen-guards: prose review failed; inspect the hook bundle and scratch directory permissions.',
    )
    return ''
  } finally {
    if (dir) {
      try {
        safeDeleteSync(dir)
      } catch {
        logger.warn(
          'vowen-guards: prose transcript cleanup failed; check scratch directory permissions.',
        )
      }
    }
  }
}

async function registerCatalog(
  root: string,
  catalog: NonNullable<PluginContext['catalog']>,
): Promise<() => Promise<void>> {
  const loaded: {
    registerOpenCodeCatalogPolicy: (
      catalog: NonNullable<PluginContext['catalog']>,
    ) => Promise<() => Promise<void>>
  } = await import(
    pathToFileURL(
      path.join(root, '.vowen/scripts/ai/balancer/opencode/catalog.mts'),
    ).href
  )
  return loaded.registerOpenCodeCatalogPolicy(catalog)
}

function throwOpenCodeToolError(message: string): never {
  const sdk: unknown = Reflect.get(
    globalThis,
    Symbol.for('opencode.plugin.v2.effect'),
  )
  const tool =
    typeof sdk === 'object' && sdk !== null
      ? Reflect.get(sdk, 'Tool')
      : undefined
  const constructor =
    typeof tool === 'object' && tool !== null
      ? Reflect.get(tool, 'Error')
      : undefined
  if (typeof constructor !== 'function') {
    throw new Error(message)
  }
  throw Reflect.construct(constructor, [{ message }])
}

// Runs the dispatcher with the typed-prompt transcript attached, cleaning up the scratch directory afterward.
async function dispatchGuardedTool(
  root: string,
  dispatcher: string,
  event: 'PostToolUse' | 'PreToolUse',
  toolName: string,
  toolInput: Record<string, unknown>,
  details: OpenCodeToolDetails,
): Promise<void> {
  const promptDir = details.sessionID
    ? syntheticPromptTranscript(details.sessionID)
    : undefined
  const result = runDispatcher(dispatcher, event, {
    agent_id: details.agent,
    authorization_harness: 'opencode',
    cwd: normalizeToolWorkingDir(root, toolName, toolInput),
    tool_input: toolInput,
    tool_name: toolName,
    tool_response: details.status === 'error' ? details.error : details.result,
    tool_use_id: details.toolCallID,
    session_id: details.sessionID,
    turn_id: details.messageID,
    ...(promptDir
      ? { transcript_path: path.join(promptDir, 'prompts.jsonl') }
      : {}),
  })
  if (event === 'PreToolUse' && result.blocked) {
    throwOpenCodeToolError(result.text)
  }
  if (result.text) {
    logger.warn(result.text)
  }
}

export async function dispatchTool(
  root: string,
  dispatcher: string,
  event: 'PostToolUse' | 'PreToolUse',
  tool: string,
  args: unknown,
  details: OpenCodeToolDetails = {},
): Promise<void> {
  if (UNGUARDED_TOOL_IDS.has(tool)) {
    return
  }
  const toolName = resolveToolName(tool)
  if (!toolName) {
    warnUnclassifiedTool(tool)
    if (event === 'PreToolUse') {
      throwOpenCodeToolError(
        `Vowen guards do not classify the OpenCode tool \`${tool}\`. Update the vowen adapter before using it.`,
      )
    }
    return
  }
  if (!existsSync(dispatcher)) {
    if (event === 'PreToolUse') {
      const authorized = details.sessionID
        ? consumeMissingDispatcherBypass(details.sessionID)
        : false
      if (authorized) {
        return
      }
      throwOpenCodeToolError(
        'Vowen guard dispatcher is missing. Run `pnpm install` in this checkout to restore it. If that recovery is itself blocked, type `Allow missing-vowen-dispatcher bypass` in a recent user turn and retry `pnpm install`.',
      )
    }
    return
  }
  const toolInput = toClaudeCodeArgs(tool, args) ?? {}
  await dispatchGuardedTool(
    root,
    dispatcher,
    event,
    toolName,
    toolInput,
    details,
  )
}

interface OpenCodeSubscriptionEvent {
  readonly data?: unknown | undefined
  readonly type?: string | undefined
}

function dispatchSessionHandoff(
  dispatcher: string,
  root: string,
  sessionID: string,
  text: string,
): string {
  if (!sessionID || !text.trim() || !existsSync(dispatcher)) {
    return ''
  }
  try {
    const bundle = sharedVowenHookBundlePath(path.dirname(dispatcher))
    if (
      !readFileSync(bundle, 'utf8').includes('vowen-dispatch-single-hook-v1')
    ) {
      return ''
    }
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-'))
    try {
      const transcript = path.join(dir, 'turn.jsonl')
      writeFileSync(
        transcript,
        `${JSON.stringify({
          message: { content: [{ text, type: 'text' }] },
          role: 'assistant',
        })}\n`,
        'utf8',
      )
      const result = runDispatcher(
        dispatcher,
        'Stop',
        {
          authorization_harness: 'opencode',
          cwd: root,
          hook_event_name: 'Stop',
          session_id: sessionID,
          transcript_path: transcript,
        },
        { onlyHook: 'session-handoff-nudge' },
      )
      return result.text
    } finally {
      try {
        safeDeleteSync(dir)
      } catch {
        logger.warn(
          'vowen-guards: OpenCode handoff transcript cleanup failed; check scratch directory permissions.',
        )
      }
    }
  } catch {
    return ''
  }
}

function openCodeEventField(data: unknown, field: string): unknown {
  return typeof data === 'object' && data !== null
    ? Reflect.get(data, field)
    : undefined
}

function consumeOpenCodeEvent(
  event: OpenCodeSubscriptionEvent,
  blocks: Map<string, string[]>,
  dispatcher: string,
  root: string,
): void {
  const type = event.type
  const sessionID = String(openCodeEventField(event.data, 'sessionID') ?? '')
  if (type === 'session.text.ended') {
    const text = String(openCodeEventField(event.data, 'text') ?? '')
    if (sessionID && text) {
      const parts = blocks.get(sessionID) ?? []
      parts.push(text)
      blocks.set(sessionID, parts)
    }
    return
  }
  if (!type?.startsWith('session.execution.')) {
    return
  }
  const turn = (blocks.get(sessionID) ?? []).join('\n\n')
  blocks.delete(sessionID)
  if (type !== 'session.execution.succeeded') {
    return
  }
  const handoff = dispatchSessionHandoff(dispatcher, root, sessionID, turn)
  if (handoff) {
    logger.warn(handoff)
  }
  const findings = reviewAssistantProse(dispatcher, root, turn)
  if (findings) {
    logger.warn(findings)
  }
}

export const VowenGuards = {
  id: 'vowen-guards',
  async server() {
    const root = findCheckoutRoot(import.meta.dirname)
    if (!root) {
      throw new Error('Vowen guards require a Git checkout.')
    }
    const dispatcher = path.join(root, ...DISPATCHER_REL)
    const policy: { assertProviderAllowed: (reference: unknown) => void } =
      await import(
        pathToFileURL(
          path.join(root, '.vowen/scripts/ai/balancer/provider-policy.mts'),
        ).href
      )
    const models: {
      filterOpenCodeV1Models: (
        config: Record<string, unknown>,
        settings: ReadonlyArray<Record<string, unknown>>,
      ) => void
    } = await import(
      pathToFileURL(
        path.join(root, '.vowen/scripts/ai/balancer/opencode/models.mts'),
      ).href
    )
    const start = runDispatcher(dispatcher, 'SessionStart', {
      cwd: root,
      hook_event_name: 'SessionStart',
    })
    if (start.text) {
      logger.info(start.text)
    }
    return createOpenCodeServer({
      async tool(event, name, args, details) {
        await dispatchTool(root, dispatcher, event, name, args, details)
      },
      prompt(text, sessionID) {
        const result = runDispatcher(dispatcher, 'UserPromptSubmit', {
          authorization_harness: 'opencode',
          cwd: root,
          hook_event_name: 'UserPromptSubmit',
          prompt: text,
          prompt_source: 'unverified',
          session_id: sessionID,
        })
        if (result.text) {
          logger.warn(result.text)
        }
      },
      style() {
        return readOutputStyle(
          root,
          getEnvValue('VOWEN_OUTPUT_STYLE') || 'vowen',
        )
      },
      review(text) {
        const result = reviewAssistantProse(dispatcher, root, text)
        if (result) {
          logger.warn(result)
        }
      },
      reviewFailure() {
        logger.warn('Vowen prose review failed; inspect the hook dispatcher.')
      },
      model(reference) {
        policy.assertProviderAllowed(reference)
      },
      config(config) {
        models.filterOpenCodeV1Models(config, [config])
      },
    })
  },
  async setup(
    ctx: PluginContext | Pick<PluginContext, 'catalog' | 'location'>,
  ) {
    const root = findCheckoutRoot(import.meta.dirname)
    if (root === undefined) {
      logger.warn(
        `vowen-guards: no git checkout above ${import.meta.dirname} — guards are OFF for this session.`,
      )
      return undefined
    }
    if (!hasOpenCodeSessionHooks(ctx)) {
      if (!ctx.catalog) {
        throw new Error('OpenCode plugin context has no supported APIs.')
      }
      return await registerCatalog(root, ctx.catalog)
    }
    const dispatcher = path.join(root, ...DISPATCHER_REL)
    const sessionStart = runDispatcher(dispatcher, 'SessionStart', {
      cwd: root,
      hook_event_name: 'SessionStart',
    })
    if (sessionStart.text) {
      logger.info(sessionStart.text)
    }
    const controller = new AbortController()
    const blocks = new Map<string, string[]>()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          signal: controller.signal,
        })) {
          consumeOpenCodeEvent(event, blocks, dispatcher, root)
        }
      } catch {}
    })()
    await Promise.resolve(
      ctx.tool.hook('execute.before', async event => {
        await dispatchTool(
          root,
          dispatcher,
          'PreToolUse',
          event.tool,
          event.input,
          {
            agent: event.agent,
            messageID: event.messageID,
            sessionID: event.sessionID,
            toolCallID: event.id,
          },
        )
      }),
    )
    await Promise.resolve(
      ctx.tool.hook('execute.after', async event => {
        await dispatchTool(
          root,
          dispatcher,
          'PostToolUse',
          event.tool,
          event.input,
          {
            agent: event.agent,
            error: event.status === 'error' ? event.error : undefined,
            messageID: event.messageID,
            result: event.status === 'completed' ? event.result : undefined,
            sessionID: event.sessionID,
            status: event.status,
            toolCallID: event.id,
          },
        )
      }),
    )

    await Promise.resolve(
      ctx.session.hook('prompt', event => {
        const prompt = String(event?.prompt?.text ?? '')
        recordTypedPromptForTest(String(event?.sessionID ?? ''), prompt)
        if (!existsSync(dispatcher)) {
          return
        }
        const spoke = runDispatcher(dispatcher, 'UserPromptSubmit', {
          authorization_harness: 'opencode',
          cwd: root,
          hook_event_name: 'UserPromptSubmit',
          prompt,
          prompt_source: 'unverified',
          session_id: event.sessionID,
        })
        if (spoke.text) {
          logger.warn(spoke.text)
        }
      }),
    )

    const styleName = getEnvValue('VOWEN_OUTPUT_STYLE') || 'vowen'
    const styleText = readOutputStyle(root, styleName)
    if (styleText) {
      await Promise.resolve(
        ctx.session.hook('context', event => {
          event.system?.push({ text: styleText, type: 'text' })
        }),
      )
    }

    if (ctx.catalog) {
      return await registerCatalog(root, ctx.catalog)
        .then(dispose => async () => {
          controller.abort()
          await dispose()
        })
        .catch(error => {
          controller.abort()
          throw error
        })
    }

    return () => controller.abort()
  },
}

export default VowenGuards
