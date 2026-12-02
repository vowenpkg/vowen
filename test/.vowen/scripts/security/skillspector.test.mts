import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync as realExistsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {
  lstat as realLstat,
  readdir as realReaddir,
  realpath as realRealpath,
} from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { Dirent, Stats } from 'node:fs'

interface SkillspectorMockState {
  existsSync: typeof realExistsSync
  lstat: typeof realLstat
  readdir: typeof realReaddir
  realpath: typeof realRealpath
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/security/skillspector.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.skillspector.mocks')

const state: SkillspectorMockState = {
  existsSync: realExistsSync,
  lstat: realLstat,
  readdir: realReaddir,
  realpath: realRealpath,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillspector.mocks')]
export function existsSync(targetPath) {
  return state.existsSync(targetPath)
}
`)

const FS_PROMISES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillspector.mocks')]
export function lstat(targetPath, options) {
  return state.lstat(targetPath, options)
}
export function readdir(targetPath, options) {
  return state.readdir(targetPath, options)
}
export function realpath(targetPath, options) {
  return state.realpath(targetPath, options)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: FS_PROMISES_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
})

const { discoverSkillDirectories, parseSkillSpectorRuns } =
  await import('../../../../.vowen/scripts/security/skillspector.mts')

function restoreFsMocks(): void {
  state.existsSync = realExistsSync
  state.lstat = realLstat
  state.readdir = realReaddir
  state.realpath = realRealpath
}

function makeDirent(
  name: string,
  kind: 'dir' | 'file' | 'symlink',
): Dirent<string> {
  return {
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isDirectory: () => kind === 'dir',
    isFIFO: () => false,
    isFile: () => kind === 'file',
    isSocket: () => false,
    isSymbolicLink: () => kind === 'symlink',
    name,
    parentPath: '',
    path: '',
  } as Dirent<string>
}

test('discoverSkillDirectories handles missing, non-directory, symlink, and valid skill trees', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'skillspector-test-'))
  let unreadableDir = ''
  t.after(() => {
    restoreFsMocks()
    if (unreadableDir && realExistsSync(unreadableDir)) {
      chmodSync(unreadableDir, 0o755)
    }
    rmSync(dir, { recursive: true, force: true })
  })

  const missing = path.join(dir, 'missing')
  assert.deepEqual(await discoverSkillDirectories(missing), {
    directories: [],
    incomplete: [],
  })

  const rootFile = path.join(dir, 'not-a-dir')
  writeFileSync(rootFile, 'hi')
  assert.deepEqual(await discoverSkillDirectories(rootFile), {
    directories: [],
    incomplete: [`${rootFile}: skills root is not a directory`],
  })

  const rootTarget = path.join(dir, 'target-dir')
  mkdirSync(rootTarget)
  const rootLink = path.join(dir, 'root-link')
  symlinkSync(rootTarget, rootLink)
  assert.deepEqual(await discoverSkillDirectories(rootLink), {
    directories: [],
    incomplete: [`${rootLink}: skills root is not a directory`],
  })

  const root = path.join(dir, 'skills')
  mkdirSync(root)
  const skillB = path.join(root, 'b-skill')
  const skillA = path.join(root, 'a-skill')
  const nestedSkill = path.join(skillA, 'nested')
  const gitDir = path.join(root, '.git')
  const nodeModulesDir = path.join(root, 'node_modules')
  unreadableDir = path.join(root, 'unreadable')
  const symlinkChild = path.join(root, 'linked-skill')

  mkdirSync(skillB)
  writeFileSync(path.join(skillB, 'SKILL.md'), '# B')
  mkdirSync(skillA)
  writeFileSync(path.join(skillA, 'SKILL.md'), '# A')
  mkdirSync(nestedSkill)
  writeFileSync(path.join(nestedSkill, 'SKILL.md'), '# Nested')
  mkdirSync(gitDir)
  writeFileSync(path.join(gitDir, 'SKILL.md'), '# Git')
  mkdirSync(nodeModulesDir)
  writeFileSync(path.join(nodeModulesDir, 'SKILL.md'), '# NodeModules')
  mkdirSync(unreadableDir)
  chmodSync(unreadableDir, 0o000)
  symlinkSync(skillB, symlinkChild)

  const canonicalRoot = await realRealpath(root)
  const result = await discoverSkillDirectories(root)
  assert.deepEqual(result.directories, [
    path.join(canonicalRoot, 'a-skill'),
    path.join(canonicalRoot, 'a-skill', 'nested'),
    path.join(canonicalRoot, 'b-skill'),
  ])
  assert.deepEqual(result.incomplete, [
    `${path.join(canonicalRoot, 'linked-skill')}: symbolic links are not scanned`,
    `${path.join(canonicalRoot, 'unreadable')}: cannot read directory`,
  ])
})

test('discoverSkillDirectories handles lstat/realpath failures, symlink root, root escape, and safety limits', async t => {
  t.after(() => {
    restoreFsMocks()
  })

  // Root flagged as both directory and symlink by lstat
  state.existsSync = () => true
  state.lstat = (async () =>
    ({
      isDirectory: () => true,
      isSymbolicLink: () => true,
    }) as Stats) as typeof realLstat
  assert.deepEqual(await discoverSkillDirectories('/mock-symlink-root'), {
    directories: [],
    incomplete: ['/mock-symlink-root: skills root is a symbolic link'],
  })

  // lstat throws after existsSync returns true
  state.lstat = (async () => {
    throw new Error('EIO')
  }) as typeof realLstat
  assert.deepEqual(await discoverSkillDirectories('/mock-io-root'), {
    directories: [],
    incomplete: ['/mock-io-root: cannot inspect skills root'],
  })

  // realpath throws on root
  state.lstat = (async () =>
    ({
      isDirectory: () => true,
      isSymbolicLink: () => false,
    }) as Stats) as typeof realLstat
  state.realpath = (async () => {
    throw new Error('ENOENT')
  }) as typeof realRealpath
  assert.deepEqual(await discoverSkillDirectories('/mock-vanished-root'), {
    directories: [],
    incomplete: [],
  })

  // Path escapes canonical skills root
  state.realpath = (async (targetPath: Parameters<typeof realRealpath>[0]) => {
    const str = String(targetPath)
    if (str === '/mock-root/escaped') {
      return '/outside/escaped'
    }
    return str
  }) as typeof realRealpath
  state.readdir = (async (targetPath: Parameters<typeof realReaddir>[0]) => {
    const str = String(targetPath)
    if (str === '/mock-root') {
      return [makeDirent('escaped', 'dir')]
    }
    if (str === '/mock-root/escaped') {
      return [makeDirent('SKILL.md', 'file')]
    }
    return []
  }) as unknown as typeof realReaddir
  assert.deepEqual(await discoverSkillDirectories('/mock-root'), {
    directories: [],
    incomplete: ['/mock-root/escaped: path escapes skills root'],
  })

  // Skill count exceeds MAX_SKILLS (5000)
  state.realpath = (async (targetPath: Parameters<typeof realRealpath>[0]) =>
    String(targetPath)) as typeof realRealpath
  state.readdir = (async (targetPath: Parameters<typeof realReaddir>[0]) => {
    const str = String(targetPath)
    if (str === '/many-skills') {
      const entries: Array<Dirent<string>> = []
      for (let i = 0; i < 5001; i += 1) {
        entries.push(makeDirent(`skill-${i}`, 'dir'))
      }
      return entries
    }
    return [makeDirent('SKILL.md', 'file')]
  }) as unknown as typeof realReaddir
  const manyResult = await discoverSkillDirectories('/many-skills')
  assert.equal(manyResult.directories.length, 5000)
  assert.deepEqual(manyResult.incomplete, ['skill count exceeds 5000'])

  // Directory count exceeds MAX_SKILLS * 20 (100000)
  let rootChildren = 0
  state.readdir = (async (targetPath: Parameters<typeof realReaddir>[0]) => {
    const str = String(targetPath)
    if (str === '/many-dirs') {
      const entries: Array<Dirent<string>> = []
      for (let i = 0; i < 100_000; i += 1) {
        entries.push(makeDirent(`dir-${i}`, 'dir'))
      }
      rootChildren = entries.length
      return entries
    }
    return []
  }) as unknown as typeof realReaddir
  const manyDirsResult = await discoverSkillDirectories('/many-dirs')
  assert.equal(rootChildren, 100_000)
  assert.deepEqual(manyDirsResult, {
    directories: [],
    incomplete: ['directory count exceeds 100000'],
  })
})

test('parseSkillSpectorRuns parses valid findings, incomplete reports, and malformed inputs', () => {
  assert.deepEqual(parseSkillSpectorRuns('{bad-json'), [
    {
      message: 'SkillSpector returned malformed aggregate output',
      tool: 'skillspector',
    },
  ])

  assert.deepEqual(parseSkillSpectorRuns(JSON.stringify([])), [
    {
      message: 'SkillSpector returned malformed aggregate output',
      tool: 'skillspector',
    },
  ])

  assert.deepEqual(parseSkillSpectorRuns(JSON.stringify({ runs: 'nope' })), [
    {
      message: 'SkillSpector returned malformed aggregate output',
      tool: 'skillspector',
    },
  ])

  assert.deepEqual(
    parseSkillSpectorRuns(
      JSON.stringify({
        runs: [{ code: '0', output: '{}', skill: 'a' }],
      }),
    ),
    [
      {
        message: 'SkillSpector returned malformed aggregate output',
        tool: 'skillspector',
      },
    ],
  )

  assert.deepEqual(
    parseSkillSpectorRuns(
      JSON.stringify({
        incomplete: [123],
        runs: [],
      }),
    ),
    [
      {
        message: 'SkillSpector returned malformed discovery data',
        tool: 'skillspector',
      },
    ],
  )

  const aggregate = parseSkillSpectorRuns(
    JSON.stringify({
      incomplete: ['discovery warning'],
      runs: [
        { code: 0, output: 'not-json', skill: 'bad-json-skill' },
        { code: 0, output: '[]', skill: 'array-report-skill' },
        {
          code: 0,
          output: JSON.stringify({
            analysis_completeness: { is_complete: 'yes' },
            execution_successful: true,
            issues: [],
          }),
          skill: 'incomplete-shape-skill',
        },
        {
          code: 0,
          output: JSON.stringify({
            analysis_completeness: { is_complete: true },
            execution_successful: true,
            issues: ['not-an-object'],
          }),
          skill: 'bad-issue-type-skill',
        },
        {
          code: 0,
          output: JSON.stringify({
            analysis_completeness: { is_complete: true },
            execution_successful: true,
            issues: [{ message: '' }],
          }),
          skill: 'empty-message-skill',
        },
        {
          code: 1,
          output: JSON.stringify({
            analysis_completeness: { is_complete: true },
            execution_successful: true,
            issues: [
              {
                id: 'RULE-1',
                location: { file: 'SKILL.md', start_line: 12 },
                message: 'Primary message',
                severity: 'high',
              },
              {
                id: 42,
                location: 'invalid',
                severity: 99,
                title: 'Fallback title',
              },
              {
                location: { file: 123, start_line: 'bad' },
                title: 'Non-string location fields',
              },
            ],
          }),
          skill: 'valid-skill',
        },
        {
          code: 2,
          output: JSON.stringify({
            analysis_completeness: { is_complete: false },
            execution_successful: true,
            issues: [],
          }),
          skill: 'failed-and-incomplete-skill',
        },
      ],
    }),
  )

  assert.deepEqual(aggregate, [
    {
      message: 'SkillSpector returned invalid JSON for bad-json-skill',
      tool: 'skillspector',
    },
    {
      message: 'SkillSpector returned an invalid report for array-report-skill',
      tool: 'skillspector',
    },
    {
      message:
        'SkillSpector returned an incomplete report for incomplete-shape-skill',
      tool: 'skillspector',
    },
    {
      message:
        'SkillSpector returned a malformed issue for bad-issue-type-skill',
      tool: 'skillspector',
    },
    {
      message:
        'SkillSpector returned a malformed issue for empty-message-skill',
      tool: 'skillspector',
    },
    {
      file: 'SKILL.md',
      line: 12,
      message: 'Primary message',
      rule: 'RULE-1',
      severity: 'high',
      tool: 'skillspector',
    },
    {
      file: 'valid-skill',
      line: undefined,
      message: 'Fallback title',
      rule: undefined,
      severity: undefined,
      tool: 'skillspector',
    },
    {
      file: 'valid-skill',
      line: undefined,
      message: 'Non-string location fields',
      rule: undefined,
      severity: undefined,
      tool: 'skillspector',
    },
    {
      message: 'SkillSpector failed to scan failed-and-incomplete-skill',
      tool: 'skillspector',
    },
    {
      message:
        'SkillSpector coverage is incomplete for failed-and-incomplete-skill',
      tool: 'skillspector',
    },
    {
      message: 'discovery warning',
      tool: 'skillspector',
    },
  ])
})
