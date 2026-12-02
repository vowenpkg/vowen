import { readFile, writeFile } from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  CandidateBinding,
  CodeqlBundle,
  CodeqlProposal,
} from './policy.mts'
import {
  assertCleanSource,
  assertRegularSourceFile,
  gitBlobSha,
  gitBuffer,
  gitText,
  isRecord,
  readJsonFile,
  sameKeys,
  sha256,
  sourcePathIsAllowed,
  validateProposal,
  writeJsonFile,
} from './policy.mts'
import { assertBundleSource } from './prepare.mts'
import { gitSync } from '../git/exec.mts'
import { safeDeleteSync } from '../fs/safe.mts'

export function parseCodeqlBundle(value: unknown): CodeqlBundle {
  assertBundleObject(value)
  const binding = recordField(value, 'sourceBinding')
  const repository = recordField(value, 'repository')
  const run = recordField(value, 'run')
  const alert = recordField(value, 'alert')
  const modelInput = recordField(value, 'modelInput')
  const source = recordField(modelInput, 'source')
  const modelAlert = recordField(modelInput, 'alert')
  assertBundleKeys(
    binding,
    repository,
    run,
    alert,
    modelInput,
    source,
    modelAlert,
  )
  assertBundleFields(binding, repository, run, alert, source, modelAlert)
  assertBundleIdentity(binding, run, alert, source, modelAlert)
  return value as unknown as CodeqlBundle
}

function assertBundleObject(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (
    !isRecord(value) ||
    !sameKeys(value, [
      'schemaVersion',
      'repository',
      'run',
      'alert',
      'sourceBinding',
      'modelInput',
    ]) ||
    value['schemaVersion'] !== 1
  ) {
    throw new Error('CodeQL bundle has an invalid schema.')
  }
}

function recordField(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const field = value[key]
  if (!isRecord(field)) {
    throw new Error(`CodeQL bundle field is not an object: ${key}`)
  }
  return field
}

function assertBundleKeys(
  binding: Record<string, unknown>,
  repository: Record<string, unknown>,
  run: Record<string, unknown>,
  alert: Record<string, unknown>,
  modelInput: Record<string, unknown>,
  source: Record<string, unknown>,
  modelAlert: Record<string, unknown>,
): void {
  const valid =
    sameKeys(binding, [
      'schemaVersion',
      'baseCommit',
      'path',
      'gitBlobSha',
      'fileSha256',
      'fileBytes',
      'contextStartLine',
      'contextEndLine',
      'contextSha256',
    ]) &&
    sameKeys(repository, ['id', 'fullName', 'defaultBranch']) &&
    sameKeys(run, ['id', 'attempt']) &&
    sameOptionalKeys(
      alert,
      ['number', 'ruleId', 'path', 'startLine', 'endLine', 'message', 'ref'],
      'helpText',
    ) &&
    sameKeys(modelInput, ['alert', 'source']) &&
    sameKeys(source, ['content', 'sourceSha256', 'startLine']) &&
    sameOptionalKeys(modelAlert, ['message', 'path', 'ruleId'], 'helpText')
  if (!valid) {
    throw new Error('CodeQL bundle has an invalid nested schema.')
  }
}

function sameOptionalKeys(
  value: Record<string, unknown>,
  keys: string[],
  optionalKey: string,
): boolean {
  return sameKeys(
    value,
    value[optionalKey] === undefined ? keys : [...keys, optionalKey],
  )
}

function assertBundleFields(
  binding: Record<string, unknown>,
  repository: Record<string, unknown>,
  run: Record<string, unknown>,
  alert: Record<string, unknown>,
  source: Record<string, unknown>,
  modelAlert: Record<string, unknown>,
): void {
  assertBindingFields(binding)
  assertRepositoryFields(repository, run)
  assertAlertFields(alert)
  assertModelInputFields(source, modelAlert)
}

function assertBindingFields(binding: Record<string, unknown>): void {
  if (
    binding['schemaVersion'] !== 1 ||
    !isDigest(binding['baseCommit'], 40) ||
    typeof binding['path'] !== 'string' ||
    !isDigest(binding['gitBlobSha'], 40) ||
    !isDigest(binding['fileSha256'], 64) ||
    !Number.isSafeInteger(binding['fileBytes']) ||
    !Number.isSafeInteger(binding['contextStartLine']) ||
    !Number.isSafeInteger(binding['contextEndLine']) ||
    !isDigest(binding['contextSha256'], 64)
  ) {
    throw new Error('CodeQL bundle contains invalid source binding fields.')
  }
}

