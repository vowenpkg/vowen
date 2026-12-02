import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createOpenCodeServer,
  hasOpenCodeSessionHooks,
} from '../../../../../../.vowen/scripts/gen/_shared/opencode/server.mts'

import type {
  OpenCodeServerBridge,
  PluginContext,
} from '../../../../../../.vowen/scripts/gen/_shared/opencode/server.mts'

interface BridgeSpy {
  bridge: OpenCodeServerBridge
  calls: {
    config: Array<Record<string, unknown>>
    model: unknown[]
    prompt: Array<{ sessionID: string | undefined; text: string }>
    review: string[]
    reviewFailure: number
    tool: Array<{
      args: unknown
      details: unknown
      event: string
      name: string
    }>
  }
  setReviewError: (error: Error | undefined) => void
  setStyle: (style: string) => void
}

function createBridgeSpy(): BridgeSpy {
  let styleValue = ''
  let reviewError: Error | undefined
  const calls: BridgeSpy['calls'] = {
    config: [],
    model: [],
    prompt: [],
    review: [],
    reviewFailure: 0,
    tool: [],
  }
  const bridge: OpenCodeServerBridge = {
    config(config) {
      calls.config.push(config)
    },
    model(reference) {
      calls.model.push(reference)
    },
    prompt(text, sessionID) {
      calls.prompt.push({ sessionID, text })
    },
    review(text) {
      if (reviewError) {
        throw reviewError
      }
      calls.review.push(text)
    },
    reviewFailure() {
      calls.reviewFailure += 1
    },
    style() {
      return styleValue
    },
    tool(event, name, args, details) {
      calls.tool.push({ args, details, event, name })
    },
  }
  return {
    bridge,
    calls,
    setReviewError(error) {
      reviewError = error
    },
    setStyle(style) {
      styleValue = style
    },
  }
}

test('hasOpenCodeSessionHooks detects complete and incomplete plugin contexts', () => {
  const valid: PluginContext = {
    event: {
      async *subscribe() {
        yield { type: 'noop' }
      },
    },
    session: {
      hook() {
        return undefined
      },
    },
    tool: {
      hook() {
        return undefined
      },
    },
  }
  assert.equal(hasOpenCodeSessionHooks(valid), true)
  assert.equal(
    hasOpenCodeSessionHooks({ catalog: undefined, location: undefined }),
    false,
  )
  assert.equal(
    hasOpenCodeSessionHooks({
      ...valid,
      tool: { hook: 'not-a-function' },
    } as unknown as PluginContext),
    false,
  )
  assert.equal(
    hasOpenCodeSessionHooks({
      ...valid,
      session: { hook: null },
    } as unknown as PluginContext),
    false,
  )
  assert.equal(
    hasOpenCodeSessionHooks({
      ...valid,
      event: {},
    } as unknown as PluginContext),
    false,
  )
})

test('createOpenCodeServer forwards config, tool, chat, params, and system transform hooks', async () => {
  const spy = createBridgeSpy()
  const server = await createOpenCodeServer(spy.bridge)

  await server.config({ enabled: true })
  assert.deepEqual(spy.calls.config, [{ enabled: true }])

  await server['tool.execute.before'](
    {
      agent: 'main',
      id: 'call-1',
      messageID: 'msg-1',
      sessionID: 'sess-1',
      tool: 'read',
    },
    { args: { path: 'a.txt' } },
  )
  await server['tool.execute.after']({
    agent: 'main',
    args: { path: 'a.txt' },
    error: undefined,
    id: 'call-1',
    messageID: 'msg-1',
    result: 'ok',
    sessionID: 'sess-1',
    status: 'completed',
    tool: 'read',
  })
  assert.deepEqual(spy.calls.tool, [
    {
      args: { path: 'a.txt' },
      details: {
        agent: 'main',
        messageID: 'msg-1',
        sessionID: 'sess-1',
        toolCallID: 'call-1',
      },
      event: 'PreToolUse',
      name: 'read',
    },
    {
      args: { path: 'a.txt' },
      details: {
        agent: 'main',
        error: undefined,
        messageID: 'msg-1',
        result: 'ok',
        sessionID: 'sess-1',
        status: 'completed',
        toolCallID: 'call-1',
      },
      event: 'PostToolUse',
      name: 'read',
    },
  ])

  await server['chat.message'](
    {
      model: { modelID: 'claude-sonnet', providerID: 'anthropic' },
      sessionID: 'sess-1',
    },
    {
      parts: [
        { text: 'hello', type: 'text' },
        { text: 'ignored', type: 'tool-call' },
        { type: 'text' },
        { text: 'world', type: 'text' },
      ],
    },
  )
  await server['chat.message'](
    { sessionID: 'sess-2' },
    { parts: [{ text: 'plain', type: 'text' }] },
  )
  assert.deepEqual(spy.calls.prompt, [
    { sessionID: 'sess-1', text: 'hello\n\nworld' },
    { sessionID: 'sess-2', text: 'plain' },
  ])

  await server['chat.params']({
    model: { id: 'gpt-5', providerID: 'openai' },
  })
  assert.deepEqual(spy.calls.model, [
    'anthropic',
    'claude-sonnet',
    'gpt-5',
    'openai',
  ])

  const sys1 = ['base']
  spy.setStyle('concise-style')
  await server['experimental.chat.system.transform'](
    { model: { id: 'm1', providerID: 'p1' } },
    { system: sys1 },
  )
  assert.deepEqual(sys1, ['base', 'concise-style'])
  assert.deepEqual(spy.calls.model.slice(-2), ['m1', 'p1'])

  const sys2 = ['base']
  spy.setStyle('')
  await server['experimental.chat.system.transform']({}, { system: sys2 })
  assert.deepEqual(sys2, ['base'])
})

