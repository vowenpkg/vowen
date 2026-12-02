import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const repoRoot = path.resolve(import.meta.dirname, '../../../../../../../../..')
const sharedDir = path.join(
  repoRoot,
  'packages/ai/catalog/hooks/vowen/_shared',
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(
        '/template/base/conditional/cargo/.claude/hooks/vowen/',
      ) &&
      specifier.startsWith('../_shared/')
    ) {
      const target = path.join(sharedDir, specifier.slice('../_shared/'.length))
      return { shortCircuit: true, url: pathToFileURL(target).href }
    }
    return nextResolve(specifier, context)
  },
})

const {
  cargoSubcommand,
  check,
  checkCargoLock,
  checkCargoManifestEdit,
  findUnlockedCargoInvocations,
  hook,
  touchesCargoDependencySurface,
} =
  await import('../../../../../../../../../template/base/conditional/cargo/.claude/hooks/vowen/cargo-locked-guard/index.mts')

test('re-exports policy helpers and exposes hook metadata', () => {
  assert.equal(cargoSubcommand(['+stable', 'build']), 'build')
  assert.equal(
    touchesCargoDependencySurface('Cargo.toml', '[dependencies]\nserde = "1"'),
    true,
  )
  assert.deepEqual(hook.event, ['PreToolUse', 'PostToolUse'])
  assert.deepEqual(hook.matcher, ['Bash', 'Edit', 'MultiEdit', 'Write'])
  assert.equal(hook.scope, 'convention')
  assert.equal(hook.type, 'guard')
})

test('findUnlockedCargoInvocations and checkCargoLock detect unlocked cargo commands', () => {
  assert.deepEqual(
    findUnlockedCargoInvocations('cargo test --locked && cargo build'),
    [{ subcommand: 'build' }],
  )
  assert.equal(checkCargoLock('cargo test --locked && cargo update'), undefined)

  const verdict = checkCargoLock('cargo test && cargo build && cargo test')
  assert.equal(verdict?.kind, 'block')
  assert.equal(
    verdict?.message,
    'cargo-locked-guard: Cargo test, build needs --locked. Add it before --; use cargo update for an intentional lockfile refresh.',
  )
})

test('checkCargoManifestEdit notifies on Cargo.toml dependency surface edits only', () => {
  assert.equal(
    checkCargoManifestEdit('Cargo.toml', 'version = "0.1.0"'),
    undefined,
  )
  const verdict = checkCargoManifestEdit(
    'Cargo.toml',
    '[dependencies]\nserde = "1.0"',
  )
  assert.equal(verdict?.kind, 'notify')
  assert.match(verdict?.message ?? '', /cargo-locked-guard: Cargo dependencies/)
})

test('check and hook.invoke enforce lock and manifest rules in vowen repos only', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-locked-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const vowenRepo = path.join(dir, 'vowen-repo')
  mkdirSync(path.join(vowenRepo, '.config', 'vowen'), { recursive: true })
  const foreignRepo = path.join(dir, 'foreign-repo')
  mkdirSync(path.join(foreignRepo, '.git'), { recursive: true })

  const vowenBash = await check({
    tool_name: 'Bash',
    tool_input: { command: `cd ${JSON.stringify(vowenRepo)} && cargo build` },
  })
  assert.equal(vowenBash?.kind, 'block')

  const foreignBash = await check({
    tool_name: 'Bash',
    tool_input: { command: `cd ${JSON.stringify(foreignRepo)} && cargo build` },
  })
  assert.equal(foreignBash, undefined)

  const writeVerdict = await check({
    tool_name: 'Write',
    tool_input: {
      file_path: path.join(vowenRepo, 'Cargo.toml'),
      content: '[dependencies]\nserde = "1.0"',
    },
  })
  assert.equal(writeVerdict?.kind, 'notify')

  const editAllow = await check({
    tool_name: 'Edit',
    tool_input: {
      file_path: path.join(vowenRepo, 'Cargo.toml'),
      new_string: 'edition = "2024"',
    },
  })
  assert.equal(editAllow, undefined)

  assert.equal(
    await hook.invoke({
      tool_name: 'Bash',
      tool_input: {
        command: `cd ${JSON.stringify(foreignRepo)} && cargo test`,
      },
    }),
    undefined,
  )
  const hookBlock = await hook.invoke({
    tool_name: 'Bash',
    tool_input: { command: `cd ${JSON.stringify(vowenRepo)} && cargo test` },
  })
  assert.equal(hookBlock?.kind, 'block')
})
