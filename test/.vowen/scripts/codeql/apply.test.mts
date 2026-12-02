import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type {
  GitSyncOptions,
  GitSyncResult,
} from '../../../../.vowen/scripts/git/exec.mts'
import type {
  CodeqlBundle,
  CodeqlProposal,
} from '../../../../.vowen/scripts/codeql/policy.mts'

type GitSyncFn = (
  args: readonly string[],
  options?: GitSyncOptions | undefined,
) => GitSyncResult

type GitSyncOverride = (
  args: readonly string[],
  options: GitSyncOptions | undefined,
  realGitSync: GitSyncFn,
) => GitSyncResult

interface ApplyMockState {
  gitSyncOverride: GitSyncOverride | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.codeqlApplyMocks')
const mockState: ApplyMockState = {
  gitSyncOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const REAL_GIT_EXEC_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/git/exec.mts', import.meta.url),
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:codeql-apply-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { gitSync as realGitSync } from ${JSON.stringify(REAL_GIT_EXEC_URL)}
          const state = globalThis[Symbol.for('vowen.test.codeqlApplyMocks')]
          export function gitSync(args, options) {
            return state.gitSyncOverride
              ? state.gitSyncOverride(args, options, realGitSync)
              : realGitSync(args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes('/.vowen/scripts/codeql/') &&
      specifier === '../git/exec.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:codeql-apply-git-exec',
      }
    }
    return nextResolve(specifier, context)
  },
})

const { gitBlobSha, makeSourceContext, sha256 } =
  await import('../../../../.vowen/scripts/codeql/policy.mts')
const { applyCodeqlProposal, candidateTreeDigest, parseCodeqlBundle } =
  await import('../../../../.vowen/scripts/codeql/apply.mts')

test.after(() => {
  mockState.gitSyncOverride = undefined
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createTempRepo(
  t: test.TestContext,
  files: Record<string, string> = {
    'src/app.ts': 'const a = 1\nconst b = eval(input)\nconst c = 3\n',
  },
  options: { executable?: boolean } = {},
): { repoDir: string; commit: string } {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-apply-'))
  t.after(() => {
    mockState.gitSyncOverride = undefined
    rmSync(repoDir, { recursive: true, force: true })
  })
  git(repoDir, 'init')
  git(repoDir, 'config', 'user.name', 'Test User')
  git(repoDir, 'config', 'user.email', 'test@example.com')
  git(repoDir, 'config', 'commit.gpgsign', 'false')
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, content, 'utf8')
    if (options.executable) {
      chmodSync(absPath, 0o755)
    }
  }
  git(repoDir, 'add', '-A')
  git(repoDir, 'commit', '-m', 'init')
  const commit = git(repoDir, 'rev-parse', 'HEAD')
  return { repoDir, commit }
}

function makeBundle(
  commit: string,
  filePath: string,
  content: string,
  alertLine: number,
  options: { helpText?: string } = {},
): CodeqlBundle {
  const buf = Buffer.from(content, 'utf8')
  const context = makeSourceContext(buf, alertLine)
  return {
    schemaVersion: 1,
    repository: {
      id: 42,
      fullName: 'owner/repo',
      defaultBranch: 'main',
    },
    run: {
      id: '1001',
      attempt: '1',
    },
    alert: {
      number: 7,
      ruleId: 'js/code-injection',
      path: filePath,
      startLine: alertLine,
      endLine: alertLine,
      message: 'Unsafe eval',
      ref: 'refs/heads/main',
    },
    sourceBinding: {
      schemaVersion: 1,
      baseCommit: commit,
      path: filePath,
      gitBlobSha: gitBlobSha(buf),
      fileSha256: sha256(buf),
      fileBytes: buf.byteLength,
      contextStartLine: context.startLine,
      contextEndLine: context.endLine,
      contextSha256: context.sha256,
    },
    modelInput: {
      alert: {
        message: 'Unsafe eval',
        path: filePath,
        ruleId: 'js/code-injection',
        ...(options.helpText !== undefined
          ? { helpText: options.helpText }
          : {}),
      },
      source: {
        content: context.content,
        sourceSha256: context.sha256,
        startLine: context.startLine,
      },
    },
  }
}

