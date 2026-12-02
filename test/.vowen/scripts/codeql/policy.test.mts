import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'

interface GitSyncCall {
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface GitMockResult {
  status: number | null
  stdout?: string | Buffer | null | undefined
  stderr?: string | Buffer | null | undefined
}

interface PolicyMockState {
  calls: GitSyncCall[]
  handler: (
    args: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => GitMockResult
}

const MOCK_KEY = Symbol.for('vowen.test.codeqlPolicyMocks')
const mockState: PolicyMockState = {
  calls: [],
  handler: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:codeql-policy-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.codeqlPolicyMocks')]
          export function gitSync(args, options) {
            state.calls.push({ args, options })
            return state.handler(args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/codeql/policy.mts') &&
      specifier === '../git/exec.mts'
    ) {
      return { shortCircuit: true, url: 'mock:codeql-policy-git-exec' }
    }
    return nextResolve(specifier, context)
  },
})

const policy = await import('../../../../.vowen/scripts/codeql/policy.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetGitMock(
  handler: PolicyMockState['handler'] = () => ({ status: 0, stdout: '' }),
) {
  mockState.calls.length = 0
  mockState.handler = handler
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-policy-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('constants and re-exports match expected CodeQL policy values', () => {
  assert.equal(policy.CODEQL_ACTION_SHA.length, 40)
  assert.match(policy.CODEQL_ACTION_VERSION, /^v\d+\.\d+\.\d+$/u)
  assert.equal(policy.CODEQL_CONFIG, 'threat-models: [remote]\n')
  assert.equal(policy.CODEQL_LANGUAGE, 'javascript-typescript')
  assert.equal(policy.MAX_CONTEXT_BYTES, 32 * 1024)
  assert.equal(policy.MAX_CONTEXT_LINES, 800)
  assert.equal(policy.isRecord({ a: 1 }), true)
  assert.equal(policy.isRecord(null), false)
  assert.equal(policy.isRecord([]), false)
})

test('sha256 and gitBlobSha compute expected digests for string and binary inputs', () => {
  assert.equal(
    policy.sha256('hello'),
    '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  )
  assert.equal(
    policy.sha256(Buffer.from('hello', 'utf8')),
    '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  )
  assert.equal(
    policy.gitBlobSha(Buffer.from('what is up, doc?')),
    'bd9dbf5aae1a3862dd1526723246b20206e5fc37',
  )
  assert.equal(
    policy.gitBlobSha(Buffer.alloc(0)),
    'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  )
})

test('sourcePathIsAllowed enforces allowlist, segments, extensions, and sensitive files', () => {
  assert.equal(policy.sourcePathIsAllowed('src/index.ts'), true)
  assert.equal(policy.sourcePathIsAllowed('app/routes/home.tsx'), true)
  assert.equal(policy.sourcePathIsAllowed('cmd/cli/main.go'), true)
  assert.equal(policy.sourcePathIsAllowed('crates/core/src/lib.rs'), true)
  assert.equal(policy.sourcePathIsAllowed('internal/auth/check.py'), true)
  assert.equal(policy.sourcePathIsAllowed('lib/util.mjs'), true)
  assert.equal(policy.sourcePathIsAllowed('packages/pkg/index.cjs'), true)
  assert.equal(policy.sourcePathIsAllowed('source/main.cpp'), true)

  // Length, character, and path-prefix rejections
  assert.equal(policy.sourcePathIsAllowed(''), false)
  assert.equal(policy.sourcePathIsAllowed(`src/${'a'.repeat(1024)}.ts`), false)
  assert.equal(policy.sourcePathIsAllowed('/src/index.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src\\index.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/a\0b.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/space file.ts'), false)

  // Dot segments and hidden files
  assert.equal(policy.sourcePathIsAllowed('.'), false)
  assert.equal(policy.sourcePathIsAllowed('..'), false)
  assert.equal(policy.sourcePathIsAllowed('../src/index.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/.hidden/index.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/.env'), false)

  // Denied directory segments (case-insensitive)
  for (const segment of [
    'actions',
    'build',
    'coverage',
    'dist',
    'generated',
    'node_modules',
    'release',
    'releases',
    'security',
    'Test',
    'tests',
    'upstream',
    'vendor',
    'workflow',
    'workflows',
  ]) {
    assert.equal(
      policy.sourcePathIsAllowed(`src/${segment}/file.ts`),
      false,
      `expected denied segment ${segment}`,
    )
  }

  // Outside allowlisted roots
  assert.equal(policy.sourcePathIsAllowed('other/file.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src'), false)

  // Generated and credential/lockfile basenames
  assert.equal(policy.sourcePathIsAllowed('src/types.generated.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/generated.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/types.gen.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/gen.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/package.json'), false)
  assert.equal(policy.sourcePathIsAllowed('src/package-lock.json'), false)
  assert.equal(policy.sourcePathIsAllowed('src/pnpm-lock.yaml'), false)
  assert.equal(policy.sourcePathIsAllowed('src/yarn.lock'), false)
  assert.equal(policy.sourcePathIsAllowed('src/Cargo.lock'), false)
  assert.equal(policy.sourcePathIsAllowed('src/go.sum'), false)
  assert.equal(policy.sourcePathIsAllowed('src/local.env'), false)
  assert.equal(policy.sourcePathIsAllowed('src/local.env.ts'), false)
  assert.equal(policy.sourcePathIsAllowed('src/cert.pem'), false)
  assert.equal(policy.sourcePathIsAllowed('src/private.key'), false)

  // Disallowed extensions
  assert.equal(policy.sourcePathIsAllowed('src/readme.md'), false)
  assert.equal(policy.sourcePathIsAllowed('src/noext'), false)
})

test('assertRegularSourceFile validates regular files and rejects escapes, symlinks, and non-files', async t => {
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, 'src', 'nested'), { recursive: true })
  const goodFile = path.join(dir, 'src', 'nested', 'app.ts')
  writeFileSync(goodFile, 'export const ok = true\n', 'utf8')

  const resolved = await policy.assertRegularSourceFile(
    dir,
    'src/nested/app.ts',
  )
  assert.equal(resolved, goodFile)

  await assert.rejects(
    () => policy.assertRegularSourceFile(dir, 'test/app.ts'),
    /outside the repair allowlist/,
  )

  // Non-directory parent segment
  writeFileSync(path.join(dir, 'lib'), 'not a dir', 'utf8')
  await assert.rejects(
    () => policy.assertRegularSourceFile(dir, 'lib/app.ts'),
    /non-directory parent/,
  )

  // Target path is a directory instead of a regular file
  mkdirSync(path.join(dir, 'src', 'dir.ts'))
  await assert.rejects(
    () => policy.assertRegularSourceFile(dir, 'src/dir.ts'),
    /not a regular file/,
  )

  // Symbolic link in path
  symlinkSync(goodFile, path.join(dir, 'src', 'link.ts'))
  await assert.rejects(
    () => policy.assertRegularSourceFile(dir, 'src/link.ts'),
    /symbolic link/,
  )

  // Repository escape guard (defense-in-depth)
  const relMock = mock.method(path, 'relative', () => '../escape')
  t.after(() => relMock.mock.restore())
  await assert.rejects(
    () => policy.assertRegularSourceFile(dir, 'src/nested/app.ts'),
    /escapes the repository/,
  )
})

test('gitText and gitBuffer return stdout on exit 0 and throw on non-zero exit', () => {
  resetGitMock(() => ({ status: 0, stdout: 'abc123\n' }))
  assert.equal(policy.gitText('/repo', ['rev-parse', 'HEAD']), 'abc123\n')
  assert.deepEqual(mockState.calls[0], {
    args: ['rev-parse', 'HEAD'],
    options: { cwd: '/repo' },
  })

  resetGitMock(() => ({ status: 0, stdout: undefined }))
  assert.equal(policy.gitText('/repo', ['status']), '')

  resetGitMock(() => ({ status: 128, stdout: '' }))
  assert.throws(
    () => policy.gitText('/repo', ['rev-parse', 'HEAD']),
    /Trusted Git read failed.*exit 128/,
  )

  const buf = Buffer.from([1, 2, 3])
  resetGitMock(() => ({ status: 0, stdout: buf }))
  assert.equal(policy.gitBuffer('/repo', ['cat-file']), buf)
  assert.deepEqual(mockState.calls[0]?.options, {
    cwd: '/repo',
    stdioString: false,
  })

  resetGitMock(() => ({ status: 0, stdout: 'text-fallback' }))
  assert.deepEqual(
    policy.gitBuffer('/repo', ['status']),
    Buffer.from('text-fallback'),
  )

  resetGitMock(() => ({ status: 0, stdout: null }))
  assert.deepEqual(policy.gitBuffer('/repo', ['status']), Buffer.alloc(0))

  resetGitMock(() => ({ status: 1 }))
  assert.throws(
    () => policy.gitBuffer('/repo', ['status']),
    /Trusted Git read failed.*exit 1/,
  )
})

test('assertCommit and assertCleanSource verify commit SHA and clean working tree', () => {
  const validSha = 'a'.repeat(40)
  assert.throws(
    () => policy.assertCommit('/repo', 'not-a-sha'),
    /full Git object ID/,
  )

  resetGitMock(() => ({ status: 0, stdout: `${'b'.repeat(40)}\n` }))
  assert.throws(
    () => policy.assertCommit('/repo', validSha),
    /CodeQL base commit changed/,
  )

  resetGitMock(() => ({ status: 0, stdout: `${validSha}\n` }))
  assert.doesNotThrow(() => policy.assertCommit('/repo', validSha))

  resetGitMock(() => ({ status: 0, stdout: Buffer.alloc(0) }))
  assert.doesNotThrow(() => policy.assertCleanSource('/repo'))

  resetGitMock(() => ({ status: 0, stdout: Buffer.from(' M src/a.ts\0') }))
  assert.throws(
    () => policy.assertCleanSource('/repo'),
    /checkout is not clean/,
  )
})

test('readBoundBlob validates allowlist, git ls-tree output, and UTF-8 text', () => {
  const commit = '0123456789abcdef0123456789abcdef01234567'
  const blobSha = 'f'.repeat(40)

  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'dist/bundle.js'),
    /outside the repair allowlist/,
  )

  // Missing entry
  resetGitMock(() => ({ status: 0, stdout: '' }))
  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'src/a.ts'),
    /not one regular Git blob/,
  )

