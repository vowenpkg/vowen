import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BOT_DIRECTIVES,
  directiveFor,
} from '../../../../.vowen/scripts/prose/bot-directives.mts'

test('BOT_DIRECTIVES defines verified entries for supported and note-only bots', () => {
  assert.equal(BOT_DIRECTIVES.coderabbitai?.login, 'coderabbitai')
  assert.equal(
    BOT_DIRECTIVES.coderabbitai?.directives['resolve-own-comments']?.command,
    '@coderabbitai resolve',
  )
  assert.equal(BOT_DIRECTIVES.dependabot?.login, 'dependabot')
  assert.equal(
    BOT_DIRECTIVES.dependabot?.directives.merge?.command,
    '@dependabot merge',
  )
  assert.deepEqual(BOT_DIRECTIVES.copilot?.directives, {})
  assert.match(BOT_DIRECTIVES.copilot?.note ?? '', /No comment-command surface/)
  assert.deepEqual(BOT_DIRECTIVES.renovate?.directives, {})
  assert.match(
    BOT_DIRECTIVES.renovate?.note ?? '',
    /No @mention comment-command surface/,
  )
})

test('directiveFor resolves commands across case and [bot] suffix normalization', () => {
  assert.deepEqual(directiveFor('coderabbitai', 'full-review'), {
    command: '@coderabbitai full review',
    why: BOT_DIRECTIVES.coderabbitai?.directives['full-review']?.why,
  })
  assert.equal(
    directiveFor('CodeRabbitAI[bot]', 'rerun-review')?.command,
    '@coderabbitai review',
  )
  assert.equal(
    directiveFor('Dependabot[bot]', 'rebase')?.command,
    '@dependabot rebase',
  )
  assert.equal(
    directiveFor('dependabot', 'ignore-dependency')?.command,
    '@dependabot ignore this dependency',
  )
  assert.equal(
    directiveFor('dependabot', 'close')?.command,
    '@dependabot close',
  )
  assert.equal(
    directiveFor('dependabot', 'recreate')?.command,
    '@dependabot recreate',
  )
})

test('directiveFor returns undefined for unsupported intents, note-only bots, and unknown bots', () => {
  assert.equal(directiveFor('coderabbitai', 'merge'), undefined)
  assert.equal(directiveFor('copilot', 'rerun-review'), undefined)
  assert.equal(directiveFor('renovate[bot]', 'rebase'), undefined)
  assert.equal(directiveFor('unknown-bot[bot]', 'close'), undefined)
})
