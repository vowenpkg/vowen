import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

type LstatOverride = (target: unknown, opts?: unknown) => unknown
const lstatOverrideKey = '__vowenRepoContainmentLstatOverride'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:fs' &&
      context.parentURL?.endsWith('/repo-containment.mts')
    ) {
      return { url: 'vowen-mock:node-fs', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'vowen-mock:node-fs') {
      return {
        format: 'module-typescript',
        shortCircuit: true,
        source: [
          'import process from "node:process"',
          'const realFs = process.getBuiltinModule("fs")',
          'export const existsSync = realFs.existsSync',
          'export const readFileSync = realFs.readFileSync',
          'export const realpathSync = realFs.realpathSync',
          'export function lstatSync(target, opts) {',
          `  const fn = (globalThis as Record<string, unknown>)[${JSON.stringify(lstatOverrideKey)}] as ((t: unknown, o?: unknown) => unknown) | undefined`,
          '  if (fn) return fn(target, opts)',
          '  return realFs.lstatSync(target, opts)',
          '}',
          'export default realFs',
        ].join('\n'),
      }
    }
    return nextLoad(url, context)
  },
})

const repoContainmentPromise =
  import('../../../../../../template/base/universal/.git-hooks/_shared/repo-containment.mts')

test('repositoryPathApi and resolveRepositoryPath select POSIX or Win32 path semantics', async () => {
  const { repositoryPathApi, resolveRepositoryPath } =
    await repoContainmentPromise
  assert.equal(repositoryPathApi('/repo/file.ts'), path.posix)
  assert.equal(repositoryPathApi('relative/file.ts'), path.posix)
  assert.equal(repositoryPathApi('C:\\repo\\file.ts'), path.win32)
  assert.equal(repositoryPathApi('C:/repo/file.ts'), path.win32)
  assert.equal(repositoryPathApi('//server/share/file.ts'), path.win32)
  assert.equal(repositoryPathApi('\\\\server\\share\\file.ts'), path.win32)

  assert.equal(
    resolveRepositoryPath('/repo/base', 'sub/file.ts'),
    '/repo/base/sub/file.ts',
  )
  assert.equal(
    resolveRepositoryPath('C:\\repo\\base', 'sub\\file.ts'),
    'C:/repo/base/sub/file.ts',
  )
  assert.equal(
    resolveRepositoryPath('/repo/base', 'D:\\other\\file.ts'),
    'D:/other/file.ts',
  )
})

test('containsRepositoryPath checks root containment across POSIX and Windows paths', async () => {
  const { containsRepositoryPath } = await repoContainmentPromise
  assert.equal(containsRepositoryPath('/repo', '/repo'), true)
  assert.equal(containsRepositoryPath('/repo', '/repo/src/a.ts'), true)
  assert.equal(containsRepositoryPath('/repo', '/'), false)
  assert.equal(containsRepositoryPath('/repo', '/repo-other/a.ts'), false)
  assert.equal(containsRepositoryPath('/repo', '/other'), false)
  assert.equal(containsRepositoryPath('C:/repo', 'D:/repo/a.ts'), false)
  assert.equal(containsRepositoryPath('C:/repo', 'C:/repo/a.ts'), true)
})

