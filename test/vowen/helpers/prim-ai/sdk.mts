// Deterministic reference-test fixture. This is not a provider SDK implementation.
import { appendFileSync } from 'node:fs'

const mode = process.env.VOWEN_PRIM_REFERENCE_MODE
appendFileSync(process.env.VOWEN_PRIM_REFERENCE_IMPORT_LOG, 'imported\n')
if (mode === 'import-error') {
  throw new Error('fixture SDK import failed')
}

export const query = mode === 'bad-export' ? undefined : fixtureQuery

function fixtureQuery(argument) {
  appendFileSync(
    process.env.VOWEN_PRIM_REFERENCE_CALL_LOG,
    JSON.stringify(argument) + '\n',
  )
  if (mode === 'sync-error') {
    throw new Error('fixture query failed')
  }
  if (mode === 'primitive-error') {
    throw 'fixture primitive failure'
  }
  return fixtureMessages()
}

async function* fixtureMessages() {
  if (mode === 'stream-error') {
    yield { type: 'system' }
    throw new Error('fixture stream failed')
  }
  if (mode === 'provider-timeout') {
    const error = new Error('fixture provider timeout')
    error.name = 'TimeoutError'
    throw error
  }
  if (mode === 'mixed') {
    yield { type: 'assistant' }
    yield { type: 'assistant', message: {} }
    yield { type: 'assistant', message: { content: [{ type: 'thinking' }] } }
    yield { type: 'system' }
    yield {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'VERDICT: Reg' }] },
    }
    yield {
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'Exp\nREASON: fixture literal.' }],
      },
    }
  } else {
    const answers = {
      other: 'VERDICT: Other\nREASON: fixture custom receiver.',
      unsure: 'VERDICT: Unsure\nREASON: fixture has no type evidence.',
      rejected: 'VERDICT: Promise\nREASON: fixture unsupported candidate.',
      empty: 'No classification available.',
    }
    yield {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'text',
            text: answers[mode] || 'VERDICT: RegExp\nREASON: fixture literal.',
          },
        ],
      },
    }
  }
  yield { type: 'result' }
  // A caller that drains beyond result would change its observable verdict.
  appendFileSync(
    process.env.VOWEN_PRIM_REFERENCE_CALL_LOG,
    JSON.stringify({ drainedPastResult: true }) + '\n',
  )
  yield {
    type: 'assistant',
    message: {
      content: [
        {
          type: 'text',
          text: 'VERDICT: Other\nREASON: trailing fixture response.',
        },
      ],
    },
  }
}
