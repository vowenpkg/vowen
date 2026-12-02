import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  TIER_EFFORT,
  TIER_MODEL,
} from '../../../../.vowen/scripts/ai-lint-fix/rule-guidance.mts'
import type { StalePatchKey } from '../../../../.vowen/scripts/update/patched-deps.mts'
import type {
  PatchReKeyDeps,
  PatchReKeyPlan,
} from '../../../../.vowen/scripts/update/patch-rekey.mts'

interface ClaudeFixCall {
  cwd: string
  effort: string
  model: string
  prompt: string
}

interface ClaudeMockState {
  calls: ClaudeFixCall[]
  result: {
    argv: readonly string[]
    exitCode: number
    stderr: string
    stdout: string
  }
}

const MOCK_KEY = Symbol.for('vowen.test.update.patchRekeyClaudeMocks')
const claudeMockState: ClaudeMockState = {
  calls: [],
  result: {
    argv: ['claude', '--print'],
    exitCode: 0,
    stderr: '',
    stdout: '',
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = claudeMockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:patch-rekey-claude') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.update.patchRekeyClaudeMocks')]
          export async function runClaudeFix(prompt, cwd, model, effort) {
            state.calls.push({ prompt, cwd, model, effort })
            return state.result
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/update/patch-rekey.mts') &&
      specifier === '../ai-lint-fix/claude.mts'
    ) {
      return { shortCircuit: true, url: 'mock:patch-rekey-claude' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildPatchPortPrompt,
  parsePatchIntent,
  parsePatchTargetPaths,
  parsePnpmPatchTempDir,
  planPatchReKeys,
  pnpmPatchFilename,
  pnpmPatchKey,
  readPortedFiles,
  reKeyStalePatches,
  removePatchKeyFromWorkspace,
  runPatchPort,
  verifyPortIntent,
} = await import('../../../../.vowen/scripts/update/patch-rekey.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetClaudeMock(): void {
  claudeMockState.calls = []
  claudeMockState.result = {
    argv: ['claude', '--print'],
    exitCode: 0,
    stderr: '',
    stdout: '',
  }
}

function makeStaleKey(overrides: Partial<StalePatchKey> = {}): StalePatchKey {
  return {
    name: 'example-pkg',
    patchFile: 'patches/repo/example-pkg@1.0.0.patch',
    patchKey: 'example-pkg@1.0.0',
    patchVersion: '1.0.0',
    pinnedVersions: ['2.0.0'],
    ...overrides,
  }
}

function createVirtualFs(initial: Record<string, string>): {
  files: Map<string, string>
  removed: string[]
  deps: Pick<PatchReKeyDeps, 'readFile' | 'removeFile' | 'writeFile'>
} {
  const files = new Map<string, string>(Object.entries(initial))
  const removed: string[] = []
  return {
    deps: {
      readFile(relPath: string): string {
        const value = files.get(relPath)
        if (value === undefined) {
          throw new Error(`ENOENT: ${relPath}`)
        }
        return value
      },
      removeFile(relPath: string): void {
        removed.push(relPath)
        files.delete(relPath)
      },
      writeFile(relPath: string, content: string): void {
        files.set(relPath, content)
      },
    },
    files,
    removed,
  }
}

function makeDeps(
  vfs: ReturnType<typeof createVirtualFs>,
  overrides: Partial<PatchReKeyDeps> = {},
): PatchReKeyDeps {
  return {
    detectStaleAfter: () => [],
    portPatch: async () => ({ ok: true }),
    readFile: vfs.deps.readFile,
    removeFile: vfs.deps.removeFile,
    runPnpmInstall: async () => ({ ok: true, output: '' }),
    runPnpmPatch: async () => ({
      ok: true,
      output: '',
      tempDir: '/tmp/patch-edit-dir',
    }),
    runPnpmPatchCommit: async () => ({ ok: true, output: '' }),
    skipAi: false,
    writeFile: vfs.deps.writeFile,
    ...overrides,
  }
}

test('pnpmPatchKey formats name@version', () => {
  assert.equal(pnpmPatchKey('lodash', '4.17.21'), 'lodash@4.17.21')
  assert.equal(
    pnpmPatchKey('@polka/url', '1.0.0-next.29'),
    '@polka/url@1.0.0-next.29',
  )
})

test('pnpmPatchFilename routes vowen-owned and repo-owned packages', () => {
  assert.equal(
    pnpmPatchFilename('@polka/url', '1.0.0-next.30'),
    'patches/vowen/@polka__url@1.0.0-next.30.patch',
  )
  assert.equal(
    pnpmPatchFilename('@scope/custom', '2.1.0'),
    'patches/repo/@scope__custom@2.1.0.patch',
  )
  assert.equal(
    pnpmPatchFilename('lodash', '4.17.21'),
    'patches/repo/lodash@4.17.21.patch',
  )
})

test('removePatchKeyFromWorkspace removes bare, single-quoted, and double-quoted keys only inside patchedDependencies', () => {
  const yaml = [
    'overrides:',
    '  foo@1.0.0: 1.0.0',
    '',
    'patchedDependencies:   ',
    '  # keep comment',
    '',
    "  'unclosed-quote",
    "  'closed' trailing",
    '  malformed-without-colon',
    '  foo@1.0.0: patches/repo/foo@1.0.0.patch',
    "  '@scope/bar@1.2.3': patches/repo/@scope__bar@1.2.3.patch",
    '  "@scope/baz@2.0.0": patches/repo/@scope__baz@2.0.0.patch',
    '',
    'catalog:',
    '  foo@1.0.0: 1.0.0',
  ].join('\r\n')

  const bare = removePatchKeyFromWorkspace(yaml, 'foo@1.0.0')
  assert.equal(bare.removed, true)
  assert.match(bare.text, /overrides:\n {2}foo@1\.0\.0: 1\.0\.0/)
  assert.match(bare.text, /catalog:\n {2}foo@1\.0\.0: 1\.0\.0/)
  assert.doesNotMatch(bare.text, /patches\/repo\/foo@1\.0\.0\.patch/)

  const singleQuoted = removePatchKeyFromWorkspace(
    bare.text,
    '@scope/bar@1.2.3',
  )
  assert.equal(singleQuoted.removed, true)
  assert.doesNotMatch(singleQuoted.text, /@scope__bar@1\.2\.3/)

  const doubleQuoted = removePatchKeyFromWorkspace(
    singleQuoted.text,
    '@scope/baz@2.0.0',
  )
  assert.equal(doubleQuoted.removed, true)
  assert.doesNotMatch(doubleQuoted.text, /@scope__baz@2\.0\.0/)

  const missing = removePatchKeyFromWorkspace(doubleQuoted.text, 'nope@0.0.1')
  assert.equal(missing.removed, false)
  assert.equal(missing.text, doubleQuoted.text)
})

test('planPatchReKeys splits single-target plans from ambiguous keys', () => {
  const stale: StalePatchKey[] = [
    makeStaleKey({
      name: '@polka/url',
      patchFile: 'patches/vowen/@polka__url@1.0.0-next.29.patch',
      patchKey: '@polka/url@1.0.0-next.29',
      patchVersion: '1.0.0-next.29',
      pinnedVersions: ['1.0.0-next.29', '1.0.0-next.30', '1.0.0-next.30'],
    }),
    makeStaleKey({
      name: 'multi-pin',
      patchVersion: '1.0.0',
      pinnedVersions: ['2.0.0', '3.0.0'],
    }),
    makeStaleKey({
      name: 'same-only',
      patchVersion: '1.0.0',
      pinnedVersions: ['1.0.0'],
    }),
  ]

  const result = planPatchReKeys(stale)
  assert.deepEqual(result.plans, [
    {
      name: '@polka/url',
      newPatchPath: 'patches/vowen/@polka__url@1.0.0-next.30.patch',
      newVersion: '1.0.0-next.30',
      oldPatchPath: 'patches/vowen/@polka__url@1.0.0-next.29.patch',
      oldVersion: '1.0.0-next.29',
    },
  ])
  assert.deepEqual(
    result.ambiguous.map(k => k.name),
    ['multi-pin', 'same-only'],
  )
})

test('parsePnpmPatchTempDir extracts bare, quoted, and fallback folder paths', () => {
  assert.equal(
    parsePnpmPatchTempDir(
      'Once you are done, run:\n  pnpm patch-commit /tmp/pnpm-patch-abc\n',
    ),
    '/tmp/pnpm-patch-abc',
  )
  assert.equal(
    parsePnpmPatchTempDir('Run pnpm patch-commit "/tmp/dir with spaces/edit"'),
    '/tmp/dir with spaces/edit',
  )
  assert.equal(
    parsePnpmPatchTempDir("Run pnpm patch-commit '/tmp/single-quoted'"),
    '/tmp/single-quoted',
  )
  assert.equal(
    parsePnpmPatchTempDir(
      'You can now edit the following folder: /tmp/fallback-folder\n',
    ),
    '/tmp/fallback-folder',
  )
  assert.equal(parsePnpmPatchTempDir('no patch dir mentioned'), undefined)
  assert.equal(parsePnpmPatchTempDir('pnpm patch-commit ""'), undefined)
})

test('parsePatchTargetPaths extracts deduplicated paths and ignores /dev/null', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts\t2026-01-01 00:00:00',
    '+++ b/src/a.ts',
    '+++ /dev/null',
    '+++ ',
    '+++ lib/b.js',
  ].join('\n')

  assert.deepEqual(parsePatchTargetPaths(patch), ['src/a.ts', 'lib/b.js'])
})