test('parseCodeqlBundle accepts valid bundles with and without helpText', () => {
  const commit = 'a'.repeat(40)
  const content = 'const x = 1\nconst y = 2\n'
  const withoutHelp = makeBundle(commit, 'src/app.ts', content, 1)
  assert.deepEqual(parseCodeqlBundle(withoutHelp), withoutHelp)

  const withHelp = makeBundle(commit, 'src/app.ts', content, 1, {
    helpText: 'Avoid eval',
  })
  assert.deepEqual(parseCodeqlBundle(withHelp), withHelp)

  const withAlertHelp = structuredClone(withoutHelp) as unknown as Record<
    string,
    unknown
  >
  ;(withAlertHelp['alert'] as Record<string, unknown>)['helpText'] = 'Alert doc'
  assert.deepEqual(parseCodeqlBundle(withAlertHelp), withAlertHelp)
})

test('parseCodeqlBundle rejects invalid top-level and nested schemas', () => {
  const commit = 'a'.repeat(40)
  const base = makeBundle(commit, 'src/app.ts', 'const x = 1\n', 1)

  assert.throws(
    () => parseCodeqlBundle(null),
    /CodeQL bundle has an invalid schema\./,
  )
  assert.throws(
    () => parseCodeqlBundle([]),
    /CodeQL bundle has an invalid schema\./,
  )
  assert.throws(
    () => parseCodeqlBundle({ ...base, schemaVersion: 2 }),
    /CodeQL bundle has an invalid schema\./,
  )
  assert.throws(
    () => parseCodeqlBundle({ ...base, extra: true }),
    /CodeQL bundle has an invalid schema\./,
  )

  for (const key of [
    'sourceBinding',
    'repository',
    'run',
    'alert',
    'modelInput',
  ] as const) {
    const mutated = structuredClone(base) as unknown as Record<string, unknown>
    mutated[key] = 'not-an-object'
    assert.throws(
      () => parseCodeqlBundle(mutated),
      new RegExp(`CodeQL bundle field is not an object: ${key}`),
    )
  }

  for (const nestedKey of ['source', 'alert'] as const) {
    const mutated = structuredClone(base) as unknown as {
      modelInput: Record<string, unknown>
    }
    mutated.modelInput[nestedKey] = 123
    assert.throws(
      () => parseCodeqlBundle(mutated),
      new RegExp(`CodeQL bundle field is not an object: ${nestedKey}`),
    )
  }

  const badNestedCases: Array<(b: Record<string, unknown>) => void> = [
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['extra'] = 1
    },
    b => {
      ;(b['repository'] as Record<string, unknown>)['extra'] = 1
    },
    b => {
      ;(b['run'] as Record<string, unknown>)['extra'] = 1
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['extra'] = 1
    },
    b => {
      ;(b['modelInput'] as Record<string, unknown>)['extra'] = 1
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['source']!['extra'] = 1
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['extra'] = 1
    },
  ]
  for (const mutate of badNestedCases) {
    const copy = structuredClone(base) as unknown as Record<string, unknown>
    mutate(copy)
    assert.throws(
      () => parseCodeqlBundle(copy),
      /CodeQL bundle has an invalid nested schema\./,
    )
  }
})