  // Multiple entries
  resetGitMock(() => ({
    status: 0,
    stdout: `100644 blob ${blobSha}\tsrc/a.ts\x00100644 blob ${blobSha}\tsrc/b.ts\x00`,
  }))
  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'src/a.ts'),
    /not one regular Git blob/,
  )

  // Symlink / tree mode
  resetGitMock(() => ({
    status: 0,
    stdout: `120000 blob ${blobSha}\tsrc/a.ts\0`,
  }))
  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'src/a.ts'),
    /not one regular Git blob/,
  )

  // Mismatched path returned by ls-tree
  resetGitMock(() => ({
    status: 0,
    stdout: `100644 blob ${blobSha}\tsrc/other.ts\0`,
  }))
  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'src/a.ts'),
    /returned a different path/,
  )

  // Invalid UTF-8 bytes in blob
  resetGitMock(args =>
    args[0] === 'ls-tree'
      ? { status: 0, stdout: `100644 blob ${blobSha}\tsrc/a.ts\0` }
      : { status: 0, stdout: Buffer.from([0xff, 0xfe]) },
  )
  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'src/a.ts'),
    /not valid UTF-8 text/,
  )

  // NUL byte in blob
  resetGitMock(args =>
    args[0] === 'ls-tree'
      ? { status: 0, stdout: `100644 blob ${blobSha}\tsrc/a.ts\0` }
      : { status: 0, stdout: Buffer.from('const a = 1\0\n') },
  )
  assert.throws(
    () => policy.readBoundBlob('/repo', commit, 'src/a.ts'),
    /not valid UTF-8 text/,
  )

  // Valid 100755 executable blob
  const expected = Buffer.from('#!/usr/bin/env node\nconsole.log(1)\n', 'utf8')
  resetGitMock(args =>
    args[0] === 'ls-tree'
      ? { status: 0, stdout: `100755 blob ${blobSha}\tsrc/bin.mjs\0` }
      : { status: 0, stdout: expected },
  )
  assert.equal(policy.readBoundBlob('/repo', commit, 'src/bin.mjs'), expected)
})