test('parsePatchIntent extracts additions and removals while skipping file headers', () => {
  const patch = [
    '--- a/index.js',
    '+++ b/index.js',
    '@@ -1,3 +1,3 @@',
    ' const keep = true',
    '-const oldVal = 1',
    '+const newVal = 2',
  ].join('\n')

  assert.deepEqual(parsePatchIntent(patch), {
    additions: ['const newVal = 2'],
    removals: ['const oldVal = 1'],
  })
})

test('verifyPortIntent checks significant additions/removals and ignores noise', () => {
  const patch = [
    '+++ b/src/index.js',
    '@@ -1,8 +1,8 @@',
    '-{',
    '-======',
    '-// removed comment',
    '-/* block comment',
    '-* doc line',
    '-const unsafeToken = input.raw',
    '-const unsafeToken = input.raw',
    '-const readdedLine = keepMe()',
    '+const readdedLine = keepMe()',
    '+const safeToken = escapeValue(input.raw)',
    '+}',
  ].join('\n')

  const okFiles = new Map([
    [
      'src/index.js',
      'const readdedLine = keepMe();\nconst   safeToken   =\n  escapeValue(input.raw);',
    ],
  ])
  assert.deepEqual(verifyPortIntent(patch, okFiles), {
    lingeringRemovals: [],
    missingAdditions: [],
    ok: true,
  })

  const badFiles = new Map([
    [
      'src/index.js',
      'const readdedLine = keepMe()\nconst unsafeToken = input.raw\nconst other = 1',
    ],
  ])
  assert.deepEqual(verifyPortIntent(patch, badFiles), {
    lingeringRemovals: ['const unsafeToken = input.raw'],
    missingAdditions: ['const safeToken = escapeValue(input.raw)'],
    ok: false,
  })
})

