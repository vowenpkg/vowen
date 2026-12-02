import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-command-groups-suite-'),
)

const BASE_METADATA = {
  groups: {
    lint: {
      commands: {
        check: 'lint',
        fix: 'lint:fix',
        test: 'lint:test',
        update: 'lint:update',
      },
      externalTools: [],
      packages: [],
      sources: [],
    },
  },
  scripts: {
    lint: { body: 'echo lint' },
    'lint:fix': { body: 'echo fix' },
    'lint:test': { body: 'echo test' },
    'lint:update': { body: 'echo update' },
  },
}

const VALID_SCRIPTS = {
  lint: 'echo lint',
  'lint:fix': 'echo fix',
  'lint:test': 'echo test',
  'lint:update': 'echo update',
}

function writeRepoFixture(
  repoRoot: string,
  packageJson: Record<string, unknown>,
  options: { withForbiddenRepairSkill?: boolean } = {},
): void {
  mkdirSync(path.join(repoRoot, '.config'), { recursive: true })
  mkdirSync(path.join(repoRoot, 'scripts'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, '.config', 'command-groups.generated.json'),
    JSON.stringify(BASE_METADATA),
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'package.json'),
    JSON.stringify(packageJson),
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'scripts', 'sample.mts'),
    '#!/usr/bin/env node\nexport const x = 1\n',
    'utf8',
  )
  const repairDir = path.join(repoRoot, '.claude', 'skills', 'vowen')
  if (options.withForbiddenRepairSkill) {
    mkdirSync(repairDir, { recursive: true })
    writeFileSync(path.join(repairDir, 'green.md'), '# green\n', 'utf8')
  } else {
    rmSync(repairDir, { recursive: true, force: true })
  }
}

writeRepoFixture(tmpMainRepo, { scripts: VALID_SCRIPTS })

const MOCK_KEY = Symbol.for('vowen.test.commandGroupsMocks')
const mockState = {
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:command-groups-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.commandGroupsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:command-groups-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:command-groups-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commandGroupsMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/command-groups-are-wired.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:command-groups-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:command-groups-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:command-groups-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/command-groups-are-wired.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('command-groups-are-wired', () => {
  it('returns 0 when command groups, repair surfaces, and script aliases are wired cleanly', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(main(), 0)
  })

  it('throws when package.json omits scripts, contains aliases, or exposes a forbidden repair surface', () => {
    writeRepoFixture(tmpMainRepo, {})
    assert.throws(
      () => main(),
      /Command groups are not wired\..*lint: expected/,
    )

    writeRepoFixture(
      tmpMainRepo,
      {
        scripts: {
          ...VALID_SCRIPTS,
          badAlias: 'pnpm run lint',
        },
      },
      { withForbiddenRepairSkill: true },
    )
    assert.throws(
      () => main(),
      /Repair surface must route through fix: skills\/green\.md.*badAlias only aliases lint/,
    )
  })
})
