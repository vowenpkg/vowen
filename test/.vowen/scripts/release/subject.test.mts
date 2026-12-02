import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { resolveReleaseSubject } from '../../../../.vowen/scripts/release/subject.mts'

function createTempRepo(
  t: test.TestContext,
  rootManifest: Record<string, unknown>,
  files: Record<string, string> = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-subject-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(rootManifest))
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, content)
  }
  return dir
}

test('resolveReleaseSubject resolves plain single-package repository', t => {
  const repo = createTempRepo(t, {
    name: 'plain-pkg',
    private: false,
    repository: { url: 'https://github.com/example-org/plain-pkg' },
    version: '1.2.3',
  })

  const subject = resolveReleaseSubject(repo)
  assert.deepEqual(subject, {
    changelogPath: path.join(repo, 'CHANGELOG.md'),
    dir: repo,
    manifestPath: path.join(repo, 'package.json'),
    name: 'plain-pkg',
    packDir: repo,
    private: false,
    readmePath: path.join(repo, 'README.md'),
    redirected: false,
    repository: { url: 'https://github.com/example-org/plain-pkg' },
    rootPath: repo,
    version: '1.2.3',
  })
})

test('resolveReleaseSubject normalizes non-string root fields when not redirected', t => {
  const repo = createTempRepo(t, {
    name: 123,
    private: 'yes',
    publishConfig: {},
    version: null,
  })

  const subject = resolveReleaseSubject(repo)
  assert.equal(subject.redirected, false)
  assert.equal(subject.name, '')
  assert.equal(subject.version, '')
  assert.equal(subject.private, undefined)
  assert.equal(subject.repository, undefined)
})

test('resolveReleaseSubject resolves redirected publishConfig.directory and repository fallback', t => {
  const repo = createTempRepo(
    t,
    {
      name: 'monorepo-root',
      private: true,
      publishConfig: { directory: 'packages/cli' },
      repository: 'https://github.com/example-org/monorepo',
      version: '0.0.0',
    },
    {
      'packages/cli/package.json': JSON.stringify({
        name: '@example-org/cli',
        private: false,
        version: '2.0.0',
      }),
    },
  )

  const subjectDir = path.join(repo, 'packages', 'cli')
  const subject = resolveReleaseSubject(repo)
  assert.deepEqual(subject, {
    changelogPath: path.join(subjectDir, 'CHANGELOG.md'),
    dir: subjectDir,
    manifestPath: path.join(subjectDir, 'package.json'),
    name: '@example-org/cli',
    packDir: subjectDir,
    private: false,
    readmePath: path.join(subjectDir, 'README.md'),
    redirected: true,
    repository: 'https://github.com/example-org/monorepo',
    rootPath: repo,
    version: '2.0.0',
  })
})

test('resolveReleaseSubject prefers subject repository and handles omitted private flag', t => {
  const repo = createTempRepo(
    t,
    {
      name: 'monorepo-root',
      private: true,
      publishConfig: { directory: 'packages/lib' },
      repository: 'https://github.com/example-org/root-repo',
      version: '0.0.0',
    },
    {
      'packages/lib/package.json': JSON.stringify({
        name: '@example-org/lib',
        private: 'not-a-bool',
        repository: { url: 'https://github.com/example-org/lib-repo' },
        version: '3.1.0',
      }),
    },
  )

  const subject = resolveReleaseSubject(repo)
  assert.equal(subject.redirected, true)
  assert.equal(subject.private, undefined)
  assert.deepEqual(subject.repository, {
    url: 'https://github.com/example-org/lib-repo',
  })
})

test('resolveReleaseSubject throws on non-string or empty publishConfig.directory', t => {
  const emptyDirRepo = createTempRepo(t, {
    name: 'root',
    publishConfig: { directory: '' },
    version: '1.0.0',
  })
  assert.throws(
    () => resolveReleaseSubject(emptyDirRepo),
    /must be a non-empty package-relative path string/,
  )

  const numericDirRepo = createTempRepo(t, {
    name: 'root',
    publishConfig: { directory: 42 },
    version: '1.0.0',
  })
  assert.throws(
    () => resolveReleaseSubject(numericDirRepo),
    /must be a non-empty package-relative path string/,
  )
})

test('resolveReleaseSubject throws when publishConfig.directory resolves to root or escapes it', t => {
  const selfDirRepo = createTempRepo(t, {
    name: 'root',
    publishConfig: { directory: '.' },
    version: '1.0.0',
  })
  assert.throws(
    () => resolveReleaseSubject(selfDirRepo),
    /must resolve to a subdirectory of the repo root/,
  )

  const escapeDirRepo = createTempRepo(t, {
    name: 'root',
    publishConfig: { directory: '../outside' },
    version: '1.0.0',
  })
  assert.throws(
    () => resolveReleaseSubject(escapeDirRepo),
    /must resolve to a subdirectory of the repo root/,
  )
})

test('resolveReleaseSubject throws when redirected subject manifest is missing or incomplete', t => {
  const missingManifestRepo = createTempRepo(t, {
    name: 'root',
    publishConfig: { directory: 'packages/missing' },
    version: '1.0.0',
  })
  assert.throws(
    () => resolveReleaseSubject(missingManifestRepo),
    /points at a directory with no package\.json/,
  )

  const missingFieldsRepo = createTempRepo(
    t,
    {
      name: 'root',
      publishConfig: { directory: 'packages/broken' },
      version: '1.0.0',
    },
    {
      'packages/broken/package.json': JSON.stringify({
        name: 'broken',
      }),
    },
  )
  assert.throws(
    () => resolveReleaseSubject(missingFieldsRepo),
    /must carry a name and a version/,
  )
})
