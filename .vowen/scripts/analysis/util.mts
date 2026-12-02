import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { fallowPublicPackages } from './public-packages.mts'
import { sharedTemplateBasePath } from '../paths/util.mts'
import { vowenEnvRecord } from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'

export function fallowProjectScope(root: string): string {
  return existsSync(sharedTemplateBasePath(root)) ? 'scripts/repo' : '.'
}

export function fallowProjectConfig(root: string) {
  const vowen = fallowProjectScope(root) === 'scripts/repo'
  return {
    __proto__: null,
    entry: ['test/repo/**/*.test.mts', 'test/vowen/**/*.test.mts'],
    includeEntryExports: false,
    publicPackages: fallowPublicPackages(root),
    duplicates: {
      mode: 'mild',
      minTokens: 50,
      minLines: 5,
      minOccurrences: 2,
      ignore: [
        '.vowen/scripts/**',
        'template/**',
        '.claude/**',
        '.agents/**',
        '.config/**',
      ],
    },
    ignorePatterns: [
      '.cache/repo/**',
      '.cache/vowen/**',
      'upstream/**',
      '**/*.generated.*',
      'scripts/repo/bootstrap/**',
      'template/generated/**',
      '**/_dist/**',
      '**/*-bundled/**',
      '**/*-vendored/**',
    ],
    ignoreFindings: vowen
      ? ['!scripts/repo/**']
      : ['.vowen/scripts/**', '.claude/**', '.agents/**', '.config/**'],
  }
}

export function writeFallowProjectConfig(root: string, directory: string) {
  mkdirSync(directory, { recursive: true })
  const config = path.join(directory, 'config.json')
  writeFileSync(config, JSON.stringify(fallowProjectConfig(root)))
  return config
}

export function spawnFallowCommand(
  root: string,
  args: readonly string[],
  configFile: string,
  options?:
    | {
        timeout?: number | undefined
        usesConfig?: boolean | undefined
      }
    | undefined,
) {
  const settings = { __proto__: null, ...options }
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, 'node_modules', 'fallow', 'bin', 'fallow'),
      ...args,
      ...(settings.usesConfig === false
        ? []
        : ['--root', root, '--config', configFile]),
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...vowenEnvRecord(),
      },
      timeout: settings.timeout ?? 120_000,
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (typeof result.stdout === 'string') {
    result.stdout = result.stdout.trim()
  }
  if (typeof result.stderr === 'string') {
    result.stderr = result.stderr.trim()
  }
  return result
}

export function fallowCheckArguments(argv: readonly string[], scope: string) {
  const args = argv.filter(arg => arg !== '--json')
  const [mode, ...flags] = args
  if (mode !== 'deadcode' && mode !== 'duplication') {
    throw new Error(
      'Unknown Fallow check. Use check:deadcode or check:duplication.',
    )
  }
  if (flags.length > 0) {
    throw new Error(
      'Automatic Fallow cleanup is unavailable: public APIs, dynamic references, and template consumers require review. Use --json.',
    )
  }
  return [
    mode === 'deadcode' ? 'dead-code' : 'dupes',
    scope,
    '--format',
    'json',
    '--quiet',
    '--no-cache',
    '--no-type-aware',
  ]
}
