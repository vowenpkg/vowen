import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isAgentEnvironment } from '../../template/base/universal/.config/vowen/lib/agent-env.mts'
import { errorMessage } from '../../template/base/universal/scripts/vowen/errors/message.mts'
import { envAsBoolean } from '../../template/base/universal/scripts/vowen/paths/runtime.mts'
import {
  isAlreadySorted,
  stringComparator,
} from '../../template/base/universal/.config/vowen/oxlint-plugin/lib/comparators.mts'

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
    '../../template/base/universal/scripts/vowen',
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
    if (
      /@fleet\/lib-stable\/(?:errors\/message|process\/spawn\/(?:child|errors|types))/.test(
        source,
      )
    ) {
      return [path.relative(root, file)]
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
