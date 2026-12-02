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

import type * as ApiMdModule from '../../../../.vowen/scripts/gen/api-md.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gen/api-md.mts', import.meta.url),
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
  mkdtempSync(path.join(os.tmpdir(), 'vowen-api-md-harness-')),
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
let apiMdMod: typeof ApiMdModule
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
    apiMdMod = await import(SCRIPT_URL)
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const {
  API_MD_SPEC,
  main,
  MAKE_API_MD_COMMAND,
  renderApiMarkdown,
  toApiGroupAnchor,
} = apiMdMod

function makeTempRepo(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-api-md-test-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setupSamplePackage(repoRoot: string): void {
  mkdirSync(path.join(repoRoot, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ docs: { apiMd: true } }),
    'utf8',
  )
  mkdirSync(path.join(repoRoot, 'src', 'ai'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, 'src', 'index.ts'),
    '/**\n * @file Main package entry.\n */\nexport const root = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'src', 'ai', 'client.ts'),
    'export const client = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({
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
  assert.match(describeStdout, /generate docs\/api\.md/u)
})

test('toApiGroupAnchor slugifies group keys to GitHub heading anchors', () => {
  assert.equal(toApiGroupAnchor('ai/'), 'ai')
  assert.equal(toApiGroupAnchor('Top-level'), 'top-level')
  assert.equal(toApiGroupAnchor('---foo/bar_baz!---'), 'foo-bar-baz')
})

test('renderApiMarkdown renders grouped tables, jump links, and missing summary fallback', () => {
  const groups = new Map([
    [
      'ai/',
      [
        {
          sourceFile: 'src/ai/http.ts',
          subpath: 'ai/http',
          summary: 'HTTP helpers.',
          typesPath: 'dist/ai/http.d.ts',
          warning: '',
        },
      ],
    ],
    [
      'Top-level',
      [
        {
          sourceFile: 'src/index.ts',
          subpath: '.',
          summary: '',
          typesPath: 'dist/index.d.ts',
          warning: '',
        },
      ],
    ],
  ])
  const markdown = renderApiMarkdown({
    groups,
    packageDescription: 'desc',
    packageName: '@vowen/demo',
    rows: [],
  })

  assert.match(
    markdown,
    /Every subpath exported by \*\*@vowen\/demo\*\*, grouped by namespace\./u,
  )
  assert.match(markdown, new RegExp(MAKE_API_MD_COMMAND, 'u'))
  assert.match(
    markdown,
    /\*\*Jump to:\*\* \[Top-level\]\(#top-level\) · \[ai\/\]\(#ai\)/u,
  )
  assert.match(
    markdown,
    /\| \[`@vowen\/demo\/\.`\]\(\.\.\/src\/index\.ts\) \| _\(no description\)_ \|/u,
  )
  assert.match(
    markdown,
    /\| \[`@vowen\/demo\/ai\/http`\]\(\.\.\/src\/ai\/http\.ts\) \| HTTP helpers\. \|/u,
  )
  assert.equal(API_MD_SPEC.key, 'apiMd')
  assert.equal(API_MD_SPEC.relPath, 'docs/api.md')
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

  // Disabled repo -> prints skip message and returns 0.
  process.argv = [process.execPath, SCRIPT_PATH]
  assert.equal(await main(), 0)
  assert.match(infos.join(''), /skipped: set docs\.apiMd/u)

  // Enable and add package exports -> --check before write is stale (returns 1).
  setupSamplePackage(repoRoot)
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  assert.equal(await main(), 1)
  assert.match(errors.join(''), /docs\/api\.md is missing/u)

  // Write with --quiet -> returns 0 and emits no stdout.
  infos.length = 0
  process.argv = [process.execPath, SCRIPT_PATH, '--quiet']
  assert.equal(await main(), 0)
  assert.equal(infos.length, 0)
  const written = readFileSync(path.join(repoRoot, 'docs', 'api.md'), 'utf8')
  assert.match(written, /@vowen\/sample\/ai\/client/u)

  // --check after write -> current (returns 0).
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  assert.equal(await main(), 0)
  assert.match(infos.join(''), /docs\/api\.md is current/u)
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
  assert.match(missingCheck.stderr, /docs\/api\.md is missing/u)

  const writeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(writeRes.status, 0, writeRes.stderr)
  assert.match(writeRes.stdout, /wrote docs\/api\.md/u)
})
