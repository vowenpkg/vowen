import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isAgentEnvironment } from '../../../.config/lib/agent-env.mts'
import {
  errorMessage,
  errorWithCause,
} from '../../../.vowen/scripts/errors/message.mts'
import { envAsBoolean } from '../../../.vowen/scripts/env/boolean.mts'
import {
  isAlreadySorted,
  stringComparator,
} from '../../../.config/oxlint-plugin/lib/comparators.mts'

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return sourceFiles(file)
    }
    return entry.name.endsWith('.mts') ? [file] : []
  })
}

test('agent environment detection uses the Vowen-supported environment signals', () => {
  assert.equal(isAgentEnvironment({}), false)
  assert.equal(isAgentEnvironment({ CLAUDECODE: '1' }), true)
  assert.equal(isAgentEnvironment({ CURSOR_AGENT: '1' }), true)
  assert.equal(isAgentEnvironment({ CODEX_CLI: '1' }), true)
  assert.equal(isAgentEnvironment({ GITHUB_COPILOT: '1' }), true)
})

test('runtime scripts use Vowen-local helpers for errors and processes', () => {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../.vowen/scripts',
  )
  const files = sourceFiles(root)
  const imports = files.flatMap(file => {
    const source = readFileSync(file, 'utf8')
    const processImports = [
      ...source.matchAll(
        /(?:from\s+|import\()\s*['"]([^'"]*\/process\/child-process\.mts)['"]/g,
      ),
    ].map(match => match[1])
    for (const specifier of processImports) {
      assert.ok(
        existsSync(path.resolve(path.dirname(file), specifier)),
        `${path.relative(root, file)} cannot resolve ${specifier}`,
      )
    }
    const specifiers = [
      ...source.matchAll(
        /import\s+\{\s*errorMessage\s*\}\s+from\s+['"]([^'"]+)['"]/g,
      ),
    ]
      .map(match => match[1])
      .filter(specifier => specifier.endsWith('/errors/message.mts'))
    for (const specifier of specifiers) {
      assert.ok(
        existsSync(path.resolve(path.dirname(file), specifier)),
        `${path.relative(root, file)} cannot resolve ${specifier}`,
      )
    }
    return []
  })

  test('runtime and configuration sources are not left in retired locations', () => {
    const repositoryRoot = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../..',
    )
    for (const retired of [
      'template/base/universal/scripts/vowen',
      'template/base/universal/.config/vowen',
      '.config/vowen',
    ]) {
      assert.equal(
        existsSync(path.join(repositoryRoot, retired)),
        false,
        `${retired} is a retired runtime/configuration location`,
      )
    }
    assert.equal(
      existsSync(path.join(repositoryRoot, '.vowen/scripts/env/boolean.mts')),
      true,
    )
    assert.equal(
      existsSync(path.join(repositoryRoot, '.vowen/scripts/fs/safe.mts')),
      true,
    )
  })
  assert.deepEqual(imports, [])
})

test('natural string ordering remains case-insensitive and numeric-aware', () => {
  assert.ok(stringComparator('item2', 'item10') < 0)
  assert.ok(stringComparator('apple', 'Mango') < 0)
  assert.equal(isAlreadySorted(['item1', 'item2', 'item10']), true)
  assert.equal(isAlreadySorted(['item1', 'item10', 'item2']), false)
})

test('environment boolean parsing treats unset, zero, and false values as false', () => {
  assert.equal(envAsBoolean(undefined), false)
  assert.equal(envAsBoolean('0'), false)
  assert.equal(envAsBoolean('false'), false)
  assert.equal(envAsBoolean('yes'), true)
  assert.equal(envAsBoolean('TRUE'), true)
})

test('error messages retain causes and normalize unknown values', () => {
  const error = new Error('outer', { cause: new Error('inner') })
  assert.equal(errorMessage(error), 'outer: inner')
  assert.equal(errorMessage(undefined), 'Unknown error')
  assert.equal(errorMessage({}), 'Unknown error')
  assert.equal(errorMessage('failure'), 'failure')
})

test('errorWithCause preserves Error and non-Error causes', () => {
  const cause = new Error('root cause')
  const wrapped = errorWithCause('request failed', cause)
  assert.equal(wrapped.message, 'request failed')
  assert.equal(wrapped.cause, cause)
  assert.equal(errorMessage(wrapped), 'request failed: root cause')

  const thrown = { code: 'EPIPE' }
  assert.equal(errorWithCause('process failed', thrown).cause, thrown)
})
