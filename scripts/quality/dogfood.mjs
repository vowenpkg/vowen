import { mkdtempSync, readFileSync, readdirSync, rmdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../../catalog/utilities/run.mjs'
import { safeDeleteSync } from '../../catalog/utilities/safe-delete.mjs'
import { plan, apply } from '../../src/vowen/plan.mjs'
import { object, flag, withDefault, parse } from '../cli/optique.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const oxlint =
  process.env.VOWEN_OXLINT || path.join(root, 'node_modules/.bin/oxlint')
const oxfmt =
  process.env.VOWEN_OXFMT || path.join(root, 'node_modules/.bin/oxfmt')
const authored = [
  'src/vowen',
  'scripts/quality',
  'scripts/testing',
  'bin',
  'catalog/utilities',
  'catalog/quality/test-source.mjs',
  'catalog/hooks',
  'test/vowen',
  'test/generated',
]
export function lintAuthored() {
  for (const name of ['oxlintrc.json', 'oxfmtrc.json']) {
    if (
      readFileSync(path.join(root, '.' + name), 'utf8') !==
      readFileSync(path.join(root, 'catalog/settings', name), 'utf8')
    ) {
      throw new Error(
        'Vowen and its generated quality settings drifted: ' + name,
      )
    }
  }
  run(oxfmt, ['--config', '.oxfmtrc.json', '--check', ...authored], {
    cwd: root,
  })
  run(
    oxlint,
    [
      '--config',
      '.oxlintrc.json',
      '--deny-warnings',
      '--ignore-pattern',
      'src/vowen/config.validator.*',
      ...authored,
    ],
    { cwd: root },
  )
}
export function dogfood() {
  lintAuthored()
  const parent = mkdtempSync(path.join(os.tmpdir(), 'vowen-dogfood-'))
  try {
    const selected = [
      'settings/quality',
      'utility/sha256',
      'utility/read-json',
      'utility/run',
      'utility/safe-delete',
      'utility/storage-paths',
      'hook/check',
    ]
    apply(plan(parent, selected))
    const generated = plan(parent)
    if (generated.changes.some(c => c.status !== 'unchanged')) {
      throw new Error('Dogfood generation must be reproducible')
    }
    const sources = generated.changes
      .map(c => c.file)
      .filter(file => /\.[cm]?[jt]s$/.test(file))
    // Check emitted source as-is: never repair a consumer copy behind the user's back.
    run(oxfmt, ['--config', '.oxfmtrc.json', '--check', ...sources], {
      cwd: parent,
    })
    run(oxlint, ['--config', '.oxlintrc.json', '--deny-warnings', ...sources], {
      cwd: parent,
    })
    const tests = readdirSync(path.join(parent, '.vowen/tests')).map(file =>
      path.join(parent, '.vowen/tests', file),
    )
    run(process.execPath, ['--test', ...tests], {
      cwd: parent,
      timeout: 60_000,
    })
    console.log(
      JSON.stringify({
        status: 'pass',
        snippets: selected,
        generatedSources: sources.length,
        testFiles: tests.length,
      }),
    )
  } finally {
    // The root itself is protected; delete only explicit children through our catalog helper.
    for (const child of readdirSync(parent)) {
      safeDeleteSync(child, { root: parent, recursive: true })
    }
    rmdirSync(parent) // Empty test container, not a recursive deletion of an arbitrary root.
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { lintOnly } = parse(
    object({ lintOnly: withDefault(flag('--lint-only'), false) }),
    'vowen quality',
  )
  if (lintOnly) {
    lintAuthored()
  } else {
    dogfood()
  }
}