function assertRepositoryFields(
  repository: Record<string, unknown>,
  run: Record<string, unknown>,
): void {
  if (
    !Number.isSafeInteger(repository['id']) ||
    Number(repository['id']) < 1 ||
    typeof repository['fullName'] !== 'string' ||
    typeof repository['defaultBranch'] !== 'string' ||
    typeof run['id'] !== 'string' ||
    typeof run['attempt'] !== 'string'
  ) {
    throw new Error('CodeQL bundle contains invalid repository or run fields.')
  }
}

function assertAlertFields(alert: Record<string, unknown>): void {
  if (
    !Number.isSafeInteger(alert['number']) ||
    typeof alert['ruleId'] !== 'string' ||
    typeof alert['path'] !== 'string' ||
    !Number.isSafeInteger(alert['startLine']) ||
    !Number.isSafeInteger(alert['endLine']) ||
    typeof alert['message'] !== 'string' ||
    typeof alert['ref'] !== 'string'
  ) {
    throw new Error('CodeQL bundle contains invalid alert fields.')
  }
}

function assertModelInputFields(
  source: Record<string, unknown>,
  modelAlert: Record<string, unknown>,
): void {
  if (
    typeof source['content'] !== 'string' ||
    !isDigest(source['sourceSha256'], 64) ||
    !Number.isSafeInteger(source['startLine']) ||
    typeof modelAlert['message'] !== 'string' ||
    typeof modelAlert['path'] !== 'string' ||
    typeof modelAlert['ruleId'] !== 'string' ||
    (modelAlert['helpText'] !== undefined &&
      typeof modelAlert['helpText'] !== 'string')
  ) {
    throw new Error('CodeQL bundle contains invalid bound fields.')
  }
}

function isDigest(value: unknown, length: number): value is string {
  return (
    typeof value === 'string' &&
    new RegExp(`^[a-f0-9]{${length}}$`, 'u').test(value)
  )
}

function assertBundleIdentity(
  binding: Record<string, unknown>,
  run: Record<string, unknown>,
  alert: Record<string, unknown>,
  source: Record<string, unknown>,
  modelAlert: Record<string, unknown>,
): void {
  if (
    !sourcePathIsAllowed(binding['path'] as string) ||
    Number(alert['number']) < 1 ||
    Number(alert['startLine']) < 1 ||
    Number(alert['endLine']) < Number(alert['startLine']) ||
    Number(binding['fileBytes']) < 1 ||
    !/^\d+$/u.test(run['id'] as string) ||
    !/^\d+$/u.test(run['attempt'] as string) ||
    binding['path'] !== alert['path'] ||
    alert['path'] !== modelAlert['path'] ||
    alert['ruleId'] !== modelAlert['ruleId'] ||
    binding['contextStartLine'] !== source['startLine'] ||
    binding['contextSha256'] !== source['sourceSha256'] ||
    Number(binding['contextEndLine']) < Number(binding['contextStartLine']) ||
    Number(binding['contextEndLine']) -
      Number(binding['contextStartLine']) +
      1 >
      800
  ) {
    throw new Error('CodeQL bundle identity fields do not agree.')
  }
}

function parseProposal(value: unknown, sourceSha256: string): CodeqlProposal {
  return validateProposal(value, sourceSha256)
}

function applyEdits(
  source: Buffer,
  bundle: CodeqlBundle,
  proposal: CodeqlProposal,
): Buffer {
  if (proposal.status !== 'patch') {
    throw new Error('ODAI abstained; no CodeQL candidate can be built.')
  }
  const sourceText = source.toString('utf8')
  const newline = sourceText.includes('\r\n') ? '\r\n' : '\n'
  const lines = sourceText.replaceAll('\r\n', '\n').split(/\r?\n/)
  const contextStart = bundle.sourceBinding.contextStartLine
  const contextEnd = bundle.sourceBinding.contextEndLine
  let previousEnd = contextStart - 1
  for (const edit of proposal.edits) {
    if (
      edit.startLine < contextStart ||
      edit.endLine > contextEnd ||
      edit.startLine <= previousEnd ||
      edit.endLine > lines.length
    ) {
      throw new Error('ODAI edit range is outside its bound source context.')
    }
    previousEnd = edit.endLine
  }
  const reversedEdits = [...proposal.edits].toReversed()
  for (let index = 0; index < reversedEdits.length; index += 1) {
    const edit = reversedEdits[index]!
    lines.splice(
      edit.startLine - 1,
      edit.endLine - edit.startLine + 1,
      ...edit.replacement.split(/\r?\n/),
    )
  }
  const result = Buffer.from(lines.join(newline), 'utf8')
  if (result.equals(source)) {
    throw new Error('ODAI proposal does not change the bound source file.')
  }
  return result
}