test('buildPatchPortPrompt renders target list or fallback hint', () => {
  const withTargets = buildPatchPortPrompt({
    name: 'demo',
    newVersion: '2.0.0',
    oldPatchText: '+++ b/lib/main.js\n+const x = 1',
    oldVersion: '1.0.0',
    tempDir: '/tmp/demo',
  })
  assert.match(withTargets, /Package: demo/)
  assert.match(withTargets, /Old version: 1\.0\.0/)
  assert.match(withTargets, /New version: 2\.0\.0/)
  assert.match(withTargets, /lib\/main\.js/)

  const withoutTargets = buildPatchPortPrompt({
    name: 'demo',
    newVersion: '2.0.0',
    oldPatchText: '+const x = 1',
    oldVersion: '1.0.0',
    tempDir: '/tmp/demo',
  })
  assert.match(withoutTargets, /\(read the patch headers below\)/)
})

test('readPortedFiles reads existing files and ignores missing targets', t => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'patch-rekey-read-'))
  t.after(() => rmSync(tempDir, { force: true, recursive: true }))

  mkdirSync(path.join(tempDir, 'src'), { recursive: true })
  writeFileSync(path.join(tempDir, 'src/a.js'), 'export const a = 1\n', 'utf8')

  const files = readPortedFiles(tempDir, ['src/a.js', 'src/missing.js'])
  assert.equal(files.size, 1)
  assert.equal(files.get('src/a.js'), 'export const a = 1\n')
})

