import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BOT_PREFIXES,
  isBotLogin,
} from '../../../../.vowen/scripts/lib/github-bots.mts'

test('BOT_PREFIXES contains expected canonical prefixes', () => {
  assert.ok(BOT_PREFIXES.includes('copilot'))
  assert.ok(BOT_PREFIXES.includes('vowen-security'))
})

test('isBotLogin identifies bots across suffix, socket-*-bot, exact, hyphenated, and bracketed forms', () => {
  assert.equal(isBotLogin(''), false)
  assert.equal(isBotLogin('   \t '), false)

  // [bot] suffix (case-insensitive + trimmed)
  assert.equal(isBotLogin('dependabot[bot]'), true)
  assert.equal(isBotLogin('  Custom-App[BOT]  '), true)

  // socket-.*bot pattern
  assert.equal(isBotLogin('socket-ci-bot'), true)
  assert.equal(isBotLogin('socket-bot'), true)

  // Exact prefix, <prefix>-, and <prefix>[
  assert.equal(isBotLogin('copilot'), true)
  assert.equal(isBotLogin('Copilot-SWE-Agent'), true)
  assert.equal(isBotLogin('coderabbit[app]'), true)
  assert.equal(isBotLogin('vowen-security'), true)

  // Human logins
  assert.equal(isBotLogin('octocat'), false)
  assert.equal(isBotLogin('alice-dev'), false)
  assert.equal(isBotLogin('sockets'), false)
})