test('repositoryRealPath resolves existing paths, missing suffixes, dangling symlinks, ENOTDIR, and drive roots', async t => {
  const { repositoryRealPath } = await repoContainmentPromise
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-realpath-'))
  t.after(() => {
    delete (globalThis as Record<string, unknown>)[lstatOverrideKey]
    rmSync(dir, { recursive: true, force: true })
  })
  const realDir = realpathSync(dir).replaceAll('\\', '/')

  const existing = path.join(dir, 'sub')
  mkdirSync(existing, { recursive: true })
  assert.equal(
    repositoryRealPath(path.join(existing, 'missing', 'leaf.ts')),
    `${realDir}/sub/missing/leaf.ts`,
  )

  symlinkSync(path.join(dir, 'no-such-target'), path.join(dir, 'dangling'))
  assert.equal(repositoryRealPath(path.join(dir, 'dangling')), undefined)
  assert.equal(
    repositoryRealPath(path.join(dir, 'dangling', 'nested')),
    undefined,
  )

  const regular = path.join(dir, 'regular-file')
  writeFileSync(regular, 'x')
  assert.equal(repositoryRealPath(path.join(regular, 'child')), undefined)

  assert.equal(repositoryRealPath('Z:\\nonexistent-root-check'), undefined)

  let calls = 0
  const override: LstatOverride = () => {
    calls += 1
    const err = new Error('fs error') as NodeJS.ErrnoException
    err.code = calls === 1 ? 'ENOENT' : 'EACCES'
    throw err
  }
  ;(globalThis as Record<string, unknown>)[lstatOverrideKey] = override
  assert.equal(repositoryRealPath(path.join(dir, 'probe-race')), undefined)
  delete (globalThis as Record<string, unknown>)[lstatOverrideKey]
})

test('findRepositoryRoot locates .git markers and handles missing or ENOTDIR paths', async t => {
  const { findRepositoryRoot } = await repoContainmentPromise
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-findroot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const normalizedDir = dir.replaceAll('\\', '/')

  const repo = path.join(dir, 'repo')
  const nested = path.join(repo, 'a', 'b')
  mkdirSync(path.join(repo, '.git'), { recursive: true })
  mkdirSync(nested, { recursive: true })
  const target = path.join(nested, 'file.ts')
  writeFileSync(target, '')
  assert.equal(findRepositoryRoot(target), `${normalizedDir}/repo`)

  const regular = path.join(dir, 'regular')
  writeFileSync(regular, '')
  assert.equal(findRepositoryRoot(path.join(regular, 'sub', 'x.ts')), undefined)

  assert.equal(findRepositoryRoot('Z:\\missing\\file.ts'), undefined)
})

test('repositoryContainsTarget validates containment, symlinks, and nested checkouts', async t => {
  const { repositoryContainsTarget } = await repoContainmentPromise
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-containment-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const root = path.join(dir, 'root')
  const outside = path.join(dir, 'outside')
  mkdirSync(path.join(root, '.git', 'modules', 'sub'), { recursive: true })
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(path.join(outside, 'secret.txt'), 'secret')

  assert.equal(
    repositoryContainsTarget(root, path.join(root, 'src/a.ts')),
    true,
  )
  assert.equal(
    repositoryContainsTarget(root, path.join(outside, 'secret.txt')),
    false,
  )
  assert.equal(repositoryContainsTarget('Z:\\missing-root', root), false)

  symlinkSync(outside, path.join(root, 'escaped-link'))
  assert.equal(
    repositoryContainsTarget(root, path.join(root, 'escaped-link/secret.txt')),
    false,
  )

  const plainNested = path.join(root, 'plain-nested')
  mkdirSync(path.join(plainNested, '.git'), { recursive: true })
  assert.equal(
    repositoryContainsTarget(root, path.join(plainNested, 'file.ts')),
    true,
  )

  const badMarker = path.join(root, 'bad-marker')
  mkdirSync(badMarker, { recursive: true })
  writeFileSync(path.join(badMarker, '.git'), 'not-a-gitdir-ref\n')
  assert.equal(
    repositoryContainsTarget(root, path.join(badMarker, 'file.ts')),
    false,
  )

  const missingMeta = path.join(root, 'missing-meta')
  mkdirSync(missingMeta, { recursive: true })
  writeFileSync(path.join(missingMeta, '.git'), 'gitdir: ./nope\n')
  assert.equal(
    repositoryContainsTarget(root, path.join(missingMeta, 'file.ts')),
    false,
  )

  const validSubmodule = path.join(root, 'valid-sub')
  mkdirSync(validSubmodule, { recursive: true })
  writeFileSync(
    path.join(validSubmodule, '.git'),
    'gitdir: ../.git/modules/sub\n',
  )
  assert.equal(
    repositoryContainsTarget(root, path.join(validSubmodule, 'file.ts')),
    true,
  )

  const worktreeNested = path.join(root, 'wt-nested')
  mkdirSync(path.join(root, '.git', 'worktrees', 'wt'), { recursive: true })
  writeFileSync(
    path.join(root, '.git', 'worktrees', 'wt', 'commondir'),
    '../..',
  )
  mkdirSync(worktreeNested, { recursive: true })
  writeFileSync(
    path.join(worktreeNested, '.git'),
    'gitdir: ../.git/worktrees/wt\n',
  )
  assert.equal(
    repositoryContainsTarget(root, path.join(worktreeNested, 'file.ts')),
    false,
  )

  const externalMeta = path.join(dir, 'external-meta')
  mkdirSync(externalMeta, { recursive: true })
  const extSub = path.join(root, 'ext-sub')
  mkdirSync(extSub, { recursive: true })
  writeFileSync(
    path.join(extSub, '.git'),
    `gitdir: ${path.relative(extSub, externalMeta)}\n`,
  )
  assert.equal(
    repositoryContainsTarget(root, path.join(extSub, 'file.ts')),
    false,
  )
})