test('parseCodeqlBundle rejects invalid field types and identity mismatches', () => {
  const commit = 'a'.repeat(40)
  const base = makeBundle(commit, 'src/app.ts', 'const x = 1\n', 1)

  const bindingInvalid: Array<(b: Record<string, unknown>) => void> = [
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['schemaVersion'] = 2
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['baseCommit'] = 'bad'
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['path'] = 42
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['gitBlobSha'] = 'bad'
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['fileSha256'] = 'bad'
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['fileBytes'] = 1.5
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['contextStartLine'] = 1.5
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['contextEndLine'] = 1.5
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['contextSha256'] = 'bad'
    },
  ]
  for (const mutate of bindingInvalid) {
    const copy = structuredClone(base) as unknown as Record<string, unknown>
    mutate(copy)
    assert.throws(
      () => parseCodeqlBundle(copy),
      /CodeQL bundle contains invalid source binding fields\./,
    )
  }

  const repoRunInvalid: Array<(b: Record<string, unknown>) => void> = [
    b => {
      ;(b['repository'] as Record<string, unknown>)['id'] = 0
    },
    b => {
      ;(b['repository'] as Record<string, unknown>)['fullName'] = 1
    },
    b => {
      ;(b['repository'] as Record<string, unknown>)['defaultBranch'] = 1
    },
    b => {
      ;(b['run'] as Record<string, unknown>)['id'] = 1001
    },
    b => {
      ;(b['run'] as Record<string, unknown>)['attempt'] = 1
    },
  ]
  for (const mutate of repoRunInvalid) {
    const copy = structuredClone(base) as unknown as Record<string, unknown>
    mutate(copy)
    assert.throws(
      () => parseCodeqlBundle(copy),
      /CodeQL bundle contains invalid repository or run fields\./,
    )
  }

  const alertInvalid: Array<(b: Record<string, unknown>) => void> = [
    b => {
      ;(b['alert'] as Record<string, unknown>)['number'] = '7'
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['ruleId'] = 1
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['path'] = 1
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['startLine'] = '1'
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['endLine'] = '1'
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['message'] = 1
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['ref'] = 1
    },
  ]
  for (const mutate of alertInvalid) {
    const copy = structuredClone(base) as unknown as Record<string, unknown>
    mutate(copy)
    assert.throws(
      () => parseCodeqlBundle(copy),
      /CodeQL bundle contains invalid alert fields\./,
    )
  }

  const modelInvalid: Array<(b: Record<string, unknown>) => void> = [
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['source']!['content'] = 1
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['source']!['sourceSha256'] = 'bad'
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['source']!['startLine'] = '1'
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['message'] = 1
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['path'] = 1
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['ruleId'] = 1
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['helpText'] = 123
    },
  ]
  for (const mutate of modelInvalid) {
    const copy = structuredClone(base) as unknown as Record<string, unknown>
    mutate(copy)
    assert.throws(
      () => parseCodeqlBundle(copy),
      /CodeQL bundle contains invalid bound fields\./,
    )
  }

  const identityInvalid: Array<(b: Record<string, unknown>) => void> = [
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['path'] = 'README.md'
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['number'] = 0
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['startLine'] = 0
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['startLine'] = 3
      ;(b['alert'] as Record<string, unknown>)['endLine'] = 2
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['fileBytes'] = 0
    },
    b => {
      ;(b['run'] as Record<string, unknown>)['id'] = 'abc'
    },
    b => {
      ;(b['run'] as Record<string, unknown>)['attempt'] = 'abc'
    },
    b => {
      ;(b['alert'] as Record<string, unknown>)['path'] = 'src/other.ts'
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['path'] = 'src/other.ts'
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['alert']!['ruleId'] = 'js/other'
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['source']!['startLine'] = 2
    },
    b => {
      const mi = b['modelInput'] as Record<string, Record<string, unknown>>
      mi['source']!['sourceSha256'] = 'b'.repeat(64)
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['contextEndLine'] = 0
    },
    b => {
      ;(b['sourceBinding'] as Record<string, unknown>)['contextEndLine'] = 801
    },
  ]
  for (const mutate of identityInvalid) {
    const copy = structuredClone(base) as unknown as Record<string, unknown>
    mutate(copy)
    assert.throws(
      () => parseCodeqlBundle(copy),
      /CodeQL bundle identity fields do not agree\./,
    )
  }
})

