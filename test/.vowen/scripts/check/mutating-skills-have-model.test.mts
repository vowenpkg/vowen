import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import { FLOOR_MODEL } from '../../../../.vowen/scripts/lib/known-models.mts'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-mutating-skills-'))

const MOCK_KEY = Symbol.for('vowen.test.mutatingSkillsMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; ns: string }>,
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:skills-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.mutatingSkillsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:skills-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mutatingSkillsMocks')]
          export function debugNs(ns, ...args) { state.debugCalls.push({ ns, args }) }
        `,
      }
    }
    if (url === 'mock:skills-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:skills-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mutatingSkillsMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/mutating-skills-have-model.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:skills-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:skills-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:skills-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:skills-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  frontmatter,
  hasModel,
  isCanonicalModel,
  isMutating,
  main,
  modelValue,
} =
  await import('../../../../.vowen/scripts/check/mutating-skills-have-model.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('mutating-skills-have-model', () => {
  it('parses YAML frontmatter blocks across LF and CRLF inputs', () => {
    assert.equal(frontmatter('# No frontmatter'), undefined)
    assert.equal(frontmatter('---\nname: unclosed\n'), undefined)
    assert.equal(
      frontmatter('---\r\nname: test\r\nmodel: haiku\r\n---\r\nbody\r\n'),
      'name: test\nmodel: haiku',
    )
  })

  it('detects mutating allowed-tools, model presence/value, and canonical models', () => {
    assert.equal(isMutating('name: plain'), false)
    assert.equal(isMutating('allowed-tools: Read, Grep, Glob'), false)
    assert.equal(isMutating('allowed-tools: Read, Edit'), true)
    assert.equal(isMutating('allowed-tools: Write'), true)
    assert.equal(isMutating('allowed-tools: NotebookEdit'), true)
    assert.equal(isMutating('allowed-tools: Bash(git add:*)'), true)
    assert.equal(isMutating('allowed-tools: Bash(git commit:*)'), true)

    assert.equal(hasModel('model: haiku'), true)
    assert.equal(hasModel('model:   \n'), false)
    assert.equal(modelValue('model: haiku'), 'haiku')
    assert.equal(modelValue('name: none'), undefined)

    assert.equal(isCanonicalModel('haiku'), true)
    assert.equal(isCanonicalModel(FLOOR_MODEL), true)
    assert.equal(isCanonicalModel('claude-stale-typo-1'), false)
  })

  it('checks skillsDir when absent, passing, and failing with missing or off-canonical models', async t => {
    const prevExitCode = process.exitCode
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
      process.exitCode = undefined

      // 1. skillsDir does not exist -> debug log and return.
      mockState.debugCalls.length = 0
      assert.equal(mockState.runMainCalls.length, 1)
      await mockState.runMainCalls[0]!.fn()
      assert.equal(mockState.debugCalls.length, 1)
      assert.equal(
        mockState.debugCalls[0]?.args[0],
        'No vowen skills to check.',
      )

      // 2. skillsDir exists with non-dirs, missing SKILL.md, no frontmatter, read-only, and valid mutating skills.
      const skillsDir = path.join(tmpRoot, '.claude', 'skills', 'vowen')
      mkdirSync(skillsDir, { recursive: true })
      writeFileSync(path.join(skillsDir, 'README.md'), 'not a dir', 'utf8')
      mkdirSync(path.join(skillsDir, 'no-skill-md'))
      mkdirSync(path.join(skillsDir, 'no-fm'))
      writeFileSync(
        path.join(skillsDir, 'no-fm', 'SKILL.md'),
        '# No frontmatter\n',
        'utf8',
      )
      mkdirSync(path.join(skillsDir, 'read-only'))
      writeFileSync(
        path.join(skillsDir, 'read-only', 'SKILL.md'),
        '---\nallowed-tools: Read, Grep\n---\n',
        'utf8',
      )
      mkdirSync(path.join(skillsDir, 'valid-alias'))
      writeFileSync(
        path.join(skillsDir, 'valid-alias', 'SKILL.md'),
        '---\nallowed-tools: Edit\nmodel: haiku\n---\n',
        'utf8',
      )
      mkdirSync(path.join(skillsDir, 'valid-id'))
      writeFileSync(
        path.join(skillsDir, 'valid-id', 'SKILL.md'),
        `---\nallowed-tools: Write\nmodel: ${FLOOR_MODEL}\n---\n`,
        'utf8',
      )

      mockState.debugCalls.length = 0
      await main()
      assert.equal(mockState.debugCalls.length, 1)
      assert.match(
        String(mockState.debugCalls[0]?.args[0]),
        /Every mutating vowen skill declares a canonical model/,
      )
      assert.equal(process.exitCode, undefined)

      // 3. Add missing-model and off-canonical-model offenders -> error + exitCode = 1.
      mkdirSync(path.join(skillsDir, 'missing-model'))
      writeFileSync(
        path.join(skillsDir, 'missing-model', 'SKILL.md'),
        '---\nallowed-tools: Edit\n---\n',
        'utf8',
      )
      mkdirSync(path.join(skillsDir, 'stale-model'))
      writeFileSync(
        path.join(skillsDir, 'stale-model', 'SKILL.md'),
        '---\nallowed-tools: Bash(git commit:*)\nmodel: claude-1-legacy\n---\n',
        'utf8',
      )

      await main()
      const errOut = stderrChunks.join('')
      assert.match(
        errOut,
        /Mutating vowen skills without a canonical model: tier \(2\)/,
      )
      assert.match(errOut, /missing-model — no model: declared/)
      assert.match(
        errOut,
        /stale-model — model 'claude-1-legacy' is off-canonical/,
      )
      assert.equal(process.exitCode, 1)
    } finally {
      process.exitCode = prevExitCode
      stderrMock.mock.restore()
    }
  })
})