test('repositoryContainsTarget validates nested metadata for worktree roots', async t => {
  const { repositoryContainsTarget } = await repoContainmentPromise
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wt-root-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const superGit = path.join(dir, 'super.git')
  const wtMeta = path.join(superGit, 'worktrees', 'main')
  const wtModuleMeta = path.join(wtMeta, 'modules', 'local-sub')
  const commonModuleMeta = path.join(superGit, 'modules', 'shared-sub')
  const unrelatedMeta = path.join(dir, 'unrelated-meta')
  mkdirSync(wtModuleMeta, { recursive: true })
  mkdirSync(commonModuleMeta, { recursive: true })
  mkdirSync(unrelatedMeta, { recursive: true })

  const wtRoot = path.join(dir, 'wt-root')
  const nested = path.join(wtRoot, 'sub')
  mkdirSync(nested, { recursive: true })

  writeFileSync(path.join(wtRoot, '.git'), 'bad-ref\n')
  writeFileSync(
    path.join(nested, '.git'),
    `gitdir: ${path.relative(nested, wtModuleMeta)}\n`,
  )
  assert.equal(
    repositoryContainsTarget(wtRoot, path.join(nested, 'file.ts')),
    false,
  )

  symlinkSync(path.join(dir, 'missing-target'), path.join(dir, 'dangling-git'))
  writeFileSync(
    path.join(wtRoot, '.git'),
    `gitdir: ${path.relative(wtRoot, path.join(dir, 'dangling-git'))}\n`,
  )
  assert.equal(
    repositoryContainsTarget(wtRoot, path.join(nested, 'file.ts')),
    false,
  )

  writeFileSync(
    path.join(wtRoot, '.git'),
    `gitdir: ${path.relative(wtRoot, wtMeta)}\n`,
  )
  assert.equal(
    repositoryContainsTarget(wtRoot, path.join(nested, 'file.ts')),
    true,
  )

  writeFileSync(
    path.join(nested, '.git'),
    `gitdir: ${path.relative(nested, commonModuleMeta)}\n`,
  )
  assert.equal(
    repositoryContainsTarget(wtRoot, path.join(nested, 'file.ts')),
    false,
  )

  writeFileSync(path.join(wtMeta, 'commondir'), '../..\n')
  assert.equal(
    repositoryContainsTarget(wtRoot, path.join(nested, 'file.ts')),
    true,
  )

  writeFileSync(
    path.join(nested, '.git'),
    `gitdir: ${path.relative(nested, unrelatedMeta)}\n`,
  )
  assert.equal(
    repositoryContainsTarget(wtRoot, path.join(nested, 'file.ts')),
    false,
  )
})
