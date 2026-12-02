import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface WorktreeMocksState {
  errors: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.worktrees-are-created-in-temp.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/worktrees-are-created-in-temp.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-worktrees-in-temp-'),
)
const mockState: WorktreeMocksState = {
  errors: [],
  repoRoot: tmpMainRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:worktree-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.worktrees-are-created-in-temp.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:worktree-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(SCRIPT_OUTPUT_URL)}
          const state = globalThis[Symbol.for('vowen.worktrees-are-created-in-temp.test.mocks')]
          export function getScriptLogger() {
            return {
              info: () => {},
              log: () => {},
              warn: () => {},
              error: msg => state.errors.push(msg),
              fail: msg => state.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:worktree-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:worktree-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.worktrees-are-created-in-temp.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:worktree-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:worktree-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:worktree-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:worktree-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  WORKTREE_RECIPE_FILES,
  checkWorktreeCreationRecipes,
  main,
  scanWorktreeCreationFile,
} =
  await import('../../../../.vowen/scripts/check/worktrees-are-created-in-temp.mts')

function writeFixtureFile(
  root: string,
  relPath: string,
  content: string,
): void {
  const target = path.join(root, relPath)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function writeCleanRecipes(root: string): void {
  for (const file of WORKTREE_RECIPE_FILES) {
    writeFixtureFile(
      root,
      file,
      'Create worktrees with `pnpm run worktree:create`.\n',
    )
  }
}

afterEach(() => {
  mockState.errors.length = 0
  mockState.repoRoot = tmpMainRepo
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('worktrees-are-created-in-temp', () => {
  it('registers the entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.describe ?? '', /worktree/)
  })

  it('skips files that do not mention worktree', () => {
    assert.deepEqual(
      scanWorktreeCreationFile('scripts/clean.mts', 'const x = 1\n'),
      [],
    )
    assert.deepEqual(
      scanWorktreeCreationFile('docs/clean.md', '# Clean doc\n'),
      [],
    )
  })

  it('scans shell scripts for unsafe git worktree destinations', () => {
    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/safe.sh',
        [
          'git status',
          'git worktree list',
          'git worktree add -b feat',
          'git worktree add --detach',
          'git worktree add /tmp/vowen-worktrees/feat',
        ].join('\n'),
      ),
      [],
    )

    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/relative.sh',
        'git worktree add -b feat ../sibling-wt\n',
      ),
      [{ file: 'scripts/relative.sh', line: 1, reason: 'destination' }],
    )

    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/dot-claude.sh',
        'git worktree add --detach -- .claude/worktrees/<task-id>\n',
      ),
      [{ file: 'scripts/dot-claude.sh', line: 1, reason: 'destination' }],
    )

    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/reason.sh',
        'git worktree add --reason worktree .claude/worktrees/feat\n',
      ),
      [{ file: 'scripts/reason.sh', line: 1, reason: 'destination' }],
    )
  })

  it('scans JS/TS source files for isolation, destination, skill-helper, and syntax', () => {
    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/bad-syntax.mts',
        'const worktree = (\n',
      ),
      [{ file: 'scripts/bad-syntax.mts', line: 1, reason: 'syntax' }],
    )

    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/findings.mts',
        [
          'const a = { isolation: "worktree" }',
          'const b = { "isolation": "worktree" }',
          'const c = { isolation: "other", sparse: [, 1] }',
          'const args = ["worktree", "add", "-B", "feat", "../wt"]',
          'const safeArgs = ["worktree", "list"]',
          'const cmd = "git worktree add .claude/worktrees/demo"',
          'const okCmd = "git worktree list"',
          'function resolveSkillWorktreePath() { return ".claude/worktrees/x" }',
        ].join('\n'),
      ),
      [
        { file: 'scripts/findings.mts', line: 8, reason: 'skill-helper' },
        { file: 'scripts/findings.mts', line: 6, reason: 'destination' },
        { file: 'scripts/findings.mts', line: 4, reason: 'destination' },
        { file: 'scripts/findings.mts', line: 2, reason: 'isolation' },
        { file: 'scripts/findings.mts', line: 1, reason: 'isolation' },
      ],
    )

    assert.deepEqual(
      scanWorktreeCreationFile(
        'scripts/good-helper.mts',
        'export function resolveSkillWorktreePath(id: string) { return worktreePathFor(id) }\n',
      ),
      [],
    )
  })

  it('scans markdown paragraphs, inline code, and fenced code blocks', () => {
    assert.deepEqual(
      scanWorktreeCreationFile(
        'docs/guide.md',
        [
          'Create worktrees in .claude/worktrees for tasks.',
          '',
          'Spawn a worktree beside the repository!',
          '',
          'Never create worktrees in .claude/worktrees or ../wt.',
          '',
          'Do not run `git worktree add ../wt` here.',
          '',
          'Run `git worktree add .claude/worktrees/task` directly.',
          '',
          'Set `isolation: "worktree"` in config.',
          '',
          '```sh',
          'git worktree add ../sibling',
          '```',
          '',
          '```ts',
          'const opts = { isolation: "worktree" }',
          '```',
          '',
          '```sh',
          'git worktree list',
          '```',
        ].join('\n'),
      ),
      [
        { file: 'docs/guide.md', line: 1, reason: 'destination' },
        { file: 'docs/guide.md', line: 3, reason: 'destination' },
        { file: 'docs/guide.md', line: 9, reason: 'destination' },
        { file: 'docs/guide.md', line: 11, reason: 'isolation' },
        { file: 'docs/guide.md', line: 13, reason: 'destination' },
        { file: 'docs/guide.md', line: 17, reason: 'isolation' },
      ],
    )
  })

  it('checkWorktreeCreationRecipes flags missing or incomplete recipe files', () => {
    const complete = new Map<string, string>(
      WORKTREE_RECIPE_FILES.map(file => [
        file,
        'Use pnpm run worktree:create.',
      ]),
    )
    assert.deepEqual(checkWorktreeCreationRecipes(complete), [])

    const partial = new Map<string, string>([
      [WORKTREE_RECIPE_FILES[0]!, 'Use pnpm run worktree:create.'],
      [WORKTREE_RECIPE_FILES[1]!, 'Missing recipe text.'],
    ])
    const findings = checkWorktreeCreationRecipes(partial)
    assert.deepEqual(findings, [
      {
        __proto__: null,
        file: WORKTREE_RECIPE_FILES[1]!,
        line: 1,
        reason: 'recipe',
      },
      {
        __proto__: null,
        file: WORKTREE_RECIPE_FILES[2]!,
        line: 1,
        reason: 'recipe',
      },
    ])
  })

  it('main returns 0 when canonical repo is clean and skips test/generated paths', async () => {
    writeCleanRecipes(tmpMainRepo)
    writeFixtureFile(
      tmpMainRepo,
      'scripts/test/worktree-fixture.mts',
      'const cmd = "git worktree add ../wt"\n',
    )
    writeFixtureFile(
      tmpMainRepo,
      'scripts/foo.generated.mts',
      'const cmd = "git worktree add .claude/worktrees/x"\n',
    )
    writeFixtureFile(
      tmpMainRepo,
      'scripts/ok.mts',
      'export const path = worktreePathFor("a")\n',
    )

    assert.equal(await main(), 0)
    assert.deepEqual(mockState.errors, [])
  })

  it('main scans template/base/universal and repo overlays when template exists and reports findings', async () => {
    const templateRoot = path.join(tmpMainRepo, 'template/base/universal')
    writeFixtureFile(
      templateRoot,
      WORKTREE_RECIPE_FILES[0]!,
      'Use pnpm run worktree:create.\n',
    )
    writeFixtureFile(
      templateRoot,
      WORKTREE_RECIPE_FILES[1]!,
      'Missing recipe command.\n',
    )
    writeFixtureFile(
      templateRoot,
      WORKTREE_RECIPE_FILES[2]!,
      'Use pnpm run worktree:create.\n',
    )
    writeFixtureFile(
      tmpMainRepo,
      'scripts/repo/bad-worktree.sh',
      'git worktree add ../bad\n',
    )
    writeFixtureFile(
      tmpMainRepo,
      '.claude/skills/repo/guide/SKILL.md',
      'Allocate worktrees in ../other.\n',
    )

    const exitCode = await mockState.runMainCalls[0]!.fn()
    assert.equal(exitCode, 1)
    assert.equal(mockState.errors.length, 3)
    const sortedErrors = mockState.errors.toSorted()
    assert.match(sortedErrors[0]!, /\.claude\/skills\/repo\/guide\/SKILL\.md:1/)
    assert.match(
      sortedErrors[1]!,
      /\.claude\/skills\/vowen\/managing-worktrees\/SKILL\.md:1.*recipe/,
    )
    assert.match(sortedErrors[2]!, /scripts\/repo\/bad-worktree\.sh:1/)
  })
})