test('candidateTreeDigest hashes regular and executable files and rejects non-regular entries', t => {
  const { repoDir, commit } = createTempRepo(
    t,
    { 'src/app.ts': 'const a = 1\n' },
    { executable: true },
  )
  const digest = candidateTreeDigest(
    repoDir,
    commit,
    'src/app.ts',
    Buffer.from('const a = 2\n', 'utf8'),
  )
  assert.match(digest, /^[a-f0-9]{64}$/u)

  assert.throws(
    () =>
      candidateTreeDigest(
        repoDir,
        commit,
        'src/missing.ts',
        Buffer.from('const a = 2\n', 'utf8'),
      ),
    /CodeQL base source mode is not a regular Git file\./,
  )

  symlinkSync('app.ts', path.join(repoDir, 'src/link.ts'))
  git(repoDir, 'add', 'src/link.ts')
  git(repoDir, 'commit', '-m', 'symlink')
  const symCommit = git(repoDir, 'rev-parse', 'HEAD')
  assert.throws(
    () =>
      candidateTreeDigest(
        repoDir,
        symCommit,
        'src/link.ts',
        Buffer.from('const a = 2\n', 'utf8'),
      ),
    /CodeQL base source mode is not a regular Git file\./,
  )
})

test('candidateTreeDigest handles git hash-object and tree command errors', t => {
  const { repoDir, commit } = createTempRepo(t)
  const candidate = Buffer.from('const a = 2\n', 'utf8')

  mockState.gitSyncOverride = (args, options, realGitSync) => {
    if (args[0] === 'hash-object') {
      return {
        pid: 1,
        output: [null, '', 'err'],
        stdout: Buffer.alloc(0),
        stderr: Buffer.from('err'),
        status: 1,
        signal: null,
      }
    }
    return realGitSync(args, options)
  }
  assert.throws(
    () => candidateTreeDigest(repoDir, commit, 'src/app.ts', candidate),
    /Git could not bind the candidate source blob\./,
  )

  mockState.gitSyncOverride = (args, options, realGitSync) => {
    if (args[0] === 'hash-object') {
      return {
        pid: 1,
        output: [null, '', ''],
        stdout: Buffer.from(`${'0'.repeat(40)}\n`),
        stderr: Buffer.alloc(0),
        status: 0,
        signal: null,
      }
    }
    return realGitSync(args, options)
  }
  assert.throws(
    () => candidateTreeDigest(repoDir, commit, 'src/app.ts', candidate),
    /Candidate Git blob identity does not match its content\./,
  )

  for (const failingCommand of ['read-tree', 'update-index', 'write-tree']) {
    mockState.gitSyncOverride = (args, options, realGitSync) => {
      if (args[0] === failingCommand) {
        return {
          pid: 1,
          output: [null, '', 'fail'],
          stdout: Buffer.alloc(0),
          stderr: Buffer.from('fail'),
          status: 1,
          signal: null,
        }
      }
      return realGitSync(args, options)
    }
    assert.throws(
      () => candidateTreeDigest(repoDir, commit, 'src/app.ts', candidate),
      new RegExp(`Git could not bind the candidate tree: ${failingCommand}`),
    )
  }

  mockState.gitSyncOverride = (args, options, realGitSync) => {
    if (args[0] === 'write-tree') {
      return {
        pid: 1,
        output: [null, '', ''],
        stdout: Buffer.from('not-a-sha\n'),
        stderr: Buffer.alloc(0),
        status: 0,
        signal: null,
      }
    }
    return realGitSync(args, options)
  }
  assert.throws(
    () => candidateTreeDigest(repoDir, commit, 'src/app.ts', candidate),
    /Git returned an invalid candidate tree identity\./,
  )
})

