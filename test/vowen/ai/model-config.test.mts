import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  ANTHROPIC_FAMILIES,
  CLAUDE_MODELS,
  claudeSettingsPath,
  parseClaudeModel,
  readClaudeModel,
  withClaudeModel,
  writeClaudeModel,
} from '../../../.vowen/scripts/ai/claude-model.mts'
import {
  CODEX_MODELS,
  codexConfigPath,
  parseCodexModel,
  readCodexModel,
  withCodexModel,
  writeCodexModel,
} from '../../../.vowen/scripts/ai/codex-model.mts'

const fixtures: string[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true })
  }
})

function fixtureFile(name: string, content: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-model-'))
  fixtures.push(dir)
  const target = path.join(dir, name)
  writeFileSync(target, content)
  return target
}

describe('Claude model configuration', () => {
  it('keeps one canonical family list and puts Fable last in the cycle', () => {
    assert.deepEqual(CLAUDE_MODELS, ['opus', 'sonnet', 'haiku', 'fable'])
    assert.deepEqual(ANTHROPIC_FAMILIES, ['fable', 'opus', 'sonnet', 'haiku'])
  })

  it('resolves the settings path under the supplied home', () => {
    assert.equal(claudeSettingsPath('/home/test'), '/home/test/settings.json')
  })

  it('reads and replaces only the root model while preserving other bytes', () => {
    const json =
      '{\n  "model": "opus",\n  "nested": {\n    "model": "haiku"\n  }\n}\n'
    assert.equal(parseClaudeModel(json), 'opus')
    assert.equal(parseClaudeModel('{"model":"opus"}'), undefined)
    assert.equal(parseClaudeModel('{\n  "model": ""\n}'), undefined)
    assert.equal(
      withClaudeModel(json, 'sonnet'),
      json.replace('"opus"', '"sonnet"'),
    )
    assert.equal(
      withClaudeModel('{\n  "nested": {\n    "model": "opus"\n  }\n}', 'haiku'),
      undefined,
    )
  })

  it('reads missing settings as the client default and writes atomically when present', () => {
    const missing = path.join(
      os.tmpdir(),
      `vowen-no-claude-${process.pid}.json`,
    )
    assert.equal(readClaudeModel(missing), undefined)
    const target = fixtureFile('settings.json', '{\n  "model": "opus"\n}\n')
    assert.equal(readClaudeModel(target), 'opus')
    assert.equal(writeClaudeModel('haiku', target), true)
    assert.equal(JSON.parse(readFileSync(target, 'utf8')).model, 'haiku')
    assert.equal(writeClaudeModel('haiku', target), false)
  })
})

describe('Codex model configuration', () => {
  it('exposes the supported model cycle and config path', () => {
    assert.deepEqual(CODEX_MODELS, ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6-sol'])
    assert.equal(codexConfigPath('/home/test'), '/home/test/config.toml')
  })

  it('reads only a top-level model assignment', () => {
    assert.equal(parseCodexModel('model = "gpt-6-sol"\n'), 'gpt-6-sol')
    assert.equal(parseCodexModel("model='gpt-6-sol'\n"), 'gpt-6-sol')
    assert.equal(parseCodexModel('[model]\nmodel = "nested"\n'), undefined)
    assert.equal(parseCodexModel('model = ""\n'), undefined)
  })

  it('splices the top-level setting without rewriting tables', () => {
    const toml = 'model = "gpt-6-sol"\n\n[mcp]\nserver = "keep"\n'
    assert.equal(parseCodexModel(toml), 'gpt-6-sol')
    assert.equal(
      withCodexModel(toml, 'gpt-6-luna'),
      toml.replace('gpt-6-sol', 'gpt-6-luna'),
    )
    assert.equal(
      withCodexModel('[mcp]\nmodel = "nested"\n', 'gpt-6-luna'),
      undefined,
    )
  })

  it('reads absent config as default and writes the selected model', () => {
    const missing = path.join(os.tmpdir(), `vowen-no-codex-${process.pid}.toml`)
    assert.equal(readCodexModel(missing), undefined)
    const target = fixtureFile(
      'config.toml',
      'model = "gpt-6-sol"\n[mcp]\nserver = "keep"\n',
    )
    assert.equal(readCodexModel(target), 'gpt-6-sol')
    assert.equal(writeCodexModel('gpt-6.1-terra', target), true)
    assert.match(readFileSync(target, 'utf8'), /^model = "gpt-6\.1-terra"/u)
    assert.equal(writeCodexModel('gpt-6.1-terra', target), false)
  })
})
