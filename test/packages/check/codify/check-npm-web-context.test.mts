import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  checkNpmWebContext,
  checkNpmWebContextSource,
} from '../../../../packages/check/codify/check-npm-web-context.mts'

test('checkNpmWebContextSource flags DOM-only npm access scraping and uncancellable handoffs', () => {
  const domOnly = checkNpmWebContextSource(
    '.vowen/scripts/registry/npm/settings/trusted-publisher/browser.mts',
    'const rows = document.querySelectorAll(\'[id$="-repoInfo"]\')',
  )
  assert.deepEqual(
    domOnly.map(v => v.rule),
    ['npm-web-prefers-context'],
  )

  const withContext = checkNpmWebContextSource(
    '.vowen/scripts/registry/npm/settings/trusted-publisher/browser.mts',
    'import { readNpmAccessContext } from "../../web-context.mts"\nconst rows = document.querySelectorAll(\'[id$="-repoInfo"]\')',
  )
  assert.deepEqual(withContext, [])

  const uncancellable = checkNpmWebContextSource(
    '.vowen/scripts/npm/auth-browser-flow.mts',
    'await openNativeNpmGrantUrl(url, {})',
  )
  assert.deepEqual(
    uncancellable.map(v => v.rule),
    ['npm-handoff-must-be-cancellable'],
  )

  const unredacted = checkNpmWebContextSource(
    '.vowen/scripts/registry/npm/web-context.mts',
    'export function readNpmWebContext() { return rawCtx }',
  )
  assert.deepEqual(
    unredacted.map(v => v.rule),
    ['npm-web-context-must-redact'],
  )

  const noMfa = checkNpmWebContextSource(
    '.vowen/scripts/registry/npm/placeholder.mts',
    'export async function runPlaceholder() {}',
  )
  assert.deepEqual(
    noMfa.map(v => v.rule),
    ['npm-placeholder-enforces-mfa-publish'],
  )

  assert.equal(checkNpmWebContext().ok, true)
})