test('applyCodeqlProposal applies LF and CRLF edits and writes candidate binding', async t => {
  const lfContent = 'const a = 1\nconst b = eval(input)\nconst c = 3\n'
  const { repoDir, commit } = createTempRepo(t, { 'src/app.ts': lfContent })
  const artifactDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-apply-out-'))
  t.after(() => rmSync(artifactDir, { recursive: true, force: true }))

  const bundle = makeBundle(commit, 'src/app.ts', lfContent, 2)
  const bundleFile = path.join(artifactDir, 'bundle.json')
  const proposalFile = path.join(artifactDir, 'proposal.json')
  const outputFile = path.join(artifactDir, 'binding.json')
  const proposal: CodeqlProposal = {
    status: 'patch',
    edits: [
      { startLine: 1, endLine: 1, replacement: 'const a = 10' },
      { startLine: 2, endLine: 2, replacement: 'const b = safeParse(input)' },
    ],
    rationale: 'Replace eval with safeParse',
    sourceSha256: bundle.sourceBinding.contextSha256,
  }
  writeFileSync(bundleFile, JSON.stringify(bundle), 'utf8')
  writeFileSync(proposalFile, JSON.stringify(proposal), 'utf8')

  const binding = await applyCodeqlProposal(repoDir, {
    bundleFile,
    proposalFile,
    output: outputFile,
  })
  assert.equal(binding.schemaVersion, 1)
  assert.equal(binding.baseCommit, commit)
  assert.equal(binding.path, 'src/app.ts')
  assert.equal(
    readFileSync(path.join(repoDir, 'src/app.ts'), 'utf8'),
    'const a = 10\nconst b = safeParse(input)\nconst c = 3\n',
  )
  assert.equal(statSync(outputFile).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(outputFile, 'utf8')), {
    ...binding,
  })

  // CRLF preservation test
  const crlfContent = 'const a = 1\r\nconst b = eval(input)\r\n'
  const { repoDir: crlfRepo, commit: crlfCommit } = createTempRepo(t, {
    'src/app.ts': crlfContent,
  })
  const crlfBundle = makeBundle(crlfCommit, 'src/app.ts', crlfContent, 2)
  const crlfBundleFile = path.join(artifactDir, 'crlf-bundle.json')
  const crlfProposalFile = path.join(artifactDir, 'crlf-proposal.json')
  const crlfOutput = path.join(artifactDir, 'crlf-binding.json')
  writeFileSync(crlfBundleFile, JSON.stringify(crlfBundle), 'utf8')
  writeFileSync(
    crlfProposalFile,
    JSON.stringify({
      status: 'patch',
      edits: [
        { startLine: 2, endLine: 2, replacement: 'const b = safe(input)' },
      ],
      rationale: 'Remove eval',
      sourceSha256: crlfBundle.sourceBinding.contextSha256,
    }),
    'utf8',
  )
  await applyCodeqlProposal(crlfRepo, {
    bundleFile: crlfBundleFile,
    proposalFile: crlfProposalFile,
    output: crlfOutput,
  })
  assert.equal(
    readFileSync(path.join(crlfRepo, 'src/app.ts'), 'utf8'),
    'const a = 1\r\nconst b = safe(input)\r\n',
  )
})