test('runPatchPort invokes runClaudeFix at opus tier and verifies ported files', async t => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'patch-rekey-port-'))
  t.after(() => rmSync(tempDir, { force: true, recursive: true }))
  mkdirSync(path.join(tempDir, 'src'), { recursive: true })

  const patchText = [
    '+++ b/src/app.js',
    '@@ -1,1 +1,1 @@',
    '-const legacyBehavior = true',
    '+const hardenedBehavior = true',
  ].join('\n')

  const context = {
    name: 'app-pkg',
    newVersion: '2.0.0',
    oldPatchText: patchText,
    oldVersion: '1.0.0',
    tempDir,
  }

  // Non-zero exit code truncates stderr to 200 chars.
  resetClaudeMock()
  claudeMockState.result = {
    argv: ['claude'],
    exitCode: 2,
    stderr: 'x'.repeat(250),
    stdout: '',
  }
  const failedSpawn = await runPatchPort(context)
  assert.equal(failedSpawn.ok, false)
  assert.equal(
    failedSpawn.summary,
    `AI patch-port exited 2: ${'x'.repeat(200)}`,
  )
  assert.equal(claudeMockState.calls.length, 1)
  assert.equal(claudeMockState.calls[0]?.cwd, tempDir)
  assert.equal(claudeMockState.calls[0]?.model, TIER_MODEL['opus'])
  assert.equal(claudeMockState.calls[0]?.effort, TIER_EFFORT['opus'])

  // Missing addition only.
  resetClaudeMock()
  writeFileSync(path.join(tempDir, 'src/app.js'), 'const unrelated = 1', 'utf8')
  const missingOnly = await runPatchPort(context)
  assert.deepEqual(missingOnly, {
    ok: false,
    summary: 'port verification failed: 1 intended addition(s) missing',
  })

  // Lingering removal only.
  resetClaudeMock()
  writeFileSync(
    path.join(tempDir, 'src/app.js'),
    'const hardenedBehavior = true\nconst legacyBehavior = true',
    'utf8',
  )
  const lingeringOnly = await runPatchPort(context)
  assert.deepEqual(lingeringOnly, {
    ok: false,
    summary: 'port verification failed: 1 removal(s) still present',
  })

  // Both missing addition and lingering removal.
  resetClaudeMock()
  writeFileSync(
    path.join(tempDir, 'src/app.js'),
    'const legacyBehavior = true',
    'utf8',
  )
  const bothFailed = await runPatchPort(context)
  assert.deepEqual(bothFailed, {
    ok: false,
    summary:
      'port verification failed: 1 intended addition(s) missing; 1 removal(s) still present',
  })

  // Verified success.
  resetClaudeMock()
  writeFileSync(
    path.join(tempDir, 'src/app.js'),
    'const hardenedBehavior = true',
    'utf8',
  )
  const verified = await runPatchPort(context)
  assert.deepEqual(verified, { ok: true })
})

test('reKeyStalePatches short-circuits cleanly when skipAi is true', async () => {
  let touched = false
  const vfs = createVirtualFs({})
  const deps = makeDeps(vfs, {
    readFile: () => {
      touched = true
      return ''
    },
    skipAi: true,
  })

  const outcome = await reKeyStalePatches([makeStaleKey()], deps)
  assert.equal(touched, false)
  assert.equal(outcome.ok, false)
  assert.equal(outcome.skipped, true)
  assert.deepEqual(outcome.rekeyed, [])
  assert.equal(outcome.failed.length, 1)
  assert.equal(outcome.failed[0]?.name, 'example-pkg')
  assert.match(outcome.failed[0]?.reason ?? '', /SKIP_AI_FIX=1/)
})

test('reKeyStalePatches succeeds end-to-end and records logs', async () => {
  const workspaceBefore = [
    'patchedDependencies:',
    '  example-pkg@1.0.0: patches/repo/example-pkg@1.0.0.patch',
    '',
  ].join('\n')
  const patchBefore = '+++ b/index.js\n+const ok = 1\n'
  const vfs = createVirtualFs({
    'patches/repo/example-pkg@1.0.0.patch': patchBefore,
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'pnpm-workspace.yaml': workspaceBefore,
  })
  const logs: string[] = []
  const steps: string[] = []

  const deps = makeDeps(vfs, {
    log: msg => logs.push(msg),
    portPatch: async ctx => {
      steps.push(`port:${ctx.name}@${ctx.newVersion}:${ctx.tempDir}`)
      return { ok: true }
    },
    runPnpmInstall: async () => {
      steps.push('install')
      assert.doesNotMatch(
        vfs.files.get('pnpm-workspace.yaml') ?? '',
        /example-pkg@1\.0\.0/,
      )
      return { ok: true, output: '' }
    },
    runPnpmPatch: async spec => {
      steps.push(`patch:${spec}`)
      return { ok: true, output: '', tempDir: '/tmp/edit-example' }
    },
    runPnpmPatchCommit: async cfg => {
      steps.push(`commit:${cfg.tempDir}:${cfg.patchesDir}`)
      return { ok: true, output: '' }
    },
  })

  const outcome = await reKeyStalePatches([makeStaleKey()], deps)
  assert.equal(outcome.ok, true)
  assert.equal(outcome.skipped, false)
  assert.deepEqual(outcome.failed, [])
  assert.equal(outcome.rekeyed.length, 1)
  assert.deepEqual(steps, [
    'install',
    'patch:example-pkg@2.0.0',
    'port:example-pkg@2.0.0:/tmp/edit-example',
    'commit:/tmp/edit-example:patches/repo',
  ])
  assert.ok(logs.some(line => line.includes("re-keyed 'example-pkg'")))
})

