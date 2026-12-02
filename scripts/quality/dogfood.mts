import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../../packages/pasta/src/run.mts'
import { safeDeleteSync } from '../../packages/pasta/src/safe-delete.mts'
import { plan, apply } from '../../src/vowen/plan.mts'
import { object, flag, withDefault, parse } from '../cli/optique.mts'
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
  'packages/pasta/src',
  'packages/check/quality/test-source.mts',
  'packages/check/git/hooks',
  'test/vowen',
  'test/generated',
]
export function lintAuthored({
  fix = false,
  root: projectRoot = root,
  oxlint: lintExecutable = oxlint,
  oxfmt: formatExecutable = oxfmt,
} = {}) {
  for (const [name, source] of [
    ['oxlintrc.json', 'packages/lint/settings/oxlintrc.json'],
    ['oxfmtrc.json', 'packages/fmt/settings/oxfmtrc.json'],
  ]) {
    if (
      readFileSync(path.join(projectRoot, '.' + name), 'utf8') !==
      readFileSync(path.join(projectRoot, source), 'utf8')
    ) {
      throw new Error(
        'Vowen and its generated quality settings drifted: ' + name,
      )
    }
  }
  run(
    formatExecutable,
    ['--config', '.oxfmtrc.json', ...(fix ? [] : ['--check']), ...authored],
    { cwd: projectRoot },
  )
  run(
    lintExecutable,
    [
      '--config',
      '.oxlintrc.json',
      ...(fix
        ? ['--report-unused-disable-directives', '--fix']
        : ['--deny-warnings']),
      '--ignore-pattern',
      'src/vowen/config.validator.*',
      ...authored,
    ],
    { cwd: projectRoot },
  )
}
export function dogfood({
  root: projectRoot = root,
  oxlint: lintExecutable = oxlint,
  oxfmt: formatExecutable = oxfmt,
} = {}) {
  lintAuthored({
    root: projectRoot,
    oxlint: lintExecutable,
    oxfmt: formatExecutable,
  })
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
    run(
      formatExecutable,
      ['--config', '.oxfmtrc.json', '--check', ...sources],
      {
        cwd: parent,
      },
    )
    const nodeModulesLink = path.join(parent, 'node_modules')
    symlinkSync(path.join(root, 'node_modules'), nodeModulesLink, 'dir')
    try {
      run(
        lintExecutable,
        ['--config', '.oxlintrc.json', '--deny-warnings', ...sources],
        {
          cwd: parent,
        },
      )
    } finally {
      unlinkSync(nodeModulesLink)
    }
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
  const { lintOnly, fix } = parse(
    object({
      lintOnly: withDefault(flag('--lint-only'), false),
      fix: withDefault(flag('--fix'), false),
    }),
    'vowen quality',
  )
  if (lintOnly) {
    lintAuthored({ fix })
  } else {
    dogfood()
  }
}