test('makeSourceContext extracts bounded line windows and rejects invalid inputs', () => {
  assert.throws(
    () => policy.makeSourceContext(Buffer.from('a\n'), 0),
    /positive integer/,
  )
  assert.throws(
    () => policy.makeSourceContext(Buffer.from('a\n'), 1.5),
    /positive integer/,
  )
  assert.throws(
    () => policy.makeSourceContext(Buffer.from([0xff, 0xfe]), 1),
    /not valid UTF-8 text/,
  )
  assert.throws(
    () => policy.makeSourceContext(Buffer.from('a\0b'), 1),
    /not valid UTF-8 text/,
  )
  assert.throws(
    () => policy.makeSourceContext(Buffer.from('one\ntwo'), 3),
    /outside its bound source file/,
  )

  const crlf = policy.makeSourceContext(Buffer.from('one\r\ntwo\r\nthree'), 2)
  assert.deepEqual(crlf, {
    content: 'one\ntwo\nthree',
    startLine: 1,
    endLine: 3,
    sha256: policy.sha256('one\ntwo\nthree'),
  })

  // Wide file (> 161 lines) centers around alertLine with radius 80
  const manyLines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`)
  const windowed = policy.makeSourceContext(
    Buffer.from(manyLines.join('\n')),
    100,
  )
  assert.equal(windowed.startLine, 20)
  assert.equal(windowed.endLine, 180)

  // Trim from both start and end when context exceeds MAX_CONTEXT_BYTES
  const fatLines = Array.from(
    { length: 40 },
    (_, i) => `${i + 1}: ${'x'.repeat(1200)}`,
  )
  const trimmedFromEnd = policy.makeSourceContext(
    Buffer.from(fatLines.join('\n')),
    10,
  )
  assert.ok(
    Buffer.byteLength(trimmedFromEnd.content) <= policy.MAX_CONTEXT_BYTES,
  )
  assert.ok(trimmedFromEnd.startLine >= 1 && trimmedFromEnd.startLine <= 10)
  assert.ok(trimmedFromEnd.endLine >= 10 && trimmedFromEnd.endLine <= 40)

  const trimmedFromStart = policy.makeSourceContext(
    Buffer.from(fatLines.join('\n')),
    35,
  )
  assert.ok(
    Buffer.byteLength(trimmedFromStart.content) <= policy.MAX_CONTEXT_BYTES,
  )
  assert.ok(trimmedFromStart.startLine > 1 && trimmedFromStart.startLine <= 35)
  assert.ok(trimmedFromStart.endLine >= 35 && trimmedFromStart.endLine <= 40)

  // Single line larger than MAX_CONTEXT_BYTES cannot fit
  const hugeLine = Buffer.from('x'.repeat(policy.MAX_CONTEXT_BYTES + 10))
  assert.throws(
    () => policy.makeSourceContext(hugeLine, 1),
    /no source context within the model limit/,
  )
})

test('validateProposal checks schema, binding, limits, and edit validity', () => {
  const ctxSha = policy.sha256('example')

  assert.throws(
    () => policy.validateProposal(null, ctxSha),
    /invalid top-level schema/,
  )
  assert.throws(
    () =>
      policy.validateProposal(
        { status: 'abstain', edits: [], rationale: 'ok' },
        ctxSha,
      ),
    /invalid top-level schema/,
  )

  const badMetadataCases: unknown[] = [
    { status: 'invalid', edits: [], rationale: 'ok', sourceSha256: ctxSha },
    { status: 'abstain', edits: {}, rationale: 'ok', sourceSha256: ctxSha },
    { status: 'abstain', edits: [], rationale: '', sourceSha256: ctxSha },
    {
      status: 'abstain',
      edits: [],
      rationale: 'a'.repeat(2049),
      sourceSha256: ctxSha,
    },
    { status: 'abstain', edits: [], rationale: 'a\0b', sourceSha256: ctxSha },
    { status: 'abstain', edits: [], rationale: 'ok', sourceSha256: 'wrong' },
  ]
  for (const candidate of badMetadataCases) {
    assert.throws(
      () => policy.validateProposal(candidate, ctxSha),
      /failed schema or source binding checks/,
    )
  }

  // Too many edits (> 32)
  assert.throws(
    () =>
      policy.validateProposal(
        {
          status: 'patch',
          edits: Array.from({ length: 33 }, (_, i) => ({
            startLine: i + 1,
            endLine: i + 1,
            replacement: 'x',
          })),
          rationale: 'many edits',
          sourceSha256: ctxSha,
        },
        ctxSha,
      ),
    /too many edits/,
  )

  // Invalid edit schema
  assert.throws(
    () =>
      policy.validateProposal(
        {
          status: 'patch',
          edits: [{ startLine: 1, endLine: 1 }],
          rationale: 'bad edit',
          sourceSha256: ctxSha,
        },
        ctxSha,
      ),
    /invalid edit schema/,
  )

  // Invalid or overlapping edit values
  const badEdits = [
    [{ startLine: 0, endLine: 1, replacement: 'x' }],
    [{ startLine: 1.5, endLine: 2, replacement: 'x' }],
    [{ startLine: 3, endLine: 2, replacement: 'x' }],
    [
      { startLine: 1, endLine: 3, replacement: 'a' },
      { startLine: 3, endLine: 4, replacement: 'b' },
    ],
    [{ startLine: 1, endLine: 1, replacement: 123 }],
    [{ startLine: 1, endLine: 1, replacement: 'a\0b' }],
    [{ startLine: 1, endLine: 1, replacement: 'a\rb' }],
    [{ startLine: 1, endLine: 1, replacement: 'x'.repeat(4097) }],
  ]
  for (const edits of badEdits) {
    assert.throws(
      () =>
        policy.validateProposal(
          {
            status: 'patch',
            edits,
            rationale: 'bad edit values',
            sourceSha256: ctxSha,
          },
          ctxSha,
        ),
      /invalid or overlapping edit/,
    )
  }

  // Total replacement bytes > 16 KiB
  assert.throws(
    () =>
      policy.validateProposal(
        {
          status: 'patch',
          edits: Array.from({ length: 5 }, (_, i) => ({
            startLine: i * 2 + 1,
            endLine: i * 2 + 1,
            replacement: 'x'.repeat(4000),
          })),
          rationale: 'too big total',
          sourceSha256: ctxSha,
        },
        ctxSha,
      ),
    /total edit size limit/,
  )

  // Status vs edits count mismatch
  assert.throws(
    () =>
      policy.validateProposal(
        {
          status: 'patch',
          edits: [],
          rationale: 'empty patch',
          sourceSha256: ctxSha,
        },
        ctxSha,
      ),
    /status does not match its edits/,
  )
  assert.throws(
    () =>
      policy.validateProposal(
        {
          status: 'abstain',
          edits: [{ startLine: 1, endLine: 1, replacement: 'x' }],
          rationale: 'abstain with edit',
          sourceSha256: ctxSha,
        },
        ctxSha,
      ),
    /status does not match its edits/,
  )

  // Valid abstain and valid patch
  const abstain = policy.validateProposal(
    {
      status: 'abstain',
      edits: [],
      rationale: 'No safe fix.',
      sourceSha256: ctxSha,
    },
    ctxSha,
  )
  assert.equal(abstain.status, 'abstain')
  assert.deepEqual(abstain.edits, [])

  const patch = policy.validateProposal(
    {
      status: 'patch',
      edits: [
        { startLine: 1, endLine: 2, replacement: 'safeA()' },
        { startLine: 5, endLine: 5, replacement: 'safeB()' },
      ],
      rationale: 'Escape user input.',
      sourceSha256: ctxSha,
    },
    ctxSha,
  )
  assert.equal(patch.status, 'patch')
  assert.equal(patch.edits.length, 2)
})

test('readJsonFile, writeJsonFile, and sameKeys handle JSON I/O and key comparison', async t => {
  const dir = makeTempDir(t)
  const file = path.join(dir, 'data.json')

  await policy.writeJsonFile(file, { b: 2, a: 1 })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  // Ensure cleanup works regardless of permissions
  chmodSync(file, 0o600)

  const parsed = await policy.readJsonFile(file)
  assert.deepEqual(parsed, { b: 2, a: 1 })

  const badJson = path.join(dir, 'bad.json')
  writeFileSync(badJson, '{not json', 'utf8')
  await assert.rejects(() => policy.readJsonFile(badJson), SyntaxError)

  assert.equal(policy.sameKeys({ b: 1, a: 2 }, ['a', 'b']), true)
  assert.equal(policy.sameKeys({ a: 1 }, ['a', 'b']), false)
  assert.equal(policy.sameKeys({ a: 1, c: 2 }, ['a', 'b']), false)
})
