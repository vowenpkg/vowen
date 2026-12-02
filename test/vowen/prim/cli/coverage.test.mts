import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { runCli } from '../../../../packages/prim/src/cli.mts'
import {
  applyCodemod,
  rewriteFile,
} from '../../../../packages/prim/src/codemod.mts'
import { getAmbiguousCase } from '../../../../packages/prim/src/ambiguous-methods.mts'
import { MANIFEST } from '../../../../packages/prim/src/describe.mts'
import { guessReceiverType } from '../../../../packages/prim/src/globals.mts'
import { renderDescribe } from '../../../../packages/prim/src/metadata.mts'
import {
  HELP_REQUESTED,
  parseArgs,
} from '../../../../packages/prim/src/options.mts'
import { errorMessage } from '../../../../packages/prim/src/runtime.mts'
import { parseExports } from '../../../../packages/prim/src/surface.mts'
import {
  primordialTransform,
  transformPrimordials,
} from '../../../../packages/prim/src/transform.mts'

class ExitSignal extends Error {
  code: number
  constructor(code: number) {
    super(`exit(${code})`)
    this.code = code
  }
}

async function captureCli(argv: string[]) {
  let stdout = ''
  let stderr = ''
  let exitCode: number | undefined
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  const origExit = process.exit.bind(process)
  const prevExitCode = process.exitCode
  process.exitCode = undefined

  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk)
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk)
    return true
  }) as typeof process.stderr.write
  process.exit = ((code = 0) => {
    exitCode = code
    throw new ExitSignal(code)
  }) as typeof process.exit

  try {
    await runCli(argv)
  } catch (error) {
    if (!(error instanceof ExitSignal)) {
      throw error
    }
  } finally {
    const resultingExitCode = process.exitCode
    process.stdout.write = origOut
    process.stderr.write = origErr
    process.exit = origExit
    process.exitCode = prevExitCode
    if (exitCode === undefined && typeof resultingExitCode === 'number') {
      exitCode = resultingExitCode
    }
  }
  return { stdout, stderr, exitCode: exitCode ?? 0 }
}

function makeDir(t: test.TestContext, prefix: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function writeRel(root: string, rel: string, content: string) {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content)
  return abs
}

test('runCli covers help, describe, and error validation paths in-process', async t => {
  const root = makeDir(t, 'vowen-prim-cli-help-')

  for (const args of [[], ['help'], ['--help'], ['-h']]) {
    const res = await captureCli(args)
    assert.equal(res.exitCode, 0)
    assert.match(res.stdout, /^prim — audit & migrate/)
  }

  const descText = await captureCli(['--describe'])
  assert.equal(descText.exitCode, 0)
  assert.equal(descText.stdout.trim(), MANIFEST.description)

  for (const args of [['--json'], ['--describe', '--json']]) {
    const res = await captureCli(args)
    assert.equal(res.exitCode, 0)
    const parsed = JSON.parse(res.stdout)
    assert.equal(parsed.describe, MANIFEST.description)
    assert.match(parsed.help, /^prim —/)
  }

  const targetHelp = await captureCli(['--target', root])
  assert.equal(targetHelp.exitCode, 0)
  assert.match(targetHelp.stdout, /^prim — audit & migrate/)

  const targetHelpJson = await captureCli(['--target', root, '--json'])
  assert.equal(targetHelpJson.exitCode, 0)
  assert.equal(JSON.parse(targetHelpJson.stdout).describe, MANIFEST.description)

  assert.equal(parseArgs({ args: ['--help'] }), HELP_REQUESTED)
  assert.throws(
    () => parseArgs({ args: ['audit', '--bogus'] }),
    /Invalid primordial command or options/,
  )
  assert.equal(
    JSON.parse(renderDescribe(MANIFEST, 'json')).description,
    MANIFEST.description,
  )
  assert.equal(errorMessage(new Error('boom')), 'boom')
  assert.equal(errorMessage('plain'), 'plain')

  const unknown = await captureCli(['bogus'])
  assert.equal(unknown.exitCode, 1)
  assert.match(unknown.stderr, /unknown command: bogus/)

  const badOpt = await captureCli(['audit', '--bogus'])
  assert.equal(badOpt.exitCode, 1)
  assert.match(badOpt.stderr, /Invalid primordial command or options/)

  const missingTarget = await captureCli([
    'audit',
    '--target',
    path.join(root, 'absent'),
  ])
  assert.equal(missingTarget.exitCode, 1)
  assert.match(missingTarget.stderr, /target not found/)

  const missingDir = await captureCli(['audit', '--target', root])
  assert.equal(missingDir.exitCode, 1)
  assert.match(missingDir.stderr, /`dist\/` not found/)

  writeRel(root, 'dist/a.mjs', 'Object.keys({})\n')
  const missingSurface = await captureCli([
    'audit',
    '--target',
    root,
    '--surface',
    'absent.mjs',
  ])
  assert.equal(missingSurface.exitCode, 1)
  assert.match(missingSurface.stderr, /absent\.mjs/)
})

