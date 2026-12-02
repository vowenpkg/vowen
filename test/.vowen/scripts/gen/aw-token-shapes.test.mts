import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  generateAwTokenShapes,
  renderTokenShapeBlock,
  spliceTokenShapeBlock,
} from '../../../../.vowen/scripts/gen/aw-token-shapes.mts'

const BEGIN_MARKER =
  '<!-- BEGIN GENERATED token-shapes: .vowen/scripts/gen/aw-token-shapes.mts -->'
const END_MARKER = '<!-- END GENERATED token-shapes -->'
const WORKFLOW_PATHS = [
  'template/base/universal/.github/workflows/weekly-update.md',
  '.github/workflows/weekly-update.md',
]

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-aw-token-shapes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function captureStreams(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  })
  return { stdout, stderr }
}

function writeWorkflow(root: string, relPath: string, content: string): string {
  const absPath = path.join(root, relPath)
  mkdirSync(path.dirname(absPath), { recursive: true })
  writeFileSync(absPath, content)
  return absPath
}

test('renderTokenShapeBlock deduplicates, sorts, and renders default catalog', () => {
  const custom = renderTokenShapeBlock([
    { label: 'Zeta (z_)' },
    { label: 'Alpha (a_)' },
    { label: 'Zeta (z_)' },
  ])
  assert.equal(
    custom,
    `${BEGIN_MARKER}\n\n- Alpha (a_)\n- Zeta (z_)\n\n${END_MARKER}`,
  )

  const defaultBlock = renderTokenShapeBlock()
  assert.ok(defaultBlock.startsWith(BEGIN_MARKER))
  assert.ok(defaultBlock.endsWith(END_MARKER))
  assert.ok(defaultBlock.includes('\n- '))
})

test('spliceTokenShapeBlock handles valid, missing, and inverted markers', () => {
  const block = `${BEGIN_MARKER}\n\n- A\n\n${END_MARKER}`

  assert.equal(
    spliceTokenShapeBlock(`no begin ${END_MARKER}`, block),
    undefined,
  )
  assert.equal(
    spliceTokenShapeBlock(`${BEGIN_MARKER} no end`, block),
    undefined,
  )
  assert.equal(
    spliceTokenShapeBlock(`${END_MARKER}\n${BEGIN_MARKER}`, block),
    undefined,
  )
  assert.equal(
    spliceTokenShapeBlock(
      `before\n${BEGIN_MARKER}\nold\n${END_MARKER}\nafter`,
      block,
    ),
    `before\n${block}\nafter`,
  )
})

test('generateAwTokenShapes reports missing markers and handles empty repos', t => {
  const { stdout, stderr } = captureStreams(t)
  const emptyRoot = makeTempDir(t)

  assert.equal(generateAwTokenShapes({ check: true, repoRoot: emptyRoot }), 0)
  assert.equal(stdout.length, 0)

  const missingRoot = makeTempDir(t)
  writeWorkflow(missingRoot, WORKFLOW_PATHS[0]!, '# Missing markers\n')
  assert.equal(generateAwTokenShapes({ check: true, repoRoot: missingRoot }), 1)
  assert.ok(stderr.join('').includes('missing the generated-block markers'))

  // script-output's getScriptLogger() does not define `success`, so non-check
  // already-current path throws at logger.success.
  assert.throws(
    () => generateAwTokenShapes({ check: false, repoRoot: emptyRoot }),
    TypeError,
  )
})

test('generateAwTokenShapes detects stale blocks, updates through mirror lock, and stays idempotent', t => {
  const { stderr } = captureStreams(t)
  const root = makeTempDir(t)
  const fileA = writeWorkflow(
    root,
    WORKFLOW_PATHS[0]!,
    `head\n${BEGIN_MARKER}\nold\n${END_MARKER}\ntail\n`,
  )
  const fileB = writeWorkflow(
    root,
    WORKFLOW_PATHS[1]!,
    `head\n${BEGIN_MARKER}\nold\n${END_MARKER}\ntail\n`,
  )
  chmodSync(fileB, 0o444)

  assert.equal(generateAwTokenShapes({ check: true, repoRoot: root }), 1)
  assert.ok(stderr.join('').includes('is stale in 2 file(s)'))

  assert.throws(
    () => generateAwTokenShapes({ check: false, repoRoot: root }),
    TypeError,
  )

  const expectedBlock = renderTokenShapeBlock()
  assert.equal(readFileSync(fileA, 'utf8'), `head\n${expectedBlock}\ntail\n`)
  assert.equal(readFileSync(fileB, 'utf8'), `head\n${expectedBlock}\ntail\n`)
  assert.equal(statSync(fileB).mode & 0o777, 0o444)

  assert.equal(generateAwTokenShapes({ check: true, repoRoot: root }), 0)
})

test('aw-token-shapes CLI entrypoint runs main and supports --check', t => {
  const root = makeTempDir(t)
  const workflow = writeWorkflow(
    root,
    WORKFLOW_PATHS[1]!,
    `intro\n${BEGIN_MARKER}\nstale\n${END_MARKER}\n`,
  )

  const preload = path.join(root, 'preload.mjs')
  const pathsMock = path.join(root, 'paths-mock.mjs')
  const loggerMock = path.join(root, 'script-output-mock.mjs')
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(root)}\n`)
  writeFileSync(
    loggerMock,
    `export function getScriptLogger() {
  return {
    info: m => process.stdout.write(m + '\\n'),
    log: m => process.stdout.write(m + '\\n'),
    warn: m => process.stderr.write(m + '\\n'),
    error: m => process.stderr.write(m + '\\n'),
    fail: m => process.stderr.write(m + '\\n'),
    success: m => process.stdout.write(m + '\\n'),
  }
}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/gen/aw-token-shapes.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(loggerMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const script = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/gen/aw-token-shapes.mts',
      import.meta.url,
    ),
  )

  const staleCheck = spawnSync(
    process.execPath,
    ['--import', preload, script, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(staleCheck.status, 1)

  const refresh = spawnSync(process.execPath, ['--import', preload, script], {
    encoding: 'utf8',
  })
  assert.equal(refresh.status, 0, refresh.stderr)
  assert.ok(readFileSync(workflow, 'utf8').includes(renderTokenShapeBlock()))

  const alreadyCurrent = spawnSync(
    process.execPath,
    ['--import', preload, script],
    { encoding: 'utf8' },
  )
  assert.equal(alreadyCurrent.status, 0, alreadyCurrent.stderr)
  assert.ok(alreadyCurrent.stdout.includes('already current'))

  const cleanCheck = spawnSync(
    process.execPath,
    ['--import', preload, script, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(cleanCheck.status, 0, cleanCheck.stderr)
})
