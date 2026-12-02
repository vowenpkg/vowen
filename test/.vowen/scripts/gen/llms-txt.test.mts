import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as LlmsTxtModule from '../../../../.vowen/scripts/gen/llms-txt.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gen/llms-txt.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_DOCS_ARTIFACT_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/lib/api-docs/docs-artifact.mts',
      import.meta.url,
    ),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-llms-txt-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const docsArtifactMockPath = path.join(harnessDir, 'docs-artifact-mock.mts')
writeFileSync(
  docsArtifactMockPath,
  `import { runDocsArtifact as realRunDocsArtifact } from ${JSON.stringify(REAL_DOCS_ARTIFACT_URL)}
export * from ${JSON.stringify(REAL_DOCS_ARTIFACT_URL)}
let testRepoRoot = undefined
export function __setTestRepoRoot(dir) {
  testRepoRoot = dir
}
export async function runDocsArtifact(spec, options) {
  return realRunDocsArtifact(spec, {
    ...options,
    onWrite: async () => {},
    repoRoot: testRepoRoot,
  })
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL === SCRIPT_URL &&
      specifier === '../lib/api-docs/docs-artifact.mts'
    ) {
      return {
        shortCircuit: true,
        url: pathToFileURL(docsArtifactMockPath).href,
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const docsArtifactMock = (await import(
  pathToFileURL(docsArtifactMockPath).href
)) as {
  __setTestRepoRoot: (dir: string | undefined) => void
}

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode
let llmsTxtMod: typeof LlmsTxtModule
let describeStdout = ''
{
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      describeStdout += String(chunk)
      return true
    },
  )
  process.argv = [process.execPath, SCRIPT_PATH, '--describe']
  try {
    llmsTxtMod = await import(SCRIPT_URL)
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const {
  LLMS_TXT_SPEC,
  main,
  MAKE_LLMS_TXT_COMMAND,
  renderLlmsTxtIndex,
  renderLlmsTxtLead,
} = llmsTxtMod

function makeTempRepo(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-llms-txt-test-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setupSamplePackage(repoRoot: string): void {
  mkdirSync(path.join(repoRoot, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ docs: { llmsTxt: true } }),
    'utf8',
  )
  mkdirSync(path.join(repoRoot, 'src', 'ai'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, 'src', 'index.ts'),
    '/**\n * @file Main package entry.\n * @warning Handle with care.\n */\nexport const root = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'src', 'ai', 'client.ts'),
    '/**\n * @file AI client helpers.\n * @warning Handle with care.\n */\nexport const client = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({
      description: 'Sample package description.',
      exports: {
        '.': { default: './dist/index.js', types: './dist/index.d.ts' },
        './ai/client': {
          default: './dist/ai/client.js',
          types: './dist/ai/client.d.ts',
        },
      },
      name: '@vowen/sample',
    }),
    'utf8',
  )
}

test('entrypoint runs runMain on --describe when loaded as main module', () => {
  assert.match(describeStdout, /generate the root llms\.txt/u)
})

test('renderLlmsTxtLead formats lead with and without description', () => {
  assert.equal(
    renderLlmsTxtLead({
      groups: new Map(),
      packageDescription: 'My tools.',
      packageName: '@vowen/demo',
      rows: [
        {
          sourceFile: 'src/index.ts',
          subpath: '.',
          summary: '',
          typesPath: 'dist/index.d.ts',
          warning: '',
        },
      ],
    }),
    '> My tools. 1 subpath exports, grouped by namespace.',
  )
  assert.equal(
    renderLlmsTxtLead({
      groups: new Map(),
      packageDescription: '',
      packageName: '@vowen/demo',
      rows: [],
    }),
    '> 0 subpath exports, grouped by namespace.',
  )
})

test('renderLlmsTxtIndex renders grouped links, summaries, warnings, and empty-row fallback', () => {
  const rows = [
    {
      sourceFile: 'src/ai/http.ts',
      subpath: 'ai/http',
      summary: 'HTTP helpers.',
      typesPath: 'dist/ai/http.d.ts',
      warning: 'Do not use in untrusted contexts.',
    },
    {
      sourceFile: 'src/index.ts',
      subpath: '.',
      summary: '',
      typesPath: 'dist/index.d.ts',
      warning: '',
    },
  ]
  const groups = new Map([
    ['ai/', [rows[0]!]],
    ['Top-level', [rows[1]!]],
  ])
  const rendered = renderLlmsTxtIndex({
    groups,
    packageDescription: 'Core helpers',
    packageName: '@vowen/demo',
    rows,
  })

  assert.match(rendered, /^# @vowen\/demo/u)
  assert.match(rendered, /import '@vowen\/demo\/ai\/http'/u)
  assert.match(
    rendered,
    /- \[@vowen\/demo\/ai\/http\]\(dist\/ai\/http\.d\.ts\): HTTP helpers\./u,
  )
  assert.match(rendered, / {2}- WARNING: Do not use in untrusted contexts\./u)
  assert.match(rendered, /- \[@vowen\/demo\/\.\]\(dist\/index\.d\.ts\)$/mu)

  const emptyRendered = renderLlmsTxtIndex({
    groups: new Map(),
    packageDescription: '',
    packageName: '@vowen/empty',
    rows: [],
  })
  assert.match(emptyRendered, /import '@vowen\/empty\/'/u)

  assert.equal(MAKE_LLMS_TXT_COMMAND, 'node .vowen/scripts/gen/llms-txt.mts')
  assert.equal(LLMS_TXT_SPEC.key, 'llmsTxt')
  assert.equal(LLMS_TXT_SPEC.relPath, 'llms.txt')
})

test('main handles disabled, write, quiet, --check current, and --check stale outcomes', async t => {
  const repoRoot = makeTempRepo(t)
  docsArtifactMock.__setTestRepoRoot(repoRoot)

  const infos: string[] = []
  const errors: string[] = []
  const outMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      infos.push(String(chunk))
      return true
    },
  )
  const errMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      errors.push(String(chunk))
      return true
    },
  )
  const origArgv = [...process.argv]
  t.after(() => {
    outMock.mock.restore()
    errMock.mock.restore()
    process.argv = origArgv
    docsArtifactMock.__setTestRepoRoot(undefined)
  })

  process.argv = [process.execPath, SCRIPT_PATH]
  assert.equal(await main(), 0)
  assert.match(infos.join(''), /skipped: set docs\.llmsTxt/u)

  setupSamplePackage(repoRoot)
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  assert.equal(await main(), 1)
  assert.match(errors.join(''), /llms\.txt is missing/u)

  infos.length = 0
  process.argv = [process.execPath, SCRIPT_PATH, '--quiet']
  assert.equal(await main(), 0)
  assert.equal(infos.length, 0)
  const written = readFileSync(path.join(repoRoot, 'llms.txt'), 'utf8')
  assert.match(written, /@vowen\/sample\/ai\/client/u)
  assert.match(written, /WARNING: Handle with care\./u)

  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  assert.equal(await main(), 0)
  assert.match(infos.join(''), /llms\.txt is current/u)
})

test('CLI child process executes entrypoint against isolated temp repo via registerHooks', t => {
  const repoRoot = makeTempRepo(t)
  setupSamplePackage(repoRoot)

  const preloadPath = path.join(repoRoot, 'preload.mjs')
  const wrapperPath = path.join(repoRoot, 'docs-artifact-wrapper.mjs')
  writeFileSync(
    wrapperPath,
    `import { runDocsArtifact as realRunDocsArtifact } from ${JSON.stringify(REAL_DOCS_ARTIFACT_URL)}
export * from ${JSON.stringify(REAL_DOCS_ARTIFACT_URL)}
export async function runDocsArtifact(spec, options) {
  return realRunDocsArtifact(spec, {
    ...options,
    onWrite: async () => {},
    repoRoot: ${JSON.stringify(repoRoot)},
  })
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(SCRIPT_URL)} && specifier === '../lib/api-docs/docs-artifact.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(wrapperPath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const missingCheck = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(missingCheck.status, 1)
  assert.match(missingCheck.stderr, /llms\.txt is missing/u)

  const writeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(writeRes.status, 0, writeRes.stderr)
  assert.match(writeRes.stdout, /wrote llms\.txt/u)
})
