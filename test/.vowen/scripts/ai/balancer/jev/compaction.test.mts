import assert from 'node:assert/strict'
import test from 'node:test'

import { createJevCompactor } from '../../../../../../.vowen/scripts/ai/balancer/jev/compaction.mts'
import { JEV_COMPACTION_QUESTION_BATCH_SIZE } from '../../../../../../.vowen/scripts/ai/balancer/jev/constants.mts'

function buildConversation(callCount: number, tag = 'm') {
  const messages: Array<Record<string, unknown>> = [
    { content: `start-${tag}`, role: 'user' },
  ]
  for (let index = 0; index < callCount; index += 1) {
    const id = `${tag}_tool_${index}`
    messages.push({
      content: [{ id, name: 'read_file', type: 'tool_use' }],
      role: 'assistant',
    })
    messages.push({
      content: [
        { content: 'result payload', tool_use_id: id, type: 'tool_result' },
      ],
      role: 'user',
    })
  }
  for (let index = 0; index < 6; index += 1) {
    messages.push({
      content: `tail-${index}`,
      role: index % 2 === 0 ? 'assistant' : 'user',
    })
  }
  return { messages }
}

test('createJevCompactor returns early when signal aborted, messages invalid, or no unpinned calls', async () => {
  const aborted = new AbortController()
  aborted.abort(new Error('already aborted'))
  let evalCount = 0
  const compactor = createJevCompactor({
    evaluate: async () => {
      evalCount += 1
      return {}
    },
    signal: aborted.signal,
  })
  const body = buildConversation(1)
  assert.equal(await compactor(body), body)
  assert.equal(evalCount, 0)

  const noSignal = createJevCompactor({
    evaluate: async () => {
      evalCount += 1
      return {}
    },
  })
  const nonArray = { messages: 'invalid' }
  assert.equal(await noSignal(nonArray), nonArray)
  const onlyPinned = { messages: [null, { content: 'hi', role: 'user' }] }
  assert.equal(await noSignal(onlyPinned), onlyPinned)
  assert.equal(evalCount, 0)
})

test('createJevCompactor returns parsed unchanged when evaluate is omitted', async () => {
  const compactor = createJevCompactor({})
  const body = buildConversation(1)
  assert.equal(await compactor(body), body)
})

test('createJevCompactor enforces cooldown, expires old entries, and caps cooldown map size', async () => {
  let clock = 1000
  let evalCount = 0
  const compactor = createJevCompactor({
    cooldownMs: 500,
    evaluate: async (_state, calls) => {
      evalCount += 1
      const answers: Record<string, unknown> = {}
      for (const entry of calls) {
        answers[`${entry.call.localId}_result`] = { probability: 0.9 }
      }
      return answers
    },
    maxCooldownEntries: 2,
    now: () => clock,
  })

  const convA = buildConversation(1, 'a')
  const convB = buildConversation(1, 'b')
  const convC = buildConversation(1, 'c')

  await compactor(convA)
  assert.equal(evalCount, 1)

  // Within cooldown -> skipped
  await compactor(convA)
  assert.equal(evalCount, 1)

  // Distinct entries within cooldown fill maxCooldownEntries=2 and evict oldest
  clock += 100
  await compactor(convB)
  await compactor(convC)
  assert.equal(evalCount, 3)

  // convA was evicted due to maxCooldownEntries=2, so it runs again;
  // also advancing past cooldownMs prunes expired entries
  clock += 1000
  await compactor(convA)
  assert.equal(evalCount, 4)
})

test('createJevCompactor enforces maxConcurrency and handles evaluator errors gracefully', async () => {
  let releaseFirst!: () => void
  const firstPending = new Promise<void>(resolve => {
    releaseFirst = resolve
  })
  let callNum = 0
  const compactor = createJevCompactor({
    cooldownMs: 0,
    evaluate: async (_state, calls) => {
      callNum += 1
      if (callNum === 1) {
        await firstPending
        throw new Error('evaluator failed')
      }
      return Object.fromEntries(
        calls.flatMap(entry => [
          [`${entry.call.localId}_call`, { probability: 0.1 }],
          [`${entry.call.localId}_result`, { probability: 0.1 }],
        ]),
      )
    },
    maxConcurrency: 1,
  })

  const body1 = buildConversation(1, 'p1')
  const body2 = buildConversation(1, 'p2')

  const firstRun = compactor(body1)
  // Second call hits active >= maxConcurrency and returns immediately
  const concurrentResult = await compactor(body2)
  assert.equal(concurrentResult, body2)
  assert.equal(callNum, 1)

  releaseFirst()
  const firstResult = await firstRun
  // Caught evaluator rejection returns original body
  assert.equal(firstResult, body1)

  // Active count was released in finally so next call proceeds and compacts
  const thirdResult = await compactor(body2)
  assert.equal(callNum, 2)
  assert.notEqual(thirdResult, body2)
  const nextMsgs = thirdResult['messages'] as Array<Record<string, unknown>>
  assert.equal(nextMsgs.length, 7)
})

test('createJevCompactor batches across JEV_COMPACTION_QUESTION_BATCH_SIZE and aborts cleanly via signal', async () => {
  const controller = new AbortController()
  let batches = 0
  const compactor = createJevCompactor({
    cooldownMs: 0,
    evaluate: async (_state, calls, signal) => {
      batches += 1
      if (batches === 1) {
        // Abort outer signal while batch 1 returns so batch 2 observes signal.aborted immediately
        controller.abort(new Error('cancelled mid-batch'))
        return Object.fromEntries(
          calls.map(entry => [
            `${entry.call.localId}_result`,
            { probability: 1 },
          ]),
        )
      }
      assert.equal(signal.aborted, true)
      return {}
    },
    signal: controller.signal,
  })

  const body = buildConversation(
    JEV_COMPACTION_QUESTION_BATCH_SIZE + 2,
    'batch',
  )
  const result = await compactor(body)
  assert.equal(result, body)
  assert.equal(batches, 1)
})

test('createJevCompactor handles outer abort while evaluate is pending and internal timeout abort', async t => {
  const controller = new AbortController()
  const pendingCompactor = createJevCompactor({
    cooldownMs: 0,
    evaluate: async () => new Promise(() => {}),
    signal: controller.signal,
  })
  const body = buildConversation(1, 'abort-pending')
  const pendingPromise = pendingCompactor(body)
  controller.abort(new Error('outer abort'))
  assert.equal(await pendingPromise, body)

  // Trigger internal timeout callback deterministically via mock.method on setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn: () => void) => {
    queueMicrotask(fn)
    return { unref() {} } as unknown as ReturnType<typeof setTimeout>
  })
  t.mock.method(globalThis, 'clearTimeout', () => {})
  const timeoutCompactor = createJevCompactor({
    cooldownMs: 0,
    evaluate: async (_state, _calls, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('timed out')), {
          once: true,
        })
      }),
  })
  const timeoutBody = buildConversation(1, 'timeout')
  assert.equal(await timeoutCompactor(timeoutBody), timeoutBody)
})