test('applyCodeqlProposal rejects invalid model context, abstains, bad edits, and workspace drift', async t => {
  const lines = Array.from({ length: 100 }, (_, i) => `const v${i + 1} = ${i}`)
  const content = `${lines.join('\n')}\n`
  const { repoDir, commit } = createTempRepo(t, { 'src/app.ts': content })
  const artifactDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-apply-err-'))
  t.after(() => rmSync(artifactDir, { recursive: true, force: true }))

  const bundle = makeBundle(commit, 'src/app.ts', content, 95)
  const bundleFile = path.join(artifactDir, 'bundle.json')
  const proposalFile = path.join(artifactDir, 'proposal.json')
  const output = path.join(artifactDir, 'binding.json')

  // Model input mismatch
  const badModelBundle = structuredClone(bundle) as unknown as {
    modelInput: { source: { content: string } }
  }
  badModelBundle.modelInput.source.content = 'tampered'
  writeFileSync(bundleFile, JSON.stringify(badModelBundle), 'utf8')
  writeFileSync(
    proposalFile,
    JSON.stringify({
      status: 'abstain',
      edits: [],
      rationale: 'abstain',
      sourceSha256: bundle.sourceBinding.contextSha256,
    }),
    'utf8',
  )
  await assert.rejects(
    () =>
      applyCodeqlProposal(repoDir, {
        bundleFile,
        proposalFile,
        output,
      }),
    /ODAI model input does not match the captured source context\./,
  )

  // Abstain proposal
  writeFileSync(bundleFile, JSON.stringify(bundle), 'utf8')
  await assert.rejects(
    () =>
      applyCodeqlProposal(repoDir, {
        bundleFile,
        proposalFile,
        output,
      }),
    /ODAI abstained; no CodeQL candidate can be built\./,
  )

  // Edit outside context (before contextStartLine)
  writeFileSync(
    proposalFile,
    JSON.stringify({
      status: 'patch',
      edits: [{ startLine: 1, endLine: 1, replacement: 'const v1 = 999' }],
      rationale: 'outside context',
      sourceSha256: bundle.sourceBinding.contextSha256,
    }),
    'utf8',
  )
  await assert.rejects(
    () =>
      applyCodeqlProposal(repoDir, {
        bundleFile,
        proposalFile,
        output,
      }),
    /ODAI edit range is outside its bound source context\./,
  )

  // Edit outside context (after contextEndLine)
  writeFileSync(
    proposalFile,
    JSON.stringify({
      status: 'patch',
      edits: [
        {
          startLine: bundle.sourceBinding.contextEndLine + 1,
          endLine: bundle.sourceBinding.contextEndLine + 1,
          replacement: 'const x = 1',
        },
      ],
      rationale: 'after context',
      sourceSha256: bundle.sourceBinding.contextSha256,
    }),
    'utf8',
  )
  await assert.rejects(
    () =>
      applyCodeqlProposal(repoDir, {
        bundleFile,
        proposalFile,
        output,
      }),
    /ODAI edit range is outside its bound source context\./,
  )

  // No-op proposal
  writeFileSync(
    proposalFile,
    JSON.stringify({
      status: 'patch',
      edits: [{ startLine: 95, endLine: 95, replacement: 'const v95 = 94' }],
      rationale: 'no-op',
      sourceSha256: bundle.sourceBinding.contextSha256,
    }),
    'utf8',
  )
  await assert.rejects(
    () =>
      applyCodeqlProposal(repoDir, {
        bundleFile,
        proposalFile,
        output,
      }),
    /ODAI proposal does not change the bound source file\./,
  )

  // Workspace source differs from captured Git blob (when status check is bypassed)
  writeFileSync(
    proposalFile,
    JSON.stringify({
      status: 'patch',
      edits: [{ startLine: 95, endLine: 95, replacement: 'const v95 = 999' }],
      rationale: 'valid edit',
      sourceSha256: bundle.sourceBinding.contextSha256,
    }),
    'utf8',
  )
  writeFileSync(path.join(repoDir, 'src/app.ts'), `${content}// drifted\n`)
  mockState.gitSyncOverride = (args, options, realGitSync) => {
    if (args[0] === 'status') {
      return {
        pid: 1,
        output: [null, '', ''],
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        status: 0,
        signal: null,
      }
    }
    return realGitSync(args, options)
  }
  await assert.rejects(
    () =>
      applyCodeqlProposal(repoDir, {
        bundleFile,
        proposalFile,
        output,
      }),
    /Workspace source differs from the captured Git blob\./,
  )

  // Reset file and test unexpected git status after write
  git(repoDir, 'checkout', '--', 'src/app.ts')
  for (const badPorcelain of [
    ' M src/app.ts\0?? src/extra.ts\0',
    ' M src/other.ts\0',
    'A  src/app.ts\0',
  ]) {
    git(repoDir, 'checkout', '--', 'src/app.ts')
    let statusCalls = 0
    mockState.gitSyncOverride = (args, options, realGitSync) => {
      if (args[0] === 'status') {
        statusCalls += 1
        if (statusCalls === 2) {
          return {
            pid: 1,
            output: [null, '', ''],
            stdout: Buffer.from(badPorcelain),
            stderr: Buffer.alloc(0),
            status: 0,
            signal: null,
          }
        }
      }
      return realGitSync(args, options)
    }
    await assert.rejects(
      () =>
        applyCodeqlProposal(repoDir, {
          bundleFile,
          proposalFile,
          output,
        }),
      /CodeQL candidate changed files outside its single bound source path\./,
    )
  }
})