test('runCli executes audit, lint, and mod commands directly against source modules', async t => {
  const root = makeDir(t, 'vowen-prim-cli-exec-')
  const surface = writeRel(
    root,
    'surface.mjs',
    'export const ObjectKeys = Object.keys\n',
  )
  writeRel(
    root,
    'dist/entry.mjs',
    [
      'const ObjectKeys = Object.keys',
      'Object.keys({ a: 1 })',
      'Math.ceil(1.2)',
    ].join('; '),
  )
  writeRel(root, 'dist/broken.mjs', 'export const =')
  writeRel(root, 'dist/broken.mts', 'const x: =')

  const auditHuman = await captureCli([
    'audit',
    '--target',
    root,
    '--surface',
    surface,
  ])
  assert.equal(auditHuman.exitCode, 0)
  assert.match(auditHuman.stderr, /2 file\(s\) skipped/)
  assert.match(auditHuman.stderr, /parse-failed \(1\)/)
  assert.match(auditHuman.stderr, /ts-strip-failed \(1\)/)

  const auditCov = await captureCli([
    'audit',
    '--target',
    root,
    '--surface',
    surface,
    '--coverage',
    '--json',
  ])
  assert.equal(auditCov.exitCode, 0)
  assert.equal(JSON.parse(auditCov.stdout).mode, 'coverage')

  const auditGaps = await captureCli([
    'audit',
    '--target',
    root,
    '--surface',
    surface,
    '--gaps',
    '--json',
  ])
  assert.equal(auditGaps.exitCode, 0)
  assert.equal(JSON.parse(auditGaps.stdout).mode, 'gaps')

  writeRel(
    root,
    'src/lint-bad.mjs',
    'const { Array } = primordials\nconst { Set } = customSource\n',
  )
  const lintDefault = await captureCli(['lint', '--target', root, '--json'])
  assert.equal(lintDefault.exitCode, 1)
  assert.deepEqual(
    JSON.parse(lintDefault.stdout).findings.map(
      (f: { name: string }) => f.name,
    ),
    ['Array'],
  )

  const lintCustom = await captureCli([
    'lint',
    '--target',
    root,
    '--primordials-source',
    'customSource',
    '--json',
  ])
  assert.equal(lintCustom.exitCode, 1)
  assert.deepEqual(
    JSON.parse(lintCustom.stdout).findings.map((f: { name: string }) => f.name),
    ['Set'],
  )

  writeRel(
    root,
    'src/lint-bad.mjs',
    'const { Array: ArrayCtor } = primordials\n',
  )
  const lintClean = await captureCli(['lint', '--target', root])
  assert.equal(lintClean.exitCode, 0)

  // Single-file local primordials mod (nested + same-dir)
  const singleRoot = makeDir(t, 'vowen-prim-cli-single-')
  const singleSurface = writeRel(
    singleRoot,
    'src/primordials.mjs',
    'export const ObjectKeys = Object.keys\n',
  )
  writeRel(
    singleRoot,
    'src/same.mjs',
    'export const a = Object.keys({ k: 1 })\n',
  )
  writeRel(
    singleRoot,
    'src/nested/deep.mjs',
    'export const b = Object.keys({ k: 2 })\n',
  )
  const modSingle = await captureCli([
    'mod',
    '--target',
    singleRoot,
    '--surface',
    singleSurface,
    '--apply',
    '--json',
  ])
  assert.equal(modSingle.exitCode, 0)
  assert.equal(JSON.parse(modSingle.stdout).applied, true)
  assert.match(
    readFileSync(path.join(singleRoot, 'src/same.mjs'), 'utf8'),
    /\.\/primordials\.mjs/,
  )
  assert.match(
    readFileSync(path.join(singleRoot, 'src/nested/deep.mjs'), 'utf8'),
    /\.\.\/primordials\.mjs/,
  )

  // Split-dir local primordials mod (nested + same-dir)
  const splitRoot = makeDir(t, 'vowen-prim-cli-split-')
  const splitLeaf = writeRel(
    splitRoot,
    'src/primordials/object.mjs',
    'export const ObjectKeys = Object.keys\n',
  )
  writeRel(
    splitRoot,
    'src/same.mjs',
    'export const a = Object.keys({ k: 1 })\n',
  )
  writeRel(
    splitRoot,
    'src/nested/deep.mjs',
    'export const b = Object.keys({ k: 2 })\n',
  )
  const modSplit = await captureCli([
    'mod',
    '--target',
    splitRoot,
    '--surface',
    splitLeaf,
    '--apply',
    '--json',
  ])
  assert.equal(modSplit.exitCode, 0)
  assert.equal(JSON.parse(modSplit.stdout).applied, true)
  assert.match(
    readFileSync(path.join(splitRoot, 'src/same.mjs'), 'utf8'),
    /\.\/primordials\/object\.mjs/,
  )
  assert.match(
    readFileSync(path.join(splitRoot, 'src/nested/deep.mjs'), 'utf8'),
    /\.\.\/primordials\/object\.mjs/,
  )
})