test('createOpenCodeServer buffers review parts, enforces limits, handles events, and disposes', async () => {
  const spy = createBridgeSpy()
  const server = await createOpenCodeServer(spy.bridge)

  await server['experimental.text.complete'](
    { messageID: 'm1', partID: 'p1', sessionID: 's1' },
    { text: 'first' },
  )
  await server['experimental.text.complete'](
    { messageID: 'm1', partID: 'p2', sessionID: 's1' },
    { text: 'second' },
  )

  // Non-matching or missing-session events are ignored.
  await server.event({ event: { type: 'session.idle' } })
  await server.event({
    event: { properties: { sessionID: 's1' }, type: 'other.event' },
  })
  assert.deepEqual(spy.calls.review, [])

  // Idle flushes buffered parts via properties.info.id and clears session.
  await server.event({
    event: { properties: { info: { id: 's1' } }, type: 'session.idle' },
  })
  assert.deepEqual(spy.calls.review, ['first\n\nsecond'])

  // Second idle on empty/cleared session is a no-op.
  await server.event({
    event: { properties: { sessionID: 's1' }, type: 'session.idle' },
  })
  assert.equal(spy.calls.review.length, 1)

  // session.deleted drops parts without calling review.
  await server['experimental.text.complete'](
    { messageID: 'm2', partID: 'p1', sessionID: 's-del' },
    { text: 'dropped' },
  )
  await server.event({
    event: { properties: { sessionID: 's-del' }, type: 'session.deleted' },
  })
  assert.equal(spy.calls.review.length, 1)

  // Reaching MAX_REVIEW_PARTS (64) flushes immediately.
  for (let i = 0; i < 64; i += 1) {
    await server['experimental.text.complete'](
      { messageID: 'm3', partID: `p${i}`, sessionID: 's-parts' },
      { text: `part-${i}` },
    )
  }
  assert.equal(spy.calls.review.length, 2)
  assert.equal(spy.calls.review[1]!.split('\n\n').length, 64)

  // Reaching MAX_REVIEW_CHARACTERS (262_144) slices tail and flushes immediately.
  const oversized = `HEAD${'x'.repeat(262_144)}`
  await server['experimental.text.complete'](
    { messageID: 'm4', partID: 'p1', sessionID: 's-chars' },
    { text: oversized },
  )
  assert.equal(spy.calls.review.length, 3)
  assert.equal(spy.calls.review[2], 'x'.repeat(262_144))

  // Evicts oldest session once MAX_REVIEW_SESSIONS (32) is exceeded.
  for (let i = 0; i < 33; i += 1) {
    await server['experimental.text.complete'](
      { messageID: 'm5', partID: 'p1', sessionID: `evict-${i}` },
      { text: `msg-${i}` },
    )
  }
  await server.event({
    event: { properties: { sessionID: 'evict-0' }, type: 'session.idle' },
  })
  assert.equal(spy.calls.review.length, 3)

  await server.event({
    event: { properties: { sessionID: 'evict-32' }, type: 'session.idle' },
  })
  assert.equal(spy.calls.review.length, 4)
  assert.equal(spy.calls.review[3], 'msg-32')

  // Failure in bridge.review triggers bridge.reviewFailure.
  spy.setReviewError(new Error('boom'))
  await server.event({
    event: { properties: { sessionID: 'evict-1' }, type: 'session.idle' },
  })
  assert.equal(spy.calls.reviewFailure, 1)
  spy.setReviewError(undefined)

  // dispose clears all remaining buffered sessions.
  await server.dispose()
  await server.event({
    event: { properties: { sessionID: 'evict-2' }, type: 'session.idle' },
  })
  assert.equal(spy.calls.review.length, 4)
})
