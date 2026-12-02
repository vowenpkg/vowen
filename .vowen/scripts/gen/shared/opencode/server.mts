const MAX_REVIEW_SESSIONS = 32
const MAX_REVIEW_PARTS = 64
const MAX_REVIEW_CHARACTERS = 262_144

export interface PluginContext {
  readonly catalog?:
    | {
        readonly transform: (
          callback: (editor: unknown) => void,
        ) => Promise<{ dispose: () => Promise<void> }>
      }
    | undefined
  readonly event: {
    readonly subscribe: (
      options?: { signal?: AbortSignal | undefined } | undefined,
    ) => AsyncIterable<{
      data?: unknown | undefined
      type?: string | undefined
    }>
  }
  readonly location?: { readonly directory: string } | undefined
  readonly tool: {
    readonly hook: (
      name: 'execute.after' | 'execute.before',
      callback: (event: {
        agent?: string | undefined
        error?: unknown | undefined
        id?: string | undefined
        messageID?: string | undefined
        result?: unknown | undefined
        sessionID?: string | undefined
        status?: 'completed' | 'error' | undefined
        tool: string
        input: unknown
      }) => Promise<void> | void,
    ) => unknown
  }
  readonly session: {
    readonly hook: (
      name: 'context' | 'prompt',
      callback: (event: {
        prompt?: { text?: string | undefined } | undefined
        sessionID?: string | undefined
        system?: Array<{ text: string; type: 'text' }> | undefined
      }) => Promise<void> | void,
    ) => unknown
  }
}

export function hasOpenCodeSessionHooks(
  ctx: PluginContext | Pick<PluginContext, 'catalog' | 'location'>,
): ctx is PluginContext {
  return (
    'tool' in ctx &&
    typeof ctx.tool?.hook === 'function' &&
    'session' in ctx &&
    typeof ctx.session?.hook === 'function' &&
    'event' in ctx &&
    typeof ctx.event?.subscribe === 'function'
  )
}

export interface OpenCodeServerBridge {
  readonly tool: (
    event: 'PostToolUse' | 'PreToolUse',
    name: string,
    args: unknown,
    details?: OpenCodeToolDetails | undefined,
  ) => Promise<void> | void
  readonly prompt: (text: string, sessionID?: string | undefined) => void
  readonly style: () => string
  readonly review: (text: string) => void
  readonly reviewFailure: () => void
  readonly model: (reference: unknown) => void
  readonly config: (config: Record<string, unknown>) => void
}

export interface OpenCodeToolDetails {
  readonly agent?: string | undefined
  readonly error?: unknown | undefined
  readonly messageID?: string | undefined
  readonly result?: unknown | undefined
  readonly sessionID?: string | undefined
  readonly status?: 'completed' | 'error' | undefined
  readonly toolCallID?: string | undefined
}

export interface OpenCodeTextPart {
  readonly type: string
  readonly text?: string | undefined
}

export async function createOpenCodeServer(bridge: OpenCodeServerBridge) {
  const turns = new Map<string, Map<string, string>>()
  return {
    async config(config: Record<string, unknown>) {
      bridge.config(config)
    },
    async 'tool.execute.before'(
      input: {
        agent?: string | undefined
        id?: string | undefined
        messageID?: string | undefined
        sessionID?: string | undefined
        tool: string
      },
      output: { args: unknown },
    ) {
      await bridge.tool('PreToolUse', input.tool, output.args, {
        agent: input.agent,
        messageID: input.messageID,
        sessionID: input.sessionID,
        toolCallID: input.id,
      })
    },
    async 'tool.execute.after'(input: {
      agent?: string | undefined
      args: unknown
      error?: unknown | undefined
      id?: string | undefined
      messageID?: string | undefined
      result?: unknown | undefined
      sessionID?: string | undefined
      status?: 'completed' | 'error' | undefined
      tool: string
    }) {
      await bridge.tool('PostToolUse', input.tool, input.args, {
        agent: input.agent,
        error: input.error,
        messageID: input.messageID,
        result: input.result,
        sessionID: input.sessionID,
        status: input.status,
        toolCallID: input.id,
      })
    },
    async 'chat.message'(
      input: {
        model?: { providerID: string; modelID: string } | undefined
        sessionID?: string | undefined
      },
      output: { parts: readonly OpenCodeTextPart[] },
    ) {
      if (input.model) {
        bridge.model(input.model.providerID)
        bridge.model(input.model.modelID)
      }
      bridge.prompt(
        output.parts
          .filter(part => part.type === 'text')
          .map(part => part.text ?? '')
          .join('\n'),
        input.sessionID,
      )
    },
    async 'chat.params'(input: { model: { id: string; providerID: string } }) {
      bridge.model(input.model.id)
      bridge.model(input.model.providerID)
    },
    async 'experimental.chat.system.transform'(
      input: { model?: { id: string; providerID: string } | undefined },
      output: { system: string[] },
    ) {
      if (input.model) {
        bridge.model(input.model.id)
        bridge.model(input.model.providerID)
      }
      const style = bridge.style()
      if (style) {
        output.system.push(style)
      }
    },
    async 'experimental.text.complete'(
      input: { sessionID: string; messageID: string; partID: string },
      output: { text: string },
    ) {
      let parts = turns.get(input.sessionID)
      if (!parts) {
        if (turns.size >= MAX_REVIEW_SESSIONS) {
          turns.delete(turns.keys().next().value!)
        }
        parts = new Map()
        turns.set(input.sessionID, parts)
      }
      parts.set(
        `${input.messageID}/${input.partID}`,
        output.text.slice(-MAX_REVIEW_CHARACTERS),
      )
      let characters = 0
      for (const text of parts.values()) {
        characters += text.length
      }
      if (
        parts.size >= MAX_REVIEW_PARTS ||
        characters >= MAX_REVIEW_CHARACTERS
      ) {
        bridge.review([...parts.values()].join('\n\n'))
        parts.clear()
      }
    },
    async event(input: {
      event: {
        type: string
        properties?:
          | {
              sessionID?: string | undefined
              info?: { id: string } | undefined
            }
          | undefined
      }
    }) {
      const event = input.event
      const session = event.properties?.sessionID ?? event.properties?.info?.id
      if (
        !session ||
        (event.type !== 'session.deleted' && event.type !== 'session.idle')
      ) {
        return
      }
      const parts = turns.get(session)
      turns.delete(session)
      if (event.type === 'session.idle' && parts?.size) {
        try {
          bridge.review([...parts.values()].join('\n\n'))
        } catch {
          // OpenCode does not await event callbacks.
          bridge.reviewFailure()
        }
      }
    },
    async dispose() {
      turns.clear()
    },
  }
}
