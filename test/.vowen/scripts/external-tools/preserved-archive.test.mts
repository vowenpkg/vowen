import assert from 'node:assert/strict'
import { copyFileSync } from 'node:fs'
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { spawn as realSpawn } from '../../../../.vowen/scripts/external-tools/child-process.mts'
import { spawnSync } from '../../../../.vowen/scripts/process/child-process.mts'
import type { ChildResult } from '../../../../.vowen/scripts/external-tools/child-process.mts'

const MOCK_KEY = Symbol.for('vowen.test.preservedArchiveMocks')
const mockState: {
  httpDownloadImpl: (
    url: string,
    destination: string,
    options?: unknown,
  ) => Promise<void>
  spawnImpl:
    | ((
        command: string,
        args: readonly string[],
        options?: unknown,
      ) => Promise<ChildResult>)
    | undefined
} = {
  httpDownloadImpl: async () => {
    throw new Error('Unexpected httpDownload call')
  },
  spawnImpl: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pa-http-download') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.preservedArchiveMocks')]
          export async function httpDownload(targetUrl, destination, options) {
            return state.httpDownloadImpl(targetUrl, destination, options)
          }
        `,
      }
    }
    if (url === 'mock:pa-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.preservedArchiveMocks')]
          export async function spawn(command, args, options) {
            if (state.spawnImpl) {
              return state.spawnImpl(command, args, options)
            }
            return state.realSpawn(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/preserved-archive.mts',
      )
    ) {
      if (specifier === '../http-request/download/download.mts') {
        return { shortCircuit: true, url: 'mock:pa-http-download' }
      }
      if (specifier === './child-process.mts') {
        return { shortCircuit: true, url: 'mock:pa-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})
;(mockState as Record<string, unknown>)['realSpawn'] = realSpawn

const {
  archiveBinaryName,
  extractPreservedArchive,
  installPreservedArchive,
  preservedBinariesPresent,
  preservedRequiredFilesPresent,
  selectPreservedArchiveMembers,
  validateArchiveMember,
  validatePreservedTree,
} =
  await import('../../../../.vowen/scripts/external-tools/preserved-archive.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

async function withTempDir(
  run: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-preserved-archive-'),
  )
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('archiveBinaryName adds the Windows suffix only when needed', () => {
  assert.equal(archiveBinaryName('tool', { windows: true }), 'tool.exe')
  assert.equal(archiveBinaryName('tool.exe', { windows: true }), 'tool.exe')
  assert.equal(archiveBinaryName('tool', { windows: false }), 'tool')
  assert.equal(
    archiveBinaryName('tool'),
    process.platform === 'win32' ? 'tool.exe' : 'tool',
  )
})

test('validateArchiveMember accepts relative members and rejects unsafe paths', () => {
  assert.doesNotThrow(() => validateArchiveMember('bin/tool'))
  for (const member of [
    '',
    '../tool',
    'bin/../tool',
    '/bin/tool',
    'C:/tool',
    'bin\\tool',
    'bin/\0tool',
  ]) {
    assert.throws(
      () => validateArchiveMember(member),
      /Unsafe tool archive member/,
    )
  }
})

test('selectPreservedArchiveMembers selects exact files, versioned files, and subtrees', () => {
  const members = [
    'tool-1.2.3/',
    'tool-1.2.3/bin/',
    'tool-1.2.3/bin/runner',
    'tool-1.2.3/lib/runtime-1.2.3',
    'tool-1.2.3/lib/runtime-beta',
    'tool-1.2.3/share/licenses/LICENSE',
  ]
  assert.deepEqual(
    selectPreservedArchiveMembers(members, [
      'bin/runner',
      'lib/runtime',
      'share/',
    ]),
    [
      'tool-1.2.3/bin/runner',
      'tool-1.2.3/lib/runtime-1.2.3',
      'tool-1.2.3/share/licenses/LICENSE',
    ],
  )
  assert.deepEqual(
    selectPreservedArchiveMembers(
      ['alpha/bin/tool', 'beta/lib/other', 'root-file'],
      ['alpha/bin/tool', 'root-file'],
    ),
    ['alpha/bin/tool', 'root-file'],
  )
  assert.throws(
    () => selectPreservedArchiveMembers(members, ['../escape']),
    /Unsafe tool archive member/,
  )
})

test('preservedBinariesPresent requires executable regular files within the cache', async () => {
  await withTempDir(async root => {
    const executable = path.join(root, 'bin', 'runner')
    await mkdir(path.dirname(executable))
    await writeFile(executable, 'runner')
    await chmod(executable, 0o755)
    assert.equal(preservedBinariesPresent(root, ['bin/runner']), true)
    assert.equal(preservedBinariesPresent(root, ['missing']), false)
    assert.equal(preservedBinariesPresent(root, []), false)
    assert.equal(preservedBinariesPresent(root, ['bin']), false)

    const nonExec = path.join(root, 'bin', 'plain')
    await writeFile(nonExec, 'plain')
    await chmod(nonExec, 0o644)
    assert.equal(preservedBinariesPresent(root, ['bin/plain']), false)

    assert.throws(
      () => preservedBinariesPresent(root, ['../escape']),
      /Unsafe tool archive member/,
    )
  })
})

test('preservedRequiredFilesPresent checks safe regular files and rejects symlink traversal', async () => {
  await withTempDir(async root => {
    const file = path.join(root, 'share', 'LICENSE')
    await mkdir(path.dirname(file))
    await writeFile(file, 'license')
    assert.equal(preservedRequiredFilesPresent(root, []), true)
    assert.equal(preservedRequiredFilesPresent(root, ['share/LICENSE']), true)
    assert.equal(preservedRequiredFilesPresent(root, ['share/MISSING']), false)
    assert.equal(preservedRequiredFilesPresent(root, ['share']), false)
    assert.equal(
      preservedRequiredFilesPresent(root, ['share/LICENSE/nested']),
      false,
    )
    assert.equal(preservedRequiredFilesPresent(file, ['share/LICENSE']), false)
    assert.throws(
      () => preservedRequiredFilesPresent(root, ['./share/LICENSE']),
      /Invalid required archive file/,
    )
    assert.throws(
      () => preservedRequiredFilesPresent(root, ['.']),
      /Invalid required archive file/,
    )

    const outside = path.join(path.dirname(root), 'outside-license')
    await writeFile(outside, 'outside')
    await symlink(outside, path.join(root, 'share', 'linked-license'))
    assert.equal(
      preservedRequiredFilesPresent(root, ['share/linked-license']),
      false,
    )
    await rm(outside, { force: true })
  })
})

test('validatePreservedTree accepts contained links and rejects escaping links and special entries', async () => {
  await withTempDir(async root => {
    const inside = path.join(root, 'inside')
    await writeFile(inside, 'data')
    const internalLink = path.join(root, 'internal-link')
    await symlink('inside', internalLink)
    assert.doesNotThrow(() => validatePreservedTree(root))

    const danglingLink = path.join(root, 'dangling-link')
    await symlink('missing-inside', danglingLink)
    assert.doesNotThrow(() => validatePreservedTree(root))
    await rm(danglingLink)

    const outside = path.join(path.dirname(root), 'outside-preserved-file')
    await writeFile(outside, 'outside')
    await rm(internalLink)
    await symlink(outside, internalLink)
    assert.throws(
      () => validatePreservedTree(root),
      /Tool archive link escapes its root/,
    )
    await rm(internalLink)
    await rm(outside, { force: true })

    const fifoPath = path.join(root, 'named-pipe')
    const mkfifo = spawnSync('mkfifo', [fifoPath], { stdio: 'pipe' })
    assert.equal(mkfifo.status, 0)
    assert.throws(
      () => validatePreservedTree(root),
      /Unsupported tool archive entry/,
    )
  })
})

test('extractPreservedArchive extracts selected members, resolves symlink dependencies, and strips root', async () => {
  await withTempDir(async root => {
    const source = path.join(root, 'source')
    const destination = path.join(root, 'destination')
    const archive = path.join(root, 'tools.tar')
    await mkdir(path.join(source, 'dist', 'bin'), { recursive: true })
    await mkdir(path.join(source, 'dist', 'lib'), { recursive: true })
    await writeFile(path.join(source, 'dist', 'lib', 'real-runner'), 'runner')
    await symlink(
      '../lib/real-runner',
      path.join(source, 'dist', 'bin', 'runner'),
    )
    await writeFile(path.join(source, 'dist', 'ignore.txt'), 'ignore')
    await mkdir(destination)
    const tar = spawnSync('tar', ['-cf', archive, '-C', source, 'dist'], {
      stdio: 'pipe',
    })
    assert.equal(tar.status, 0)

    await extractPreservedArchive(archive, destination, {
      paths: ['bin/runner'],
      stripRootFor: ['bin/runner'],
    })
    assert.equal(
      await readFile(path.join(destination, 'bin', 'runner'), 'utf8'),
      'runner',
    )
    assert.equal(
      await readFile(path.join(destination, 'lib', 'real-runner'), 'utf8'),
      'runner',
    )
    await assert.rejects(readFile(path.join(destination, 'ignore.txt')))
    await assert.rejects(
      extractPreservedArchive(archive, destination),
      /empty directory/,
    )

    const nonStrippedDir = path.join(root, 'non-stripped')
    await mkdir(nonStrippedDir)
    await extractPreservedArchive(archive, nonStrippedDir, {
      paths: ['lib/real-runner'],
    })
    assert.equal(
      await readFile(
        path.join(nonStrippedDir, 'dist', 'lib', 'real-runner'),
        'utf8',
      ),
      'runner',
    )

    const strippedDir = path.join(root, 'stripped')
    await mkdir(strippedDir)
    await extractPreservedArchive(archive, strippedDir, {
      stripRootFor: ['bin/runner'],
    })
    assert.equal(
      await readFile(path.join(strippedDir, 'bin', 'runner'), 'utf8'),
      'runner',
    )

    const unmatchedDir = path.join(root, 'unmatched')
    await mkdir(unmatchedDir)
    await assert.rejects(
      extractPreservedArchive(archive, unmatchedDir, {
        paths: ['bin/does-not-exist'],
      }),
      /selection matched no members/,
    )
  })
})

test('extractPreservedArchive rejects unavailable symlink targets and unsupported tar', async () => {
  await withTempDir(async root => {
    const source = path.join(root, 'source')
    const destination = path.join(root, 'destination')
    const archive = path.join(root, 'dangling.tar')
    await mkdir(path.join(source, 'dist', 'bin'), { recursive: true })
    await symlink('missing-target', path.join(source, 'dist', 'bin', 'runner'))
    await mkdir(destination)
    const tar = spawnSync('tar', ['-cf', archive, '-C', source, 'dist'], {
      stdio: 'pipe',
    })
    assert.equal(tar.status, 0)

    await assert.rejects(
      extractPreservedArchive(archive, destination, {
        paths: ['bin/runner'],
      }),
      /Tool archive link target is unavailable/,
    )

    const gnuDir = path.join(root, 'gnu-dest')
    await mkdir(gnuDir)
    const seenArgs: string[][] = []
    mockState.spawnImpl = async (command, args, options) => {
      if (command === 'tar' && args[0] === '--version') {
        return { code: 0, stdout: 'tar (GNU tar) 1.35\n', stderr: '' }
      }
      seenArgs.push([...args])
      return realSpawn(
        command,
        args.filter(arg => arg !== '--force-local'),
        options as never,
      )
    }
    try {
      await extractPreservedArchive(archive, gnuDir)
      assert.equal(seenArgs[0]?.[0], '--force-local')

      mockState.spawnImpl = async () => ({
        code: 0,
        stdout: 'custom-tar 0.1',
        stderr: '',
      })
      const badTarDir = path.join(root, 'bad-tar-dest')
      await mkdir(badTarDir)
      await assert.rejects(
        extractPreservedArchive(archive, badTarDir),
        /Unsupported tar implementation/,
      )
    } finally {
      mockState.spawnImpl = undefined
    }
  })
})

test('installPreservedArchive downloads, extracts, validates, and cleans up staging', async () => {
  await withTempDir(async root => {
    const complete = path.join(root, 'complete')
    await mkdir(path.join(complete, 'bin'), { recursive: true })
    await writeFile(path.join(complete, 'bin', 'runner'), 'runner')
    await chmod(path.join(complete, 'bin', 'runner'), 0o755)
    await writeFile(path.join(complete, 'LICENSE'), 'license')
    await installPreservedArchive({
      url: 'https://example.invalid/tools.tar',
      integrity: 'sha256-test',
      directory: complete,
      binaries: ['bin/runner'],
      requiredFiles: ['LICENSE'],
    })

    const incomplete = path.join(root, 'incomplete')
    await mkdir(incomplete)
    await assert.rejects(
      installPreservedArchive({
        url: 'https://example.invalid/tools.tar',
        integrity: 'sha256-test',
        directory: incomplete,
        binaries: ['bin/runner'],
      }),
      /Incomplete toolchain cache/,
    )

    const source = path.join(root, 'source')
    const archive = path.join(root, 'toolchain.tar')
    await mkdir(path.join(source, 'pkg-1.0', 'bin'), { recursive: true })
    await mkdir(path.join(source, 'pkg-1.0', 'share'), { recursive: true })
    const runnerSrc = path.join(source, 'pkg-1.0', 'bin', 'runner')
    await writeFile(runnerSrc, '#!/bin/sh\necho ok\n')
    await chmod(runnerSrc, 0o755)
    await writeFile(path.join(source, 'pkg-1.0', 'share', 'LICENSE'), 'mit')
    const tar = spawnSync('tar', ['-cf', archive, '-C', source, 'pkg-1.0'], {
      stdio: 'pipe',
    })
    assert.equal(tar.status, 0)

    const integrity = `sha256-${Buffer.alloc(32, 1).toString('base64')}`
    mockState.httpDownloadImpl = async (_url, destination) => {
      copyFileSync(archive, destination)
    }

    const nestedDest = path.join(root, 'installed-nested')
    await installPreservedArchive({
      url: 'https://example.invalid/toolchain.tar',
      integrity,
      directory: nestedDest,
      binaries: ['bin/runner'],
      requiredFiles: ['share/LICENSE'],
    })
    assert.equal(preservedBinariesPresent(nestedDest, ['bin/runner']), true)
    assert.equal(
      preservedRequiredFilesPresent(nestedDest, ['share/LICENSE']),
      true,
    )

    const prefixedDest = path.join(root, 'installed-prefixed')
    await installPreservedArchive({
      url: 'https://example.invalid/toolchain.tar',
      integrity,
      directory: prefixedDest,
      binaries: ['bin/runner'],
      prefixes: ['share/'],
    })
    assert.equal(preservedBinariesPresent(prefixedDest, ['bin/runner']), true)

    const missingFileDest = path.join(root, 'installed-missing')
    await assert.rejects(
      installPreservedArchive({
        url: 'https://example.invalid/toolchain.tar',
        integrity,
        directory: missingFileDest,
        binaries: ['bin/runner'],
        requiredFiles: ['share/NONEXISTENT'],
      }),
      /Incomplete toolchain archive/,
    )

    const nestedSource = path.join(root, 'nested-source')
    const nestedArchive = path.join(root, 'nested.tar')
    await mkdir(path.join(nestedSource, 'bin', 'bin'), { recursive: true })
    const nestedRunner = path.join(nestedSource, 'bin', 'bin', 'runner')
    await writeFile(nestedRunner, '#!/bin/sh\necho nested\n')
    await chmod(nestedRunner, 0o755)
    const nestedTar = spawnSync(
      'tar',
      ['-cf', nestedArchive, '-C', nestedSource, 'bin'],
      { stdio: 'pipe' },
    )
    assert.equal(nestedTar.status, 0)
    mockState.httpDownloadImpl = async (_url, destination) => {
      copyFileSync(nestedArchive, destination)
    }
    const unwrappedDest = path.join(root, 'installed-unwrapped')
    await installPreservedArchive({
      url: 'https://example.invalid/nested.tar',
      integrity,
      directory: unwrappedDest,
      binaries: ['bin/runner'],
    })
    assert.equal(preservedBinariesPresent(unwrappedDest, ['bin/runner']), true)
  })
})
