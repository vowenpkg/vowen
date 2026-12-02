import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  ADAPTERS,
  POINTER_BODY,
  renderAdapterCopy,
} from '../../../../../.vowen/scripts/gen/harness-adapters/catalog.mts'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..')

test('POINTER_BODY points to AGENTS.md and CLAUDE.md', () => {
  assert.match(POINTER_BODY, /^# Engineering rules\n\n/u)
  assert.match(POINTER_BODY, /\.\/AGENTS\.md/u)
  assert.match(POINTER_BODY, /\.\/CLAUDE\.md/u)
})

test('ADAPTERS defines expected file, symlink, and copy adapters', () => {
  const byDest = new Map(ADAPTERS.map(adapter => [adapter.dest, adapter]))

  const claude = byDest.get('CLAUDE.md')
  assert.ok(claude)
  assert.equal(claude.kind, 'file')
  assert.ok(claude.content.startsWith(POINTER_BODY))
  assert.match(claude.content, /@AGENTS\.md/u)

  const cursor = byDest.get('.cursor/rules/socket.mdc')
  assert.ok(cursor)
  assert.equal(cursor.kind, 'file')
  assert.match(cursor.content, /^---\n/u)
  assert.match(cursor.content, /alwaysApply: true/u)
  assert.match(cursor.content, /@AGENTS\.md/u)

  const kiro = byDest.get('.kiro/steering/socket.md')
  assert.ok(kiro)
  assert.equal(kiro.kind, 'file')
  assert.match(kiro.content, /^---\n/u)
  assert.match(kiro.content, /inclusion: always/u)

  for (const symlinkDest of [
    '.clinerules/socket.md',
    '.github/copilot-instructions.md',
    '.windsurf/rules/socket.md',
  ]) {
    const adapter = byDest.get(symlinkDest)
    assert.ok(adapter)
    assert.equal(adapter.kind, 'symlink')
  }

  for (const copyDest of [
    '.opencode/_shared/opencode/server.mts',
    '.opencode/_shared/opencode/tool.mts',
    '.opencode/plugins/vowen-guards.ts',
  ]) {
    const adapter = byDest.get(copyDest)
    assert.ok(adapter)
    assert.equal(adapter.kind, 'copy')
    assert.equal(existsSync(adapter.src), true)
    assert.equal(path.join(REPO_ROOT, adapter.sourceRel), adapter.src)
  }
})

test('renderAdapterCopy returns source unchanged when replacements are absent', () => {
  const serverAdapter = ADAPTERS.find(
    adapter =>
      adapter.kind === 'copy' &&
      adapter.dest === '.opencode/_shared/opencode/server.mts',
  )
  assert.ok(serverAdapter && serverAdapter.kind === 'copy')
  assert.equal(serverAdapter.replacements, undefined)

  const sample = 'export const value = 1\n'
  assert.equal(renderAdapterCopy(serverAdapter, sample), sample)
})

test('renderAdapterCopy applies all configured replacements literally', () => {
  const guardsAdapter = ADAPTERS.find(
    adapter =>
      adapter.kind === 'copy' &&
      adapter.dest === '.opencode/plugins/vowen-guards.ts',
  )
  assert.ok(guardsAdapter && guardsAdapter.kind === 'copy')

  const realSource = readFileSync(guardsAdapter.src, 'utf8')
  const rendered = renderAdapterCopy(guardsAdapter, realSource)
  assert.doesNotMatch(rendered, /from '\.\.\/\.\.\/paths\/util\.mts'/u)
  assert.doesNotMatch(rendered, /from '\.\.\/\.\.\/cli\/terminal-link\.mts'/u)
  assert.doesNotMatch(rendered, /from '\.\.\/\.\.\/cross-cli\/util\.mts'/u)
  assert.match(
    rendered,
    /from '\.\.\/\.\.\/\.vowen\/scripts\/paths\/util\.mts'/u,
  )
  assert.match(
    rendered,
    /from '\.\.\/\.\.\/\.vowen\/scripts\/cli\/terminal-link\.mts'/u,
  )
  assert.match(
    rendered,
    /from '\.\.\/\.\.\/\.vowen\/scripts\/cross-cli\/util\.mts'/u,
  )

  const synthetic = renderAdapterCopy(
    {
      dest: 'dest.ts',
      kind: 'copy',
      replacements: [
        { from: 'A', to: '$&B' },
        { from: 'B', to: 'C' },
      ],
      sourceRel: 'src.ts',
      src: 'src.ts',
    },
    'A',
  )
  assert.equal(synthetic, '$&C')
})
