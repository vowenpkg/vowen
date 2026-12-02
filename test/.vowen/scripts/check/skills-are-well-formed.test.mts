import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: (value: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.skillsAreWellFormed')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-skills-well-formed-'),
)

const state: MockState = {
  debugCalls: [],
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/skills-are-well-formed.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?skills-well-formed-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.skillsAreWellFormed')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.skillsAreWellFormed')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.skillsAreWellFormed')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  classifySkill,
  extractFrontmatter,
  findSkillCatalogDefects,
  findSkillDefects,
  frontmatterValue,
  main,
  MAX_LISTED_SKILLS,
  MAX_SKILL_BODY_LINES,
  MAX_SKILL_CATALOG_DESCRIPTION_LENGTH,
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_NAME_LENGTH,
} = await import('../../../../.vowen/scripts/check/skills-are-well-formed.mts')

function writeSkill(
  skillsDir: string,
  name: string,
  content: string | undefined,
): void {
  const dir = path.join(skillsDir, name)
  mkdirSync(dir, { recursive: true })
  if (content !== undefined) {
    writeFileSync(path.join(dir, 'SKILL.md'), content, 'utf8')
  }
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('skills-are-well-formed', () => {
  afterEach(() => {
    state.debugCalls.length = 0
    state.setRepoRoot?.(tempRoot)
    process.exitCode = undefined
  })

  it('extractFrontmatter and frontmatterValue handle BOM, missing blocks, and quoted scalars', () => {
    assert.equal(extractFrontmatter('# No frontmatter'), undefined)
    assert.equal(extractFrontmatter('---\nname: unclosed\n'), undefined)
    assert.equal(
      extractFrontmatter(
        '\uFEFF---\nname: "alpha"\ndescription: \'beta\'\n---\nbody',
      ),
      'name: "alpha"\ndescription: \'beta\'',
    )

    assert.equal(
      frontmatterValue('name: "alpha"\ndescription: \'beta\'', 'name'),
      'alpha',
    )
    assert.equal(
      frontmatterValue('name: "alpha"\ndescription: \'beta\'', 'description'),
      'beta',
    )
    assert.equal(frontmatterValue('name: alpha', 'missing'), undefined)
  })

  it('classifySkill detects every structural and contract defect and accepts valid skills', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-classify-skill-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeSkill(dir, 'missing-md', undefined)
    assert.equal(classifySkill(dir, 'missing-md')?.reason, 'no-skill-md')

    writeSkill(dir, 'no-fm', '# Plain heading\n')
    assert.equal(classifySkill(dir, 'no-fm')?.reason, 'no-frontmatter')

    writeSkill(dir, 'no-name', '---\ndescription: Valid.\n---\n')
    assert.equal(classifySkill(dir, 'no-name')?.reason, 'no-name')

    writeSkill(
      dir,
      'wrong-name',
      '---\nname: other\ndescription: Valid.\n---\n',
    )
    assert.equal(classifySkill(dir, 'wrong-name')?.reason, 'name-mismatch')

    const tooLongName = 'a'.repeat(MAX_SKILL_NAME_LENGTH + 1)
    writeSkill(
      dir,
      tooLongName,
      `---\nname: ${tooLongName}\ndescription: Valid.\n---\n`,
    )
    assert.equal(classifySkill(dir, tooLongName)?.reason, 'name-too-long')

    writeSkill(
      dir,
      'Bad_Name',
      '---\nname: Bad_Name\ndescription: Valid.\n---\n',
    )
    assert.equal(classifySkill(dir, 'Bad_Name')?.reason, 'name-charset')

    writeSkill(
      dir,
      'claude-helper',
      '---\nname: claude-helper\ndescription: Valid.\n---\n',
    )
    assert.equal(classifySkill(dir, 'claude-helper')?.reason, 'name-reserved')

    writeSkill(dir, 'no-desc', '---\nname: no-desc\n---\n')
    assert.equal(classifySkill(dir, 'no-desc')?.reason, 'no-description')

    const longDesc = 'x'.repeat(MAX_SKILL_DESCRIPTION_LENGTH + 1)
    writeSkill(
      dir,
      'long-desc',
      `---\nname: long-desc\ndescription: ${longDesc}\n---\n`,
    )
    assert.equal(
      classifySkill(dir, 'long-desc')?.reason,
      'description-too-long',
    )

    writeSkill(
      dir,
      'xml-desc',
      '---\nname: xml-desc\ndescription: Contains <tag> markup.\n---\n',
    )
    assert.equal(classifySkill(dir, 'xml-desc')?.reason, 'frontmatter-xml-tag')

    writeSkill(
      dir,
      'first-person',
      '---\nname: first-person\ndescription: I help with builds.\n---\n',
    )
    assert.equal(
      classifySkill(dir, 'first-person')?.reason,
      'description-not-third-person',
    )

    const longBody = Array.from(
      { length: MAX_SKILL_BODY_LINES },
      () => 'line',
    ).join('\n')
    writeSkill(
      dir,
      'long-body',
      `---\nname: long-body\ndescription: Runs checks.\n---\n${longBody}`,
    )
    assert.equal(classifySkill(dir, 'long-body')?.reason, 'body-too-long')

    writeSkill(
      dir,
      'valid-skill',
      '---\nname: valid-skill\ndescription: Use when the user asks for checks.\n---\nBody.\n',
    )
    assert.equal(classifySkill(dir, 'valid-skill'), undefined)
  })

  it('findSkillDefects skips missing dirs, non-dirs, hidden/_shared, and broken symlinks', t => {
    const missingDir = path.join(tempRoot, 'does-not-exist')
    assert.deepEqual(findSkillDefects(missingDir), [])

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-defects-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeSkill(dir, '_shared', '# shared helper\n')
    writeSkill(dir, '.hidden', '# hidden\n')
    writeFileSync(path.join(dir, 'README.md'), 'not a directory', 'utf8')
    symlinkSync('/nonexistent/target/skill', path.join(dir, 'dangling-link'))
    writeSkill(dir, 'zeta-bad', undefined)
    writeSkill(dir, 'alpha-bad', '# no frontmatter\n')
    writeSkill(
      dir,
      'good-skill',
      '---\nname: good-skill\ndescription: Checks skills.\n---\n',
    )

    const defects = findSkillDefects(dir)
    assert.deepEqual(
      defects.map(d => [d.name, d.reason]),
      [
        ['alpha-bad', 'no-frontmatter'],
        ['zeta-bad', 'no-skill-md'],
      ],
    )
  })

  it('findSkillCatalogDefects enforces count and description budgets across tiers', t => {
    const countRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-catalog-count-'),
    )
    t.after(() => rmSync(countRoot, { recursive: true, force: true }))
    const vowenCountDir = path.join(countRoot, 'vowen')
    for (let i = 0; i <= MAX_LISTED_SKILLS; i += 1) {
      const name = `skill-${String(i).padStart(3, '0')}`
      writeSkill(
        vowenCountDir,
        name,
        `---\nname: ${name}\ndescription: a\n---\n`,
      )
    }
    const countDefects = findSkillCatalogDefects(countRoot)
    assert.equal(countDefects.length, 1)
    assert.equal(countDefects[0]!.reason, 'listed-skill-count-exceeded')

    const budgetRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-catalog-budget-'),
    )
    t.after(() => rmSync(budgetRoot, { recursive: true, force: true }))
    const vowenBudgetDir = path.join(budgetRoot, 'vowen')
    const repoBudgetDir = path.join(budgetRoot, 'repo')

    writeSkill(vowenBudgetDir, '_shared', '# skipped\n')
    writeSkill(vowenBudgetDir, '.hidden', '# skipped\n')
    writeSkill(vowenBudgetDir, 'missing-md', undefined)
    writeSkill(vowenBudgetDir, 'no-fm', '# no frontmatter\n')
    writeSkill(vowenBudgetDir, 'no-desc', '---\nname: no-desc\n---\n')

    const desc160 = 'd'.repeat(160)
    const countForBudget =
      Math.ceil(MAX_SKILL_CATALOG_DESCRIPTION_LENGTH / 160) + 1
    for (let i = 0; i < countForBudget; i += 1) {
      const name = `budget-${String(i).padStart(2, '0')}`
      writeSkill(
        vowenBudgetDir,
        name,
        `---\nname: ${name}\ndescription: ${desc160}\n---\n`,
      )
    }
    writeSkill(
      repoBudgetDir,
      'repo-skill',
      '---\nname: repo-skill\ndescription: Repo check.\nwhenToUse: When reviewing.\n---\n',
    )

    const budgetDefects = findSkillCatalogDefects(budgetRoot)
    const reasons = budgetDefects.map(d => d.reason)
    assert.ok(reasons.includes('no-skill-md'))
    assert.ok(reasons.includes('no-frontmatter'))
    assert.ok(reasons.includes('no-description'))
    assert.ok(reasons.includes('catalog-description-budget-exceeded'))
    const budgetDefect = budgetDefects.find(
      d => d.reason === 'catalog-description-budget-exceeded',
    )
    assert.match(budgetDefect!.detail, /this repo 29/)
  })

  it('main handles success, --quiet suppression, failure exitCode, and runMain wiring', t => {
    const okRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-skills-main-ok-'))
    t.after(() => rmSync(okRoot, { recursive: true, force: true }))
    writeSkill(
      path.join(okRoot, '.claude', 'skills', 'vowen'),
      'valid-one',
      '---\nname: valid-one\ndescription: Checks repo.\n---\n',
    )
    state.setRepoRoot?.(okRoot)

    assert.equal(state.runMainCalls.length, 1)
    assert.match(state.runMainCalls[0]!.meta.describe, /well-formed skill/)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.ns, 'vowen:check')

    state.debugCalls.length = 0
    const prevArgv = process.argv
    process.argv = [...prevArgv, '--quiet']
    try {
      main()
    } finally {
      process.argv = prevArgv
    }
    assert.equal(state.debugCalls.length, 0)
    assert.equal(process.exitCode, undefined)

    const badRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-skills-main-bad-'),
    )
    t.after(() => rmSync(badRoot, { recursive: true, force: true }))
    writeSkill(
      path.join(badRoot, '.claude', 'skills', 'repo'),
      'broken-skill',
      'no frontmatter',
    )
    state.setRepoRoot?.(badRoot)

    const stderrChunks: string[] = []
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )
    try {
      main()
    } finally {
      stderrMock.mock.restore()
    }

    assert.equal(process.exitCode, 1)
    const stderr = stderrChunks.join('')
    assert.match(stderr, /skill directory is not a well-formed skill/)
    assert.match(stderr, /repo\/broken-skill/)
  })
})
