import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const REGISTRY_PATH = path.resolve(
  import.meta.dirname,
  '../../../../../.vowen/scripts/fs/mirror/registry.mts',
)
const REGISTRY_URL = pathToFileURL(REGISTRY_PATH).href

const MOCK_ROOT_KEY = Symbol.for('vowen.test.mirrorRegistryRepoRoot')
const primaryRoot = mkdtempSync(path.join(os.tmpdir(), 'mirror-registry-main-'))
;(globalThis as Record<PropertyKey, unknown>)[MOCK_ROOT_KEY] = primaryRoot

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mirror-registry-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.mirrorRegistryRepoRoot')]
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === REGISTRY_URL && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: 'mock:mirror-registry-paths' }
    }
    return nextResolve(specifier, context)
  },
})

function writeManifest(repoRoot: string, raw: string): void {
  const manifestPath = path.join(
    repoRoot,
    'scripts',
    'repo',
    'commit-sync',
    'manifest',
    'vowen-files.json',
  )
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, raw)
}

writeManifest(
  primaryRoot,
  JSON.stringify({
    files: {
      'dir/locked-writable.txt': { locked: true },
      'dir/not-locked.txt': { locked: false },
      'dir/null-entry.txt': null,
    },
  }),
)

const { isDeclaredMirror, isReadOnlyMirror } =
  await import('../../../../../.vowen/scripts/fs/mirror/registry.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_ROOT_KEY]
  hooks.deregister()
  rmSync(primaryRoot, { recursive: true, force: true })
})

test('isDeclaredMirror and isReadOnlyMirror handle declared, writable, readonly, and missing files', t => {
  const declaredWritable = path.join(primaryRoot, 'dir', 'locked-writable.txt')
  const unlockedFile = path.join(primaryRoot, 'dir', 'not-locked.txt')
  const readOnlyUndeclared = path.join(
    primaryRoot,
    'dir',
    'readonly-undeclared.txt',
  )
  mkdirSync(path.dirname(declaredWritable), { recursive: true })
  writeFileSync(declaredWritable, 'a')
  writeFileSync(unlockedFile, 'b')
  writeFileSync(readOnlyUndeclared, 'c')
  chmodSync(readOnlyUndeclared, 0o444)

  const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'mirror-registry-out-'))
  t.after(() => rmSync(outsideDir, { recursive: true, force: true }))
  const outsideFile = path.join(outsideDir, 'outside.txt')
  writeFileSync(outsideFile, 'd')

  assert.equal(isDeclaredMirror(declaredWritable), true)
  // Second call hits cached declaredMirrors set
  assert.equal(isDeclaredMirror(unlockedFile), false)
  assert.equal(isDeclaredMirror(primaryRoot), false)
  assert.equal(isDeclaredMirror(outsideFile), false)

  assert.equal(isReadOnlyMirror(path.join(primaryRoot, 'missing.txt')), false)
  assert.equal(isReadOnlyMirror(declaredWritable), true)
  assert.equal(isReadOnlyMirror(unlockedFile), false)
  assert.equal(isReadOnlyMirror(readOnlyUndeclared), true)
})

function runInSubprocess(
  repoRoot: string,
  targetFile: string,
): { status: number | null; stdout: string; stderr: string } {
  const preloadDir = mkdtempSync(path.join(os.tmpdir(), 'mirror-registry-sub-'))
  try {
    const preloadPath = path.join(preloadDir, 'preload.mjs')
    writeFileSync(
      preloadPath,
      `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(REGISTRY_URL)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:registry-sub-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(repoRoot)}),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: 'mock:registry-sub-paths' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    )
    const runnerPath = path.join(preloadDir, 'run.mjs')
    writeFileSync(
      runnerPath,
      `import assert from 'node:assert/strict'
import { isDeclaredMirror, isReadOnlyMirror } from ${JSON.stringify(REGISTRY_URL)}
assert.equal(isDeclaredMirror(${JSON.stringify(targetFile)}), false)
assert.equal(isReadOnlyMirror(${JSON.stringify(targetFile)}), false)
`,
    )
    return spawnSync(process.execPath, ['--import', preloadPath, runnerPath], {
      encoding: 'utf8',
      timeout: 15_000,
    })
  } finally {
    rmSync(preloadDir, { recursive: true, force: true })
  }
}

test('registry falls back to writability when manifest is missing or malformed', t => {
  const missingManifestRoot = mkdtempSync(
    path.join(os.tmpdir(), 'mirror-registry-missing-'),
  )
  t.after(() => rmSync(missingManifestRoot, { recursive: true, force: true }))
  const fileInMember = path.join(missingManifestRoot, 'file.txt')
  writeFileSync(fileInMember, 'x')
  const missingRes = runInSubprocess(missingManifestRoot, fileInMember)
  assert.equal(missingRes.status, 0, missingRes.stderr)

  const nullJsonRoot = mkdtempSync(
    path.join(os.tmpdir(), 'mirror-registry-null-'),
  )
  t.after(() => rmSync(nullJsonRoot, { recursive: true, force: true }))
  writeManifest(nullJsonRoot, 'null')
  const nullFile = path.join(nullJsonRoot, 'a.txt')
  writeFileSync(nullFile, 'x')
  const nullRes = runInSubprocess(nullJsonRoot, nullFile)
  assert.equal(nullRes.status, 0, nullRes.stderr)

  const badFilesRoot = mkdtempSync(
    path.join(os.tmpdir(), 'mirror-registry-badfiles-'),
  )
  t.after(() => rmSync(badFilesRoot, { recursive: true, force: true }))
  writeManifest(badFilesRoot, JSON.stringify({ files: null }))
  const badFile = path.join(badFilesRoot, 'a.txt')
  writeFileSync(badFile, 'x')
  const badRes = runInSubprocess(badFilesRoot, badFile)
  assert.equal(badRes.status, 0, badRes.stderr)
})
