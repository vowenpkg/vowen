import { spawn } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../../packages/pasta/src/run.mts'
import { safeDeleteSync } from '../../packages/pasta/src/safe-delete.mts'
import { checkNoBarrelFiles } from '../../packages/check/codify/check-no-barrel-files.mts'
import { checkSourceInvariants } from '../../packages/check/codify/source-invariants.mts'
import {
  checkTimelessDocs,
  fixTimelessDocs,
} from '../../packages/check/codify/check-timeless-docs.mts'
import { plan, apply } from '../../src/vowen/plan.mts'
import { object, flag, withDefault, parse } from '../cli/optique.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'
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
  const docResult = fix
    ? { violations: fixTimelessDocs(projectRoot).remaining }
    : checkTimelessDocs(projectRoot)
  if (docResult.violations.length > 0) {
    const sample = docResult.violations
      .slice(0, 5)
      .map(v => `${v.file}:${v.line} [${v.rule}] ${v.message}`)
      .join('\n')
    throw new Error(`Timeless docs lint failed:\n${sample}`)
  }
  const barrelResult = checkNoBarrelFiles(projectRoot)
  if (!barrelResult.ok) {
    const sample = barrelResult.violations
      .slice(0, 5)
      .map(v => `${v.file}:${v.line} [${v.rule}] ${v.message}`)
      .join('\n')
    throw new Error(`No barrel files lint failed:\n${sample}`)
  }
  const invariantResult = checkSourceInvariants(projectRoot)
  if (!invariantResult.ok) {
    const sample = invariantResult.violations
      .slice(0, 5)
      .map(v => `${v.file}:${v.line} [${v.rule}] ${v.message}`)
      .join('\n')
    throw new Error(`Source invariants lint failed:\n${sample}`)
  }
}
// Strip `.vowen/**` from the generated consumer config copy so dogfood
// actually checks emitted `.vowen/` files instead of skipping them.
function writeDogfoodQualityConfig(
  parent: string,
  sourceName: string,
  targetName: string,
): string {
  const config = JSON.parse(
    readFileSync(path.join(parent, sourceName), 'utf8'),
  ) as { ignorePatterns?: string[] }
  if (Array.isArray(config.ignorePatterns)) {
    config.ignorePatterns = config.ignorePatterns.filter(
      pattern => pattern !== '.vowen/**',
    )
  }
  writeFileSync(
    path.join(parent, targetName),
    `${JSON.stringify(config, null, 2)}\n`,
    'utf8',
  )
  return targetName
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
    const fmtConfig = writeDogfoodQualityConfig(
      parent,
      '.oxfmtrc.json',
      '.oxfmtrc.dogfood.json',
    )
    const lintConfig = writeDogfoodQualityConfig(
      parent,
      '.oxlintrc.json',
      '.oxlintrc.dogfood.json',
    )
    // Check emitted source as-is: never repair a consumer copy behind the user's back.
    run(formatExecutable, ['--config', fmtConfig, '--check', ...sources], {
      cwd: parent,
    })
    const nodeModulesLink = path.join(parent, 'node_modules')
    symlinkSync(path.join(root, 'node_modules'), nodeModulesLink, 'dir')
    try {
      run(
        lintExecutable,
        ['--config', lintConfig, '--deny-warnings', ...sources],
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
function runAsync(command, args, { cwd, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', timeout })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(
        new Error(`${command} ${args.join(' ')} exited with ${signal ?? code}`),
      )
    })
  })
}
function checkSettingsParity(projectRoot) {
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
}
export async function lintAuthoredAsync({
  fix = false,
  root: projectRoot = root,
  oxlint: lintExecutable = oxlint,
  oxfmt: formatExecutable = oxfmt,
} = {}) {
  checkSettingsParity(projectRoot)
  const fmtArgs = [
    '--config',
    '.oxfmtrc.json',
    ...(fix ? [] : ['--check']),
    ...authored,
  ]
  const lintArgs = [
    '--config',
    '.oxlintrc.json',
    ...(fix
      ? ['--report-unused-disable-directives', '--fix']
      : ['--deny-warnings']),
    '--ignore-pattern',
    'src/vowen/config.validator.*',
    ...authored,
  ]
  if (fix) {
    await runAsync(formatExecutable, fmtArgs, { cwd: projectRoot })
    await runAsync(lintExecutable, lintArgs, { cwd: projectRoot })
    return
  }
  await Promise.all([
    runAsync(formatExecutable, fmtArgs, { cwd: projectRoot }),
    runAsync(lintExecutable, lintArgs, { cwd: projectRoot }),
  ])
}
export async function dogfoodAsync({
  root: projectRoot = root,
  oxlint: lintExecutable = oxlint,
  oxfmt: formatExecutable = oxfmt,
} = {}) {
  await lintAuthoredAsync({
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
    const tests = readdirSync(path.join(parent, '.vowen/tests')).map(file =>
      path.join(parent, '.vowen/tests', file),
    )
    const fmtConfig = writeDogfoodQualityConfig(
      parent,
      '.oxfmtrc.json',
      '.oxfmtrc.dogfood.json',
    )
    const lintConfig = writeDogfoodQualityConfig(
      parent,
      '.oxlintrc.json',
      '.oxlintrc.dogfood.json',
    )
    const nodeModulesLink = path.join(parent, 'node_modules')
    symlinkSync(path.join(root, 'node_modules'), nodeModulesLink, 'dir')
    try {
      await Promise.all([
        runAsync(
          formatExecutable,
          ['--config', fmtConfig, '--check', ...sources],
          { cwd: parent },
        ),
        runAsync(
          lintExecutable,
          ['--config', lintConfig, '--deny-warnings', ...sources],
          { cwd: parent },
        ),
        runAsync(process.execPath, ['--test', ...tests], {
          cwd: parent,
          timeout: 60_000,
        }),
      ])
    } finally {
      unlinkSync(nodeModulesLink)
    }
    console.log(
      JSON.stringify({
        status: 'pass',
        snippets: selected,
        generatedSources: sources.length,
        testFiles: tests.length,
      }),
    )
  } finally {
    for (const child of readdirSync(parent)) {
      safeDeleteSync(child, { root: parent, recursive: true })
    }
    rmdirSync(parent)
  }
}
export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run Vowen dogfood verification or authored-code lint/format/invariant checks (--lint-only)',
  help: 'Usage: node scripts/quality/dogfood.mts [--lint-only] [--fix] [--json]',
  json: 'result',
  intents: ['run dogfood verification', 'lint authored vowen code'],
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    const { lintOnly, fix } = parse(
      object({
        lintOnly: withDefault(flag('--lint-only'), false),
        fix: withDefault(flag('--fix'), false),
        json: withDefault(flag('--json'), false),
      }),
      'vowen quality',
    )
    if (lintOnly) {
      await lintAuthoredAsync({ fix })
    } else {
      await dogfoodAsync()
    }
    return 0
  }, SCRIPT_META)
}