test('reKeyStalePatches handles ambiguous keys and pre-mutation errors without snapshot restore', async () => {
  const workspace = [
    'patchedDependencies:',
    '  other@1.0.0: patches/repo/other@1.0.0.patch',
    '',
  ].join('\n')
  const vfs = createVirtualFs({
    'patches/repo/missing-key@1.0.0.patch': '+++ b/a.js\n+1\n',
    'pnpm-workspace.yaml': workspace,
  })

  const stale: StalePatchKey[] = [
    makeStaleKey({
      name: 'ambiguous-pkg',
      pinnedVersions: ['2.0.0', '3.0.0'],
    }),
    makeStaleKey({
      name: 'unreadable-patch',
      patchFile: 'patches/repo/does-not-exist@1.0.0.patch',
    }),
    makeStaleKey({
      name: 'missing-key',
      patchFile: 'patches/repo/missing-key@1.0.0.patch',
      patchKey: 'missing-key@1.0.0',
    }),
  ]

  const outcome = await reKeyStalePatches(stale, makeDeps(vfs))
  assert.equal(outcome.ok, false)
  assert.deepEqual(outcome.rekeyed, [])
  assert.equal(outcome.failed.length, 3)
  assert.match(outcome.failed[0]?.reason ?? '', /multiple new versions/)
  assert.match(outcome.failed[1]?.reason ?? '', /could not read the old patch/)
  assert.match(outcome.failed[2]?.reason ?? '', /not found in pnpm-workspace/)
  assert.equal(vfs.files.get('pnpm-workspace.yaml'), workspace)
})

