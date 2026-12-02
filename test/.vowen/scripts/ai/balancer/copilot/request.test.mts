import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { copilotBodyConfig } from '../../../../../../.vowen/scripts/ai/balancer/copilot/request.mts'
import { PROVIDER_COPILOT } from '../../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'

const modulePath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ai/balancer/copilot/request.mts',
    import.meta.url,
  ),
)

test('copilotBodyConfig handles non-copilot, missing original, conversation, and compaction bodies', () => {
  const payload = { messages: [{ content: 'hello', role: 'user' }] }
  const buf = Buffer.from(JSON.stringify(payload), 'utf8')

  assert.deepEqual(copilotBodyConfig('anthropic', buf, payload), {})
  assert.deepEqual(copilotBodyConfig(PROVIDER_COPILOT, buf, undefined), {})

  assert.deepEqual(copilotBodyConfig(PROVIDER_COPILOT, buf, payload), {
    copilotKind: 'conversation',
    requestBody: payload,
  })

  const compactionOriginal = {
    messages: [
      {
        content: 'Please provide a summary of the conversation so far.',
        role: 'user',
      },
    ],
  }
  assert.deepEqual(
    copilotBodyConfig(PROVIDER_COPILOT, buf, compactionOriginal),
    {
      copilotKind: 'compaction',
      requestBody: payload,
    },
  )
})

test('copilotRequestHead handles missing auth, invalid endpoint, and sanitized header merging', t => {
  const tmp = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-copilot-req-')),
  )
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const authMockPath = path.join(tmp, 'copilot-auth-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')

  writeFileSync(
    authMockPath,
    `let mode = 'missing'
export function setMode(next) {
  mode = next
}
export function copilotApiEndpoint(value) {
  if (value === 'bad-url') {
    throw new Error('bad endpoint')
  }
  return value
}
export function copilotRequestHeaders(body, options = {}) {
  return {
    'x-initiator': options.kind === 'compaction' ? 'agent' : 'user',
    'x-interaction-type': options.kind === 'compaction' ? 'conversation-compaction' : 'conversation-agent',
    'x-interaction-id': 'test-id',
  }
}
export async function resolveCopilotAuthorization() {
  if (mode === 'missing') {
    return undefined
  }
  if (mode === 'bad-url') {
    return {
      baseURL: 'bad-url',
      headers: { authorization: 'Bearer test-token' },
    }
  }
  return {
    baseURL: 'https://api.enterprise.githubcopilot.com',
    headers: {
      authorization: 'Bearer secret-token',
      'openai-intent': 'conversation-edits',
      'x-github-api-version': '2026-08-01',
    },
  }
}
`,
  )

  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/copilot/request.mts') &&
      specifier === '../../copilot/auth.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(authMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { setMode } from ${JSON.stringify(pathToFileURL(authMockPath).href)}
import { copilotRequestHead } from ${JSON.stringify(pathToFileURL(modulePath).href)}

setMode('missing')
assert.equal(await copilotRequestHead({ 'content-type': 'application/json' }), undefined)

setMode('bad-url')
assert.equal(await copilotRequestHead({ 'content-type': 'application/json' }), undefined)

setMode('valid')
const head = await copilotRequestHead(
  {
    authorization: 'Bearer client-secret',
    'x-api-key': 'client-key',
    'x-fireworks-api-key': 'fw-key',
    cookie: 'session=abc',
    'x-initiator': 'spoof',
    'copilot-vision-request': 'true',
    'x-interaction-type': 'spoof',
    'x-interaction-id': 'spoof',
    'openai-intent': 'spoof',
    'x-github-api-version': 'old',
    'content-type': 'application/json',
    host: '127.0.0.1:7778',
  },
  { messages: [{ role: 'user', content: 'hi' }] },
  'compaction',
)
assert.deepEqual(head, {
  headers: {
    'content-type': 'application/json',
    host: 'api.enterprise.githubcopilot.com',
    authorization: 'Bearer secret-token',
    'openai-intent': 'conversation-edits',
    'x-github-api-version': '2026-08-01',
    'x-initiator': 'agent',
    'x-interaction-type': 'conversation-compaction',
    'x-interaction-id': 'test-id',
  },
  path: '/chat/completions',
  upstream: { host: 'api.enterprise.githubcopilot.com', port: 443 },
})
`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
})
