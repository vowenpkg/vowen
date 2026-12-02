import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  findExistingBySlug,
  handoffBasename,
  handoffTemplate,
  parseHandoffArgs,
  reportsDir,
  todayStamp,
  toHandoffSlug,
} from '../../../.vowen/scripts/write-handoff.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/write-handoff.mts', import.meta.url),
)

test('reportsDir resolves .claude/reports beneath repoRoot', () => {
  assert.equal(
    reportsDir(path.join('/tmp', 'example-repo')),
    path.join('/tmp', 'example-repo', '.claude', 'reports'),
  )
})

test('toHandoffSlug normalizes raw strings, empty inputs, and handoff suffixes', () => {
  assert.equal(toHandoffSlug('My Feature!'), 'my-feature-handoff')
  assert.equal(toHandoffSlug('---Auth  v2---'), 'auth-v2-handoff')
  assert.equal(toHandoffSlug(''), 'session-handoff')
  assert.equal(toHandoffSlug('!!!'), 'session-handoff')
  assert.equal(toHandoffSlug('deploy-handoff'), 'deploy-handoff')
  assert.equal(toHandoffSlug('handoff'), 'handoff')
})

test('todayStamp and handoffBasename format local dates with zero-padding', () => {
  const jan5 = new Date(2026, 0, 5, 12, 30, 0)
  assert.equal(todayStamp(jan5), '2026-01-05')
  assert.equal(
    handoffBasename('alpha-handoff', jan5),
    '2026-01-05-alpha-handoff.md',
  )

  const nov28 = new Date(2026, 10, 28, 9, 0, 0)
  assert.equal(todayStamp(nov28), '2026-11-28')
  assert.equal(
    handoffBasename('beta-handoff', nov28),
    '2026-11-28-beta-handoff.md',
  )
})

test('findExistingBySlug finds matching markdown reports and handles missing dirs', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-handoff-find-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  assert.equal(findExistingBySlug(tmpdir, 'alpha-handoff'), undefined)

  const dir = reportsDir(tmpdir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'notes.txt'), 'not markdown')
  writeFileSync(path.join(dir, '2026-01-02-other-handoff.md'), '# Other\n')
  assert.equal(findExistingBySlug(tmpdir, 'alpha-handoff'), undefined)

  const matchPath = path.join(dir, '2026-01-03-alpha-handoff.md')
  writeFileSync(matchPath, '# Alpha\n')
  assert.equal(findExistingBySlug(tmpdir, 'alpha-handoff'), matchPath)
})

test('handoffTemplate renders title, stamp, and expected sections', () => {
  const rendered = handoffTemplate('Release Readiness', '2026-11-28')
  assert.match(rendered, /^# Release Readiness\n\nWritten 2026-11-28\./)
  assert.match(rendered, /## Short version/)
  assert.match(rendered, /## What is already done/)
  assert.match(rendered, /## What is left/)
  assert.match(rendered, /## Mechanics that will bite/)
  assert.match(rendered, /## Verification/)
  assert.match(rendered, /## Also open/)
})

test('parseHandoffArgs parses flags, title, and first positional slug', () => {
  assert.deepEqual(parseHandoffArgs([]), {
    force: false,
    pathOnly: false,
    slug: undefined,
    title: undefined,
  })
  assert.deepEqual(
    parseHandoffArgs([
      '--unknown',
      'first-slug',
      'ignored-second',
      '--new',
      '--path-only',
      '--title',
      'Custom Handoff',
    ]),
    {
      force: true,
      pathOnly: true,
      slug: 'first-slug',
      title: 'Custom Handoff',
    },
  )
})

test('write-handoff CLI covers missing slug, creation, duplicate handling, --new, --path-only, and --help', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-handoff-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const fakeRepo = path.join(tmpdir, 'repo')
  mkdirSync(fakeRepo, { recursive: true })

  const pathsMock = path.join(tmpdir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `import process from 'node:process'
export const REPO_ROOT = process.env.TEST_REPO_ROOT
`,
  )

  const outputMock = path.join(tmpdir, 'output-mock.mjs')
  writeFileSync(
    outputMock,
    `import process from 'node:process'
export function getScriptArgs() {
  return process.argv.slice(2).filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  return {
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
export function writeScriptStdout(...args) {
  const stream = process.argv.includes('--json') ? process.stderr : process.stdout
  return stream.write(...args)
}
`,
  )

  const preload = path.join(tmpdir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const pathsUrl = ${JSON.stringify(pathToFileURL(pathsMock).href)}
const outputUrl = ${JSON.stringify(pathToFileURL(outputMock).href)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/write-handoff.mts')) {
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: pathsUrl }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: outputUrl }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const runCli = (args: string[]) =>
    spawnSync(process.execPath, ['--import', preload, SCRIPT_PATH, ...args], {
      cwd: fakeRepo,
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: fakeRepo },
    })

  // --help handled by runMain before main()
  const helpRes = runCli(['--help'])
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/write-handoff\.mts/,
  )

  // Missing slug -> exit 1
  const missingRes = runCli([])
  assert.equal(missingRes.status, 1)
  assert.match(missingRes.stderr, /name the handoff/)

  // Create new handoff with default prettified title
  const createRes = runCli(['my-topic'])
  assert.equal(createRes.status, 0, createRes.stderr)
  const expectedPath = path.join(
    fakeRepo,
    '.claude',
    'reports',
    handoffBasename('my-topic-handoff', new Date()),
  )
  assert.match(createRes.stdout, /write-handoff: created/)
  assert.equal(createRes.stdout.trim().split('\n').at(-1), expectedPath)
  const createdBody = readFileSync(expectedPath, 'utf8')
  assert.match(createdBody, /^# My topic handoff\n/)

  // Existing slug without --new -> warns and prints existing path
  const dupRes = runCli(['my-topic'])
  assert.equal(dupRes.status, 0, dupRes.stderr)
  assert.match(dupRes.stderr, /already exists/)
  assert.equal(dupRes.stdout.trim(), expectedPath)

  // Existing slug with --path-only -> suppresses warning and prints path
  const dupPathOnlyRes = runCli(['my-topic', '--path-only'])
  assert.equal(dupPathOnlyRes.status, 0, dupPathOnlyRes.stderr)
  assert.equal(dupPathOnlyRes.stderr, '')
  assert.equal(dupPathOnlyRes.stdout.trim(), expectedPath)

  // --new when today's file already exists + --path-only + --title -> skips overwriting & skips logger.success
  const sentinel = '# Preserved existing content\n'
  writeFileSync(expectedPath, sentinel)
  const newExistingRes = runCli([
    'my-topic',
    '--new',
    '--path-only',
    '--title',
    'Ignored Title',
  ])
  assert.equal(newExistingRes.status, 0, newExistingRes.stderr)
  assert.equal(newExistingRes.stdout.trim(), expectedPath)
  assert.equal(readFileSync(expectedPath, 'utf8'), sentinel)

  // --new with a fresh slug + --title -> writes file with custom title
  const freshRes = runCli([
    'custom-slug',
    '--new',
    '--title',
    'Custom H1 Title',
  ])
  assert.equal(freshRes.status, 0, freshRes.stderr)
  const freshPath = freshRes.stdout.trim().split('\n').at(-1)!
  assert.match(readFileSync(freshPath, 'utf8'), /^# Custom H1 Title\n/)
})