test('reKeyStalePatches restores exact snapshot on install, patch, port, commit, and staleness failures', async () => {
  const initialWorkspace = [
    'patchedDependencies:',
    '  example-pkg@1.0.0: patches/repo/example-pkg@1.0.0.patch',
    '',
  ].join('\n')
  const initialLock = 'lockfileVersion: 9.0\n'
  const initialPatch = '+++ b/index.js\n+const fixed = 1\n'

  const failureCases: Array<{
    name: string
    expectedReason: RegExp
    omitLockfile?: boolean
    setup: (vfs: ReturnType<typeof createVirtualFs>) => Partial<PatchReKeyDeps>
  }> = [
    {
      expectedReason: /`pnpm install` to materialize the new version failed/,
      name: 'install failure with lockfile',
      setup: vfs => ({
        runPnpmInstall: async () => {
          vfs.files.set('pnpm-lock.yaml', 'mutated-lock')
          vfs.files.set('patches/repo/example-pkg@2.0.0.patch', 'partial')
          return { ok: false, output: 'err' }
        },
      }),
    },
    {
      expectedReason: /`pnpm install` to materialize the new version failed/,
      name: 'install failure without lockfile',
      omitLockfile: true,
      setup: () => ({
        runPnpmInstall: async () => ({ ok: false, output: 'err' }),
      }),
    },
    {
      expectedReason: /did not materialize an edit dir/,
      name: 'pnpm patch returns undefined tempDir',
      setup: () => ({
        runPnpmPatch: async () => ({
          ok: true,
          output: '',
          tempDir: undefined,
        }),
      }),
    },
    {
      expectedReason: /custom port error/,
      name: 'portPatch fails with summary',
      setup: () => ({
        portPatch: async () => ({ ok: false, summary: 'custom port error' }),
      }),
    },
    {
      expectedReason: /AI port did not produce a verified/,
      name: 'portPatch fails without summary',
      setup: () => ({
        portPatch: async () => ({ ok: false }),
      }),
    },
    {
      expectedReason: /`pnpm patch-commit` failed/,
      name: 'patch-commit fails',
      setup: () => ({
        runPnpmPatchCommit: async () => ({ ok: false, output: 'commit err' }),
      }),
    },
    {
      expectedReason: /patch key still stale after patch-commit/,
      name: 'still stale after commit',
      setup: vfs => ({
        detectStaleAfter: () => [makeStaleKey()],
        runPnpmPatchCommit: async () => {
          vfs.files.set('patches/repo/example-pkg@2.0.0.patch', 'new-patch')
          return { ok: true, output: '' }
        },
      }),
    },
  ]

  for (const tc of failureCases) {
    const initialFiles: Record<string, string> = {
      'patches/repo/example-pkg@1.0.0.patch': initialPatch,
      'pnpm-workspace.yaml': initialWorkspace,
    }
    if (!tc.omitLockfile) {
      initialFiles['pnpm-lock.yaml'] = initialLock
    }
    const vfs = createVirtualFs(initialFiles)
    const outcome = await reKeyStalePatches(
      [makeStaleKey()],
      makeDeps(vfs, tc.setup(vfs)),
    )

    assert.equal(outcome.ok, false, tc.name)
    assert.deepEqual(outcome.rekeyed, [], tc.name)
    assert.equal(outcome.failed.length, 1, tc.name)
    assert.match(outcome.failed[0]?.reason ?? '', tc.expectedReason, tc.name)
    assert.equal(
      vfs.files.get('pnpm-workspace.yaml'),
      initialWorkspace,
      tc.name,
    )
    assert.equal(
      vfs.files.get('patches/repo/example-pkg@1.0.0.patch'),
      initialPatch,
      tc.name,
    )
    assert.equal(
      vfs.files.get('pnpm-lock.yaml'),
      tc.omitLockfile ? undefined : initialLock,
      tc.name,
    )
    assert.equal(
      vfs.files.has('patches/repo/example-pkg@2.0.0.patch'),
      false,
      tc.name,
    )
    assert.ok(
      vfs.removed.includes('patches/repo/example-pkg@2.0.0.patch'),
      tc.name,
    )
  }
})

test('reKeyStalePatches final staleness sweep flags surviving stale keys without duplicating failures', async () => {
  const vfs = createVirtualFs({
    'patches/repo/example-pkg@1.0.0.patch': '+++ b/a.js\n+1\n',
    'pnpm-workspace.yaml': [
      'patchedDependencies:',
      '  example-pkg@1.0.0: patches/repo/example-pkg@1.0.0.patch',
      '',
    ].join('\n'),
  })

  let detectCalls = 0
  const outcome = await reKeyStalePatches(
    [makeStaleKey()],
    makeDeps(vfs, {
      detectStaleAfter: () => {
        detectCalls += 1
        // First call (per-plan check) reports clean; final sweep reports a
        // surviving stale key and an unexpected second key.
        if (detectCalls === 1) {
          return []
        }
        return [
          makeStaleKey({ name: 'example-pkg' }),
          makeStaleKey({ name: 'stray-pkg' }),
        ]
      },
    }),
  )

  assert.equal(outcome.ok, false)
  assert.equal(outcome.failed.length, 2)
  assert.deepEqual(
    outcome.failed.map(f => [f.name, f.reason]),
    [
      ['example-pkg', 'still stale after the re-key attempt'],
      ['stray-pkg', 'still stale after the re-key attempt'],
    ],
  )
})

test('reKeyStalePatches final sweep does not duplicate already-failed key', async () => {
  const vfs = createVirtualFs({
    'pnpm-workspace.yaml': 'patchedDependencies:\n',
  })

  const outcome = await reKeyStalePatches(
    [makeStaleKey({ name: 'missing-patch' })],
    makeDeps(vfs, {
      detectStaleAfter: () => [makeStaleKey({ name: 'missing-patch' })],
    }),
  )

  assert.equal(outcome.ok, false)
  assert.equal(outcome.failed.length, 1)
  assert.equal(outcome.failed[0]?.name, 'missing-patch')
  assert.match(outcome.failed[0]?.reason ?? '', /could not read the old patch/)
})

test('reKeyStalePatches handles empty stale list', async () => {
  const vfs = createVirtualFs({})
  const outcome = await reKeyStalePatches([], makeDeps(vfs))
  assert.deepEqual(outcome, {
    failed: [],
    ok: true,
    rekeyed: [],
    skipped: false,
  })
})

export type { PatchReKeyPlan }
