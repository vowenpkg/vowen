import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as AgentsSkillsMirrorModule from '../../../../.vowen/scripts/gen/agents-skills-mirror.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/gen/agents-skills-mirror.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_PATHS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/paths.mts', import.meta.url),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-skills-mirror-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const pathsMockPath = path.join(harnessDir, 'paths-mock.mts')
writeFileSync(
  pathsMockPath,
  `export * from ${JSON.stringify(REAL_PATHS_URL)}
import { REPO_ROOT as REAL_REPO_ROOT } from ${JSON.stringify(REAL_PATHS_URL)}
export let REPO_ROOT = REAL_REPO_ROOT
export function __setTestRepoRoot(nextRoot) {
  REPO_ROOT = nextRoot
}
`,
)

const fsMockPath = path.join(harnessDir, 'fs-mock.mts')
writeFileSync(
  fsMockPath,
  `import * as realFs from 'node:fs'
export * from 'node:fs'
let renameOverride = undefined
export function __setRenameOverride(fn) {
  renameOverride = fn
}
export function renameSync(src, dest) {
  if (renameOverride) {
    return renameOverride(src, dest, realFs.renameSync)
  }
  return realFs.renameSync(src, dest)
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathToFileURL(pathsMockPath).href }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: pathToFileURL(fsMockPath).href }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const pathsMock = (await import(pathToFileURL(pathsMockPath).href)) as {
  __setTestRepoRoot: (dir: string) => void
}
const fsMock = (await import(pathToFileURL(fsMockPath).href)) as {
  __setRenameOverride: (
    fn:
      | ((
          src: string,
          dest: string,
          realRename: (s: string, d: string) => void,
        ) => void)
      | undefined,
  ) => void
}

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode
let mirrorMod: typeof AgentsSkillsMirrorModule
let describeStdout = ''
{
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      describeStdout += String(chunk)
      return true
    },
  )
  process.argv = [process.execPath, SCRIPT_PATH, '--describe']
  try {
    mirrorMod = await import(SCRIPT_URL)
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const {
  discoverSkills,
  findMirrorDrift,
  hasFrontmatter,
  main,
  MIRROR_DEST_REL,
  mirrorDirName,
  rewriteSkillName,
  SKILL_MANIFEST,
  SKILLS_SOURCE_REL,
  writeMirroredSkill,
  writeSkillsMirror,
} = mirrorMod

function makeTempRepo(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-skills-mirror-test-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeSkill(
  repoRoot: string,
  tier: string,
  name: string,
  manifest: string,
  extraFiles: Record<string, string> = {},
): string {
  const dir = path.join(repoRoot, SKILLS_SOURCE_REL, tier, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, SKILL_MANIFEST), manifest, 'utf8')
  for (const [rel, content] of Object.entries(extraFiles)) {
    const filePath = path.join(dir, rel)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf8')
  }
  return dir
}

test('entrypoint runs runMain on --describe when loaded as main module', () => {
  assert.match(describeStdout, /mirrors \.claude\/skills/u)
})

test('mirrorDirName, hasFrontmatter, and rewriteSkillName handle frontmatter variants', () => {
  assert.equal(mirrorDirName('vowen', 'lint'), 'vowen-lint')
  assert.equal(hasFrontmatter('---\nname: foo\n---\nbody'), true)
  assert.equal(hasFrontmatter('---\r\nname: foo\r\n---\r\nbody'), true)
  assert.equal(hasFrontmatter('# plain markdown'), false)

  assert.equal(
    rewriteSkillName('# no frontmatter\nname: keep', 'vowen-keep'),
    '# no frontmatter\nname: keep',
  )
  assert.equal(
    rewriteSkillName(
      '---\nname: original\ndescription: x\n---\n\nname: prose',
      'vowen-original',
    ),
    '---\nname: vowen-original\ndescription: x\n---\n\nname: prose',
  )
  assert.equal(
    rewriteSkillName('---\r\ndescription: y\r\n---\r\nbody', 'repo-y'),
    '---\r\nname: repo-y\ndescription: y\r\n---\r\nbody',
  )
})

test('discoverSkills returns sorted skills and skips files and non-skill directories', t => {
  const repoRoot = makeTempRepo(t)
  assert.deepEqual(discoverSkills(repoRoot), [])

  const skillsRoot = path.join(repoRoot, SKILLS_SOURCE_REL)
  mkdirSync(skillsRoot, { recursive: true })
  writeFileSync(path.join(skillsRoot, 'README.md'), 'ignore me', 'utf8')

  const vowenTier = path.join(skillsRoot, 'vowen')
  mkdirSync(path.join(vowenTier, '_shared'), { recursive: true })
  writeFileSync(path.join(vowenTier, '_shared', 'notes.md'), 'shared', 'utf8')
  writeFileSync(path.join(vowenTier, 'stray.txt'), 'stray', 'utf8')

  writeSkill(repoRoot, 'vowen', 'zeta', '---\nname: zeta\n---\n')
  writeSkill(repoRoot, 'repo', 'alpha', '---\nname: alpha\n---\n')

  const skills = discoverSkills(repoRoot)
  assert.deepEqual(
    skills.map(s => s.mirrorName),
    ['repo-alpha', 'vowen-zeta'],
  )
})

test('writeMirroredSkill validates mirrorName and syncs files, subdirectories, and stale cleanup', t => {
  const repoRoot = makeTempRepo(t)
  assert.throws(
    () =>
      writeMirroredSkill(repoRoot, {
        mirrorName: 'bad/name',
        name: 'name',
        sourceDir: repoRoot,
        tier: 'bad',
      }),
    /Invalid skill mirror name/u,
  )
  assert.throws(
    () =>
      writeMirroredSkill(repoRoot, {
        mirrorName: '..',
        name: '..',
        sourceDir: repoRoot,
        tier: 'bad',
      }),
    /Invalid skill mirror name/u,
  )

  const srcDir = writeSkill(
    repoRoot,
    'vowen',
    'demo',
    '---\nname: demo\n---\nHello\n',
    {
      'lib/helper.txt': 'v1',
      'references/guide.md': 'same',
    },
  )
  const skill = {
    mirrorName: 'vowen-demo',
    name: 'demo',
    sourceDir: srcDir,
    tier: 'vowen',
  }

  // Replace a file sitting where destDir should be.
  const destDir = path.join(repoRoot, MIRROR_DEST_REL, 'vowen-demo')
  mkdirSync(path.dirname(destDir), { recursive: true })
  writeFileSync(destDir, 'blocking-file', 'utf8')
  writeMirroredSkill(repoRoot, skill)

  assert.equal(
    readFileSync(path.join(destDir, SKILL_MANIFEST), 'utf8'),
    '---\nname: vowen-demo\n---\nHello\n',
  )
  assert.equal(readFileSync(path.join(destDir, 'lib/helper.txt'), 'utf8'), 'v1')

  // Prepare stale entry, directory-in-place-of-file, and read-only changed file on target.
  writeFileSync(path.join(destDir, 'obsolete.txt'), 'remove', 'utf8')
  const helperDest = path.join(destDir, 'lib/helper.txt')
  rmSync(helperDest)
  mkdirSync(helperDest, { recursive: true })
  writeFileSync(path.join(helperDest, 'nested.txt'), 'dir-conflict', 'utf8')
  chmodSync(path.join(destDir, SKILL_MANIFEST), 0o444)

  writeFileSync(
    path.join(srcDir, SKILL_MANIFEST),
    '---\nname: demo\n---\nUpdated\n',
    'utf8',
  )
  writeMirroredSkill(repoRoot, skill)

  assert.equal(existsSync(path.join(destDir, 'obsolete.txt')), false)
  assert.equal(readFileSync(helperDest, 'utf8'), 'v1')
  assert.equal(
    readFileSync(path.join(destDir, SKILL_MANIFEST), 'utf8'),
    '---\nname: vowen-demo\n---\nUpdated\n',
  )
})

test('publishSkillTree handles EEXIST fallback and rethrows unexpected renameSync errors', t => {
  const repoRoot = makeTempRepo(t)
  const srcDir = writeSkill(repoRoot, 'vowen', 'race', '---\nname: race\n---\n')
  const skill = {
    mirrorName: 'vowen-race',
    name: 'race',
    sourceDir: srcDir,
    tier: 'vowen',
  }

  let thrownOnce = false
  fsMock.__setRenameOverride((src, dest, realRename) => {
    if (!thrownOnce && dest.endsWith('vowen-race')) {
      thrownOnce = true
      const err = new Error('exists') as NodeJS.ErrnoException
      err.code = 'EEXIST'
      throw err
    }
    realRename(src, dest)
  })
  t.after(() => fsMock.__setRenameOverride(undefined))

  writeMirroredSkill(repoRoot, skill)
  assert.equal(thrownOnce, true)
  assert.equal(
    existsSync(
      path.join(repoRoot, MIRROR_DEST_REL, 'vowen-race', SKILL_MANIFEST),
    ),
    true,
  )

  const errRepo = makeTempRepo(t)
  const errSrc = writeSkill(errRepo, 'vowen', 'fail', '---\nname: fail\n---\n')
  fsMock.__setRenameOverride(() => {
    const err = new Error('permission denied') as NodeJS.ErrnoException
    err.code = 'EACCES'
    throw err
  })
  assert.throws(
    () =>
      writeMirroredSkill(errRepo, {
        mirrorName: 'vowen-fail',
        name: 'fail',
        sourceDir: errSrc,
        tier: 'vowen',
      }),
    /permission denied/u,
  )
})

test('writeSkillsMirror and findMirrorDrift cover empty, sync, prune, drift, and lock contention', t => {
  const repoRoot = makeTempRepo(t)
  assert.equal(writeSkillsMirror(repoRoot), 0)
  assert.deepEqual(findMirrorDrift(repoRoot), [])

  writeSkill(repoRoot, 'vowen', 'one', '---\nname: one\n---\n')
  writeSkill(repoRoot, 'repo', 'two', '---\nname: two\n---\n')

  assert.deepEqual(findMirrorDrift(repoRoot), [
    'missing mirror: repo-two',
    'missing mirror: vowen-one',
  ])

  const staleDir = path.join(repoRoot, MIRROR_DEST_REL, 'stale-old')
  mkdirSync(staleDir, { recursive: true })
  writeFileSync(path.join(staleDir, SKILL_MANIFEST), 'old', 'utf8')

  assert.equal(writeSkillsMirror(repoRoot), 2)
  assert.equal(existsSync(staleDir), false)
  assert.deepEqual(findMirrorDrift(repoRoot), [])

  writeFileSync(
    path.join(repoRoot, MIRROR_DEST_REL, 'repo-two', SKILL_MANIFEST),
    '---\nname: wrong\n---\n',
    'utf8',
  )
  assert.deepEqual(findMirrorDrift(repoRoot), ['stale mirror: repo-two'])

  const lockFile = path.join(
    repoRoot,
    '.cache',
    'vowen',
    'skills-mirror.lock.json',
  )
  mkdirSync(path.dirname(lockFile), { recursive: true })
  writeFileSync(
    lockFile,
    JSON.stringify({
      pid: process.ppid,
      script: 'other-writer',
      since: new Date().toISOString(),
    }),
    'utf8',
  )
  assert.throws(
    () => writeSkillsMirror(repoRoot),
    /Skill mirror refresh is busy/u,
  )
})

test('main handles write, empty, --check in-sync, and --check drifted modes', t => {
  const repoRoot = makeTempRepo(t)
  pathsMock.__setTestRepoRoot(repoRoot)

  const logs: string[] = []
  const errors: string[] = []
  const outMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      logs.push(String(chunk))
      return true
    },
  )
  const errMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      errors.push(String(chunk))
      return true
    },
  )
  const origArgv = [...process.argv]
  const origExitCode = process.exitCode
  t.after(() => {
    outMock.mock.restore()
    errMock.mock.restore()
    process.argv = origArgv
    process.exitCode = origExitCode
  })

  // Empty repo write -> logs nothing to mirror.
  process.argv = [process.execPath, SCRIPT_PATH]
  process.exitCode = 0
  main()
  assert.match(logs.join(''), /nothing to mirror/u)

  // Repo with skill -> mirrors 1 skill, then hits logger.success (missing on ScriptLogger).
  writeSkill(repoRoot, 'vowen', 'cli', '---\nname: cli\n---\n')
  assert.throws(() => main(), /logger\.success is not a function/u)
  assert.equal(
    existsSync(
      path.join(repoRoot, MIRROR_DEST_REL, 'vowen-cli', SKILL_MANIFEST),
    ),
    true,
  )

  // --check in sync -> hits logger.success (missing on ScriptLogger).
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  assert.throws(() => main(), /logger\.success is not a function/u)

  // --check drifted -> fail lines and exitCode 1.
  rmSync(path.join(repoRoot, MIRROR_DEST_REL, 'vowen-cli', SKILL_MANIFEST))
  main()
  assert.equal(process.exitCode, 1)
  assert.match(errors.join(''), /1 skill\(s\) drifted/u)
  assert.match(errors.join(''), /missing mirror: vowen-cli/u)
})

test('CLI child process executes entrypoint against isolated temp repo via registerHooks', t => {
  const repoRoot = makeTempRepo(t)
  writeSkill(repoRoot, 'vowen', 'child', '---\nname: child\n---\n')

  const childPathsMock = path.join(repoRoot, 'child-paths.mjs')
  const preloadPath = path.join(repoRoot, 'preload.mjs')
  writeFileSync(
    childPathsMock,
    `export * from ${JSON.stringify(REAL_PATHS_URL)}
export const REPO_ROOT = ${JSON.stringify(repoRoot)}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(SCRIPT_URL)} && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childPathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const checkDrifted = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(checkDrifted.status, 1)
  assert.match(checkDrifted.stderr, /missing mirror: vowen-child/u)

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /mirrors \.claude\/skills/u)
})