test('codemod two-phase apply, single-file apply, transform adapter, surface parsing, and helpers', async t => {
  const root = makeDir(t, 'vowen-prim-extra-')
  const surfaceDir = path.join(root, 'primordials')
  const leafFile = writeRel(
    root,
    'primordials/object.mts',
    [
      'const primordials: Record<string, unknown> = {}',
      'primordials.ObjectAssign = Object.assign',
      'export const ObjectKeys = Object.keys',
      'export const NullableHelper: ((x: object) => string[]) | undefined = Object.keys',
    ].join('\n'),
  )
  const parsed = parseExports(leafFile)
  assert.ok(parsed.exports.has('ObjectAssign'))
  assert.ok(parsed.exports.has('ObjectKeys'))
  assert.ok(parsed.nullable.has('NullableHelper'))

  // Valid two-phase applyCodemod writes validated plans
  const scanDir = path.join(root, 'src')
  const entry = writeRel(
    root,
    'src/valid.mjs',
    'export const out = Object.keys({ ok: 1 })\n',
  )
  const twoPhase = await applyCodemod({
    aiDisambiguate: false,
    apply: true,
    exported: new Set(['ObjectKeys']),
    includeGuessed: false,
    nullable: new Set(),
    scanDir,
    targetRoot: root,
    validate: true,
  })
  assert.equal(Boolean(twoPhase.validationFailed), false)
  assert.equal(twoPhase.files[0]?.rewrites, 1)
  assert.match(readFileSync(entry, 'utf8'), /ObjectKeys/)

  // Direct rewriteFile with apply: true
  const singleFile = writeRel(
    root,
    'src/direct.mjs',
    'export const out = Object.keys({ direct: 1 })\n',
  )
  const directRes = await rewriteFile({
    absPath: singleFile,
    aiDisambiguate: false,
    apply: true,
    exported: new Set(['ObjectKeys']),
    importStyle: { kind: 'esm', specifier: () => './prim.mjs' },
    includeGuessed: false,
    nullable: new Set(),
    relPath: 'src/direct.mjs',
    targetRoot: root,
  })
  assert.equal(directRes.rewrites, 1)
  assert.match(readFileSync(singleFile, 'utf8'), /ObjectKeys/)

  // transform.mts validation + primordialTransform adapter
  await assert.rejects(
    transformPrimordials('Object.keys({})', path.join(root, 'a.mjs'), {
      include: () => true,
      surface: '',
    }),
    /copied local surface path/,
  )
  const adapter = primordialTransform({
    include: id => id.endsWith('included.mjs'),
    surface: surfaceDir,
  })
  assert.equal(adapter.name, 'vowen-primordials')
  assert.equal(
    await adapter.transform('Object.keys({})', path.join(root, 'ignored.mjs')),
    null,
  )
  const transformed = await adapter.transform(
    'export const keys = Object.keys({ x: 1 })\n',
    path.join(root, 'included.mjs'),
  )
  assert.ok(transformed)
  assert.equal(transformed.map, null)
  assert.match(transformed.code, /ObjectKeys/)

  // collect-rewrites ambiguous guessed skip when includeGuessed is false
  const ambigFile = writeRel(
    root,
    'src/ambig.mjs',
    'export const ok = re.test("abc")\n',
  )
  const ambigRes = await rewriteFile({
    absPath: ambigFile,
    aiDisambiguate: false,
    apply: false,
    exported: new Set(['RegExpPrototypeTest']),
    importStyle: { kind: 'esm', specifier: () => './prim.mjs' },
    includeGuessed: false,
    nullable: new Set(),
    relPath: 'src/ambig.mjs',
    targetRoot: root,
  })
  assert.equal(ambigRes.skipped, 1)

  // ambiguous-methods + globals coverage
  const testCase = getAmbiguousCase('test')
  assert.ok(testCase?.candidates.includes('RegExp'))
  assert.equal(guessReceiverType('count'), 'Number')
  assert.equal(guessReceiverType('created'), 'Date')
})
