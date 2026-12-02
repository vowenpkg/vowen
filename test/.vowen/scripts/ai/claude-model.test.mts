import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const defaultClaudeHome = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-claude-model-home-'),
)
;(globalThis as Record<PropertyKey, unknown>)[
  Symbol.for('vowen.claude-model.test.home')
] = defaultClaudeHome

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/claude-model.mts'),
).href
const RUNTIME_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'paths/runtime.mts'),
).href
const MOCK_QUERY = '?claude-model-mock=1'

const WRAPPER_SOURCE = `
import * as real from '${RUNTIME_URL}'
export const CLAUDE_HOME = globalThis[Symbol.for('vowen.claude-model.test.home')]
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RUNTIME_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${RUNTIME_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  ANTHROPIC_FAMILIES,
  CLAUDE_MODELS,
  claudeSettingsPath,
  parseClaudeModel,
  readClaudeModel,
  withClaudeModel,
  writeClaudeModel,
} = await import('../../../../.vowen/scripts/ai/claude-model.mts')

describe('claude-model', () => {
  after(() => {
    rmSync(defaultClaudeHome, { recursive: true, force: true })
  })

  it('exports canonical Anthropic families and ordered Claude models', () => {
    assert.deepEqual(ANTHROPIC_FAMILIES, ['fable', 'opus', 'sonnet', 'haiku'])
    assert.deepEqual(CLAUDE_MODELS, ['opus', 'sonnet', 'haiku', 'fable'])
  })

  it('resolves settings.json path with fallback to CLAUDE_HOME', () => {
    assert.equal(
      claudeSettingsPath(),
      path.join(defaultClaudeHome, 'settings.json'),
    )
    assert.equal(
      claudeSettingsPath('/custom/claude'),
      path.join('/custom/claude', 'settings.json'),
    )
    assert.equal(
      claudeSettingsPath(''),
      path.join(defaultClaudeHome, 'settings.json'),
    )
  })

  it('parses only a non-empty top-level model key', () => {
    assert.equal(
      parseClaudeModel(
        '{\n  "model": "opus",\n  "nested": {\n    "model": "haiku"\n  }\n}\n',
      ),
      'opus',
    )
    assert.equal(parseClaudeModel('{\n  "model" : "sonnet"\n}'), 'sonnet')
    assert.equal(parseClaudeModel('{\n  "model": ""\n}'), undefined)
    assert.equal(
      parseClaudeModel('{\n  "nested": {\n    "model": "haiku"\n  }\n}'),
      undefined,
    )
    assert.equal(parseClaudeModel('{}'), undefined)
  })

  it('reads configured model from explicit and default settings paths', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-read-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const settingsFile = path.join(dir, 'settings.json')
    assert.equal(readClaudeModel(settingsFile), undefined)

    writeFileSync(settingsFile, '{\n  "model": "sonnet"\n}\n', 'utf8')
    assert.equal(readClaudeModel(settingsFile), 'sonnet')

    // Missing default file returns undefined, then populated default file is read.
    rmSync(path.join(defaultClaudeHome, 'settings.json'), { force: true })
    assert.equal(readClaudeModel(), undefined)
    writeFileSync(
      path.join(defaultClaudeHome, 'settings.json'),
      '{\n  "model": "opus"\n}\n',
      'utf8',
    )
    assert.equal(readClaudeModel(), 'opus')
  })

  it('splices top-level model without altering surrounding bytes', () => {
    const doc = [
      '{',
      '  "nested": {',
      '    "model": "keep-nested"',
      '  },',
      '  "model": "sonnet",',
      '  "permissions": { "allow": [] }',
      '}',
      '',
    ].join('\n')

    assert.equal(
      withClaudeModel(doc, 'opus'),
      doc.replace('"model": "sonnet"', '"model": "opus"'),
    )
    assert.equal(
      withClaudeModel('{\n  "nested": {\n    "model": "haiku"\n  }\n}', 'opus'),
      undefined,
    )
  })

  it('writes updated model atomically and returns false for no-ops or errors', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-write-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const settingsFile = path.join(dir, 'settings.json')
    assert.equal(writeClaudeModel('opus', settingsFile), false)

    writeFileSync(
      settingsFile,
      '{\n  "nested": {\n    "model": "haiku"\n  }\n}\n',
      'utf8',
    )
    assert.equal(writeClaudeModel('opus', settingsFile), false)

    const initial =
      '{\n  "model": "sonnet",\n  "nested": {\n    "model": "haiku"\n  }\n}\n'
    writeFileSync(settingsFile, initial, 'utf8')
    assert.equal(writeClaudeModel('sonnet', settingsFile), false)
    assert.equal(writeClaudeModel('opus', settingsFile), true)
    assert.equal(
      readFileSync(settingsFile, 'utf8'),
      '{\n  "model": "opus",\n  "nested": {\n    "model": "haiku"\n  }\n}\n',
    )

    // Default target path write uses mocked CLAUDE_HOME.
    writeFileSync(
      path.join(defaultClaudeHome, 'settings.json'),
      '{\n  "model": "opus"\n}\n',
      'utf8',
    )
    assert.equal(writeClaudeModel('haiku'), true)
    assert.equal(readClaudeModel(), 'haiku')

    // Force scratch write failure by placing a directory at the scratch path.
    mkdirSync(`${settingsFile}.${process.pid}.tmp`)
    assert.equal(writeClaudeModel('fable', settingsFile), false)
  })
})
