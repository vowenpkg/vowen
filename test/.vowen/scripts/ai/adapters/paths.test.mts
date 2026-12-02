import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  GENERATED_AI_ADAPTER_PATHS,
  isGeneratedAiAdapterPath,
} from '../../../../../.vowen/scripts/ai/adapters/paths.mts'

describe('generated AI adapter paths', () => {
  it('lists every generated adapter path except AGENTS.md', () => {
    assert.equal(GENERATED_AI_ADAPTER_PATHS.includes('AGENTS.md'), false)
    assert.equal(GENERATED_AI_ADAPTER_PATHS.includes('CLAUDE.md'), true)
    assert.equal(
      GENERATED_AI_ADAPTER_PATHS.includes('.codex/config.toml'),
      true,
    )
    assert.equal(GENERATED_AI_ADAPTER_PATHS.includes('.codex/hooks.json'), true)
    assert.equal(GENERATED_AI_ADAPTER_PATHS.includes('opencode.json'), true)
    for (const destination of GENERATED_AI_ADAPTER_PATHS) {
      assert.equal(isGeneratedAiAdapterPath(destination), true, destination)
    }
  })

  it('recognizes reserved roots and descendants while excluding .github root', () => {
    for (const root of [
      '.clinerules',
      '.codex',
      '.cursor',
      '.kiro',
      '.opencode',
      '.windsurf',
    ]) {
      assert.equal(isGeneratedAiAdapterPath(root), true, root)
      assert.equal(
        isGeneratedAiAdapterPath(`${root}/custom-entry.txt`),
        true,
        `${root}/custom-entry.txt`,
      )
    }
    assert.equal(isGeneratedAiAdapterPath('.github'), false)
    assert.equal(isGeneratedAiAdapterPath('.github/workflows/ci.yml'), false)
    assert.equal(
      isGeneratedAiAdapterPath('.github/copilot-instructions.md'),
      true,
    )
  })

  it('normalizes separators and relative segments before matching', () => {
    assert.equal(isGeneratedAiAdapterPath('.codex\\config.toml'), true)
    assert.equal(isGeneratedAiAdapterPath('nested/../.codex/config.toml'), true)
    assert.equal(isGeneratedAiAdapterPath('./CLAUDE.md'), true)
  })

  it('strips known template root prefixes before matching', () => {
    assert.equal(
      isGeneratedAiAdapterPath(
        'template/base/conditional/claude/.codex/config.toml',
      ),
      true,
    )
    assert.equal(
      isGeneratedAiAdapterPath('template/base/conditional/claude/src/app.mts'),
      false,
    )
    assert.equal(
      isGeneratedAiAdapterPath('template/base/universal/CLAUDE.md'),
      true,
    )
    assert.equal(
      isGeneratedAiAdapterPath('template/preset/default/opencode.json'),
      true,
    )
    assert.equal(
      isGeneratedAiAdapterPath(
        'template/generated/default/.cursor/rules/socket.mdc',
      ),
      true,
    )
    assert.equal(
      isGeneratedAiAdapterPath('template/overrides/custom/.codex/hooks.json'),
      true,
    )
    assert.equal(
      isGeneratedAiAdapterPath('template/custom/.codex/config.toml'),
      false,
    )
    assert.equal(isGeneratedAiAdapterPath('template'), false)
  })

  it('rejects non-adapter paths, absolute paths, and parent traversals', () => {
    assert.equal(isGeneratedAiAdapterPath('src/index.mts'), false)
    assert.equal(isGeneratedAiAdapterPath('AGENTS.md'), false)
    assert.equal(isGeneratedAiAdapterPath('../.codex/config.toml'), false)
    assert.equal(isGeneratedAiAdapterPath('..'), false)
    assert.equal(isGeneratedAiAdapterPath('/.codex/config.toml'), false)
    assert.equal(isGeneratedAiAdapterPath('/CLAUDE.md'), false)
  })
})
