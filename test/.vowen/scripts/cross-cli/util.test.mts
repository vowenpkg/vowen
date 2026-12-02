import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CODEX_TOOL_NAMES,
  findAdapterRoot,
  normalizeToolInput,
  normalizeToolName,
  normalizeToolWorkingDir,
} from '../../../../.vowen/scripts/cross-cli/util.mts'

test('CODEX_TOOL_NAMES maps Codex tool aliases to canonical names', () => {
  assert.equal(CODEX_TOOL_NAMES['exec_command'], 'Bash')
  assert.equal(CODEX_TOOL_NAMES['functions.exec_command'], 'Bash')
  assert.equal(
    CODEX_TOOL_NAMES['functions.request_user_input'],
    'AskUserQuestion',
  )
  assert.equal(
    CODEX_TOOL_NAMES['functions.request_user_input_async'],
    'AskUserQuestion',
  )
  assert.equal(CODEX_TOOL_NAMES['local_shell'], 'Bash')
  assert.equal(CODEX_TOOL_NAMES['shell'], 'Bash')
  assert.equal(CODEX_TOOL_NAMES['unified_exec'], 'Bash')
})

test('findAdapterRoot locates nearest ancestor .git or falls back to resolved input', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cross-cli-util-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const repoDir = path.join(root, 'repo')
  const nestedDir = path.join(repoDir, 'a', 'b', 'c')
  mkdirSync(path.join(repoDir, '.git'), { recursive: true })
  mkdirSync(nestedDir, { recursive: true })

  assert.equal(findAdapterRoot(repoDir), repoDir)
  assert.equal(findAdapterRoot(nestedDir), repoDir)

  // Path without .git reaches filesystem root and falls back to path.resolve(from).
  const noGitDir = path.join(root, 'no-git', 'sub')
  mkdirSync(noGitDir, { recursive: true })
  assert.equal(findAdapterRoot(noGitDir), path.resolve(noGitDir))

  // Path deeper than 64 hops without .git hits the max-hops fallback.
  let deepDir = path.join(root, 'deep')
  for (let i = 0; i < 66; i += 1) {
    deepDir = path.join(deepDir, 'd')
  }
  mkdirSync(deepDir, { recursive: true })
  assert.equal(findAdapterRoot(deepDir), path.resolve(deepDir))
})

test('normalizeToolInput adapts apply_patch, Bash, file tools, and unknown tools', () => {
  assert.deepEqual(normalizeToolInput('apply_patch', '*** Begin Patch'), {
    input: '*** Begin Patch',
  })
  assert.deepEqual(
    normalizeToolInput('apply_patch', { extra: 1, patch: '*** Begin Patch' }),
    { extra: 1, input: '*** Begin Patch', patch: '*** Begin Patch' },
  )
  assert.deepEqual(normalizeToolInput('apply_patch', { extra: 1 }), {
    extra: 1,
  })
  assert.deepEqual(normalizeToolInput('apply_patch', null), {})

  assert.deepEqual(
    normalizeToolInput('Bash', { command: 'ls', workdir: 'packages/app' }),
    { command: 'ls', cwd: 'packages/app', workdir: 'packages/app' },
  )
  assert.deepEqual(normalizeToolInput('Bash', { cmd: 'pwd' }), {
    cmd: 'pwd',
    command: 'pwd',
  })
  assert.deepEqual(normalizeToolInput('Bash', undefined), {})

  for (const tool of ['Edit', 'Read', 'Write']) {
    assert.deepEqual(
      normalizeToolInput(tool, { path: 'src/index.ts', extra: true }),
      { extra: true, file_path: 'src/index.ts', path: 'src/index.ts' },
    )
    assert.deepEqual(normalizeToolInput(tool, { file_path: 'a.ts' }), {
      file_path: 'a.ts',
    })
  }

  assert.deepEqual(normalizeToolInput('Grep', { pattern: 'foo' }), {
    pattern: 'foo',
  })
  assert.deepEqual(normalizeToolInput('Grep', 'raw'), {})
})

test('normalizeToolWorkingDir resolves Bash cwd and leaves other tools unchanged', () => {
  assert.equal(
    normalizeToolWorkingDir('/repo', 'Bash', { cwd: 'sub/dir' }),
    path.resolve('/repo', 'sub/dir'),
  )
  assert.equal(
    normalizeToolWorkingDir('/repo', 'Bash', { cwd: '/other' }),
    path.resolve('/repo', '/other'),
  )
  assert.equal(normalizeToolWorkingDir('/repo', 'Bash', { cwd: '' }), '/repo')
  assert.equal(normalizeToolWorkingDir('/repo', 'Bash', { cwd: 123 }), '/repo')
  assert.equal(
    normalizeToolWorkingDir('/repo', 'Edit', { cwd: 'sub/dir' }),
    '/repo',
  )
})

test('normalizeToolName preserves mcp__ tools and translates Codex aliases', () => {
  assert.equal(
    normalizeToolName('mcp__github__create_issue'),
    'mcp__github__create_issue',
  )
  assert.equal(normalizeToolName('exec_command'), 'Bash')
  assert.equal(normalizeToolName('request_user_input'), 'AskUserQuestion')
  assert.equal(normalizeToolName('CustomTool'), 'CustomTool')
})