export function candidateTreeDigest(
  repositoryRoot: string,
  baseCommit: string,
  filePath: string,
  candidate: Buffer,
): string {
  const treeEntry = gitText(repositoryRoot, [
    'ls-tree',
    baseCommit,
    '--',
    filePath,
  ]).trim()
  const mode = /^(?:100644|100755) blob [a-f0-9]{40}\t/u
    .exec(treeEntry)?.[0]
    ?.slice(0, 6)
  if (!mode) {
    throw new Error('CodeQL base source mode is not a regular Git file.')
  }
  const blobResult = gitSync(['hash-object', '-w', '--stdin'], {
    cwd: repositoryRoot,
    input: candidate,
    stdioString: false,
  })
  if (blobResult.status !== 0) {
    throw new Error('Git could not bind the candidate source blob.')
  }
  const blobSha = String(blobResult.stdout ?? '').trim()
  if (blobSha !== gitBlobSha(candidate)) {
    throw new Error('Candidate Git blob identity does not match its content.')
  }
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'codeql-tree-'))
  let indexPath = ''
  try {
    indexPath = path.join(temporaryRoot, 'index')
    const env = { ...process.env, GIT_INDEX_FILE: indexPath }
    for (const args of [
      ['read-tree', baseCommit],
      [
        'update-index',
        '--add',
        '--cacheinfo',
        `${mode},${blobSha},${filePath}`,
      ],
      ['write-tree'],
    ]) {
      const result = gitSync(args, {
        cwd: repositoryRoot,
        env,
        stdioString: false,
      })
      if (result.status !== 0) {
        throw new Error(`Git could not bind the candidate tree: ${args[0]}`)
      }
      if (args[0] === 'write-tree') {
        const treeSha = String(result.stdout ?? '').trim()
        if (!/^[a-f0-9]{40}$/u.test(treeSha)) {
          throw new Error('Git returned an invalid candidate tree identity.')
        }
        return sha256(treeSha)
      }
    }
  } finally {
    if (indexPath !== '') {
      safeDeleteSync(temporaryRoot)
    }
  }
  throw new Error('Git did not produce a candidate tree identity.')
}

export async function applyCodeqlProposal(
  repositoryRoot: string,
  config: {
    readonly bundleFile: string
    readonly proposalFile: string
    readonly output: string
  },
): Promise<CandidateBinding> {
  const opts = { __proto__: null, ...config } as typeof config
  assertCleanSource(repositoryRoot)
  const bundle = parseCodeqlBundle(await readJsonFile(opts.bundleFile))
  const baseSource = assertBundleSource(repositoryRoot, bundle)
  const modelContext = bundle.modelInput.source.content
  if (sha256(modelContext) !== bundle.sourceBinding.contextSha256) {
    throw new Error(
      'ODAI model input does not match the captured source context.',
    )
  }
  const proposalBytes = await readFile(opts.proposalFile)
  const proposal = parseProposal(
    JSON.parse(proposalBytes.toString('utf8')) as unknown,
    bundle.sourceBinding.contextSha256,
  )
  const filePath = await assertRegularSourceFile(
    repositoryRoot,
    bundle.alert.path,
  )
  const currentFile = await readFile(filePath)
  if (!currentFile.equals(baseSource)) {
    throw new Error('Workspace source differs from the captured Git blob.')
  }
  const candidate = applyEdits(baseSource, bundle, proposal)
  await writeFile(filePath, candidate)
  const status = gitBuffer(repositoryRoot, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ])
  const changed = status
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map(entry => ({
      __proto__: null,
      status: entry.slice(0, 2),
      path: entry.slice(3),
    }))
  if (
    changed.length !== 1 ||
    changed[0]?.path !== bundle.alert.path ||
    changed[0]?.status !== ' M'
  ) {
    throw new Error(
      'CodeQL candidate changed files outside its single bound source path.',
    )
  }
  const candidateFileSha256 = sha256(candidate)
  const candidateTreeSha256 = candidateTreeDigest(
    repositoryRoot,
    bundle.sourceBinding.baseCommit,
    bundle.alert.path,
    candidate,
  )
  const binding: CandidateBinding = {
    __proto__: null,
    schemaVersion: 1,
    baseCommit: bundle.sourceBinding.baseCommit,
    path: bundle.alert.path,
    baseBlobSha: gitBlobSha(baseSource),
    candidateFileSha256,
    candidateTreeSha256,
    proposalSha256: sha256(proposalBytes),
    contextSha256: bundle.sourceBinding.contextSha256,
  }
  await writeJsonFile(opts.output, binding)
  return binding
}
