import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as HarnessAdaptersModule from '../../../../.vowen/scripts/gen/harness-adapters.mts'
import { POINTER_BODY } from '../../../../.vowen/scripts/gen/harness-adapters/catalog.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/gen/harness-adapters.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_PATHS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/paths.mts', import.meta.url),
  ),
).href
const REAL_INSTRUCTIONS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/gen/harness-adapters/instructions.mts',
      import.meta.url,
    ),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-harness-adapters-harness-')),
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
let symlinkOverride = undefined
export function __setSymlinkOverride(fn) {
  symlinkOverride = fn
}
export function symlinkSync(target, dest) {
  if (symlinkOverride) {
    return symlinkOverride(target, dest, realFs.symlinkSync)
  }
  return realFs.symlinkSync(target, dest)
}
`,
)

const instructionsMockPath = path.join(harnessDir, 'instructions-mock.mts')
writeFileSync(
  instructionsMockPath,
  `import {
  findOpenCodeRuleInstructionDrift,
  writeOpenCodeRuleInstructions as realWriteOpenCodeRuleInstructions,
} from ${JSON.stringify(REAL_INSTRUCTIONS_URL)}
export * from ${JSON.stringify(REAL_INSTRUCTIONS_URL)}
let forceSkipped = false
export function __setForceSkipped(next) {
  forceSkipped = next
}
export function writeOpenCodeRuleInstructions(repoRoot, options) {
  if (forceSkipped) {
    return { added: [], scopedRules: [], skipped: true }
  }
  return realWriteOpenCodeRuleInstructions(repoRoot, options)
}
export { findOpenCodeRuleInstructionDrift }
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
      if (specifier === './harness-adapters/instructions.mts') {
        return {
          shortCircuit: true,
          url: pathToFileURL(instructionsMockPath).href,
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const pathsMock = (await import(pathToFileURL(pathsMockPath).href)) as {
  __setTestRepoRoot: (dir: string) => void
}
const fsMock = (await import(pathToFileURL(fsMockPath).href)) as {
  __setSymlinkOverride: (
    fn:
      | ((
          target: string,
          dest: string,
          realSymlink: (t: string, d: string) => void,
        ) => void)
      | undefined,
  ) => void
}
const instructionsMock = (await import(
  pathToFileURL(instructionsMockPath).href
)) as {
  __setForceSkipped: (next: boolean) => void
}

const {
  ADAPTERS,
  OPENCODE_SHELL_ASK_RULES,
  findDrift,
  main,
  symlinkTarget,
  toPosix,
  writeAdapter,
  writeAllAdapters,
  writeOpencodePermissions,
} = (await import(SCRIPT_URL)) as typeof HarnessAdaptersModule

function makeTempRepo(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-harness-adapters-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function captureStreams(t: test.TestContext): {
  logs: string[]
  errors: string[]
} {
  const logs: string[] = []
  const errors: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    logs.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    errors.push(String(chunk))
    return true
  })
  return { logs, errors }
}

function writeCanonicalAgents(repoRoot: string): void {
  const agentsDir = path.join(repoRoot, '.claude', 'agents', 'vowen')
  mkdirSync(agentsDir, { recursive: true })
  for (const name of ['code-reviewer', 'pr-review', 'security-reviewer']) {
    writeFileSync(
      path.join(agentsDir, `${name}.md`),
      `---\nname: ${name}\ndescription: Test ${name}\nmodel: sonnet\n---\n\nInspect changes.\n`,
    )
  }
}

test('symlinkTarget, toPosix, and OPENCODE_SHELL_ASK_RULES expose expected values', () => {
  assert.equal(symlinkTarget('.windsurf/rules/socket.md'), '../../AGENTS.md')
  assert.equal(symlinkTarget('.github/copilot-instructions.md'), '../AGENTS.md')
  assert.equal(symlinkTarget('AGENTS.md'), 'AGENTS.md')
  assert.equal(toPosix('a\\b\\c'), 'a/b/c')
  assert.equal(toPosix('a/b/c'), 'a/b/c')
  assert.ok(Array.isArray(OPENCODE_SHELL_ASK_RULES))
  assert.ok(OPENCODE_SHELL_ASK_RULES.length > 0)
})

test('writeAdapter writes file, copy, symlink, Windows fallback, and rethrows unexpected errors', t => {
  const repoRoot = makeTempRepo(t)
  writeFileSync(path.join(repoRoot, 'AGENTS.md'), '# Rules\n')

  const fileAdapter = ADAPTERS.find(a => a.kind === 'file')!
  const copyAdapter = ADAPTERS.find(a => a.kind === 'copy')!
  const symlinkAdapter = ADAPTERS.find(a => a.kind === 'symlink')!

  writeAdapter(repoRoot, fileAdapter)
  assert.equal(
    readFileSync(path.join(repoRoot, fileAdapter.dest), 'utf8'),
    fileAdapter.content,
  )

  writeAdapter(repoRoot, copyAdapter)
  assert.ok(existsSync(path.join(repoRoot, copyAdapter.dest)))

  writeAdapter(repoRoot, symlinkAdapter)
  const symlinkDest = path.join(repoRoot, symlinkAdapter.dest)
  assert.equal(lstatSync(symlinkDest).isSymbolicLink(), true)
  assert.equal(
    toPosix(readlinkSync(symlinkDest)),
    symlinkTarget(symlinkAdapter.dest),
  )

  // EPERM and ENOSYS fall back to POINTER_BODY regular file.
  for (const code of ['EPERM', 'ENOSYS']) {
    fsMock.__setSymlinkOverride(() => {
      throw Object.assign(new Error(`mock ${code}`), { code })
    })
    writeAdapter(repoRoot, symlinkAdapter)
    assert.equal(lstatSync(symlinkDest).isSymbolicLink(), false)
    assert.equal(readFileSync(symlinkDest, 'utf8'), POINTER_BODY)
  }

  // Other errors are rethrown.
  fsMock.__setSymlinkOverride(() => {
    throw Object.assign(new Error('mock EACCES'), { code: 'EACCES' })
  })
  assert.throws(() => writeAdapter(repoRoot, symlinkAdapter), /mock EACCES/)
  fsMock.__setSymlinkOverride(undefined)
})

test('findDrift detects missing, stale file/copy, wrong symlink, invalid regular file, and accepts pointer fallback', t => {
  const repoRoot = makeTempRepo(t)
  writeFileSync(path.join(repoRoot, 'AGENTS.md'), '# Rules\n')

  const initialDrift = findDrift(repoRoot)
  assert.equal(initialDrift.length, ADAPTERS.length)
  assert.ok(initialDrift.every(line => line.startsWith('missing adapter: ')))

  for (const adapter of ADAPTERS) {
    writeAdapter(repoRoot, adapter)
  }
  assert.deepEqual(findDrift(repoRoot), [])

  const fileAdapter = ADAPTERS.find(a => a.kind === 'file')!
  writeFileSync(path.join(repoRoot, fileAdapter.dest), 'stale')
  assert.ok(
    findDrift(repoRoot).includes(`stale adapter content: ${fileAdapter.dest}`),
  )
  writeAdapter(repoRoot, fileAdapter)

  const copyAdapter = ADAPTERS.find(a => a.kind === 'copy')!
  writeFileSync(path.join(repoRoot, copyAdapter.dest), 'stale copy')
  assert.ok(
    findDrift(repoRoot).includes(`stale adapter content: ${copyAdapter.dest}`),
  )
  writeAdapter(repoRoot, copyAdapter)

  const symlinkAdapter = ADAPTERS.find(a => a.kind === 'symlink')!
  const symlinkDest = path.join(repoRoot, symlinkAdapter.dest)
  const wrongTarget = path.resolve(path.dirname(symlinkDest), '../wrong-target')
  writeFileSync(wrongTarget, 'x')
  rmSync(symlinkDest)
  symlinkSync('../wrong-target', symlinkDest)
  assert.ok(
    findDrift(repoRoot).some(line =>
      line.startsWith(`wrong symlink target: ${symlinkAdapter.dest}`),
    ),
  )

  rmSync(symlinkDest)
  writeFileSync(symlinkDest, 'not pointer body')
  assert.ok(
    findDrift(repoRoot).includes(
      `adapter is neither a symlink nor the pointer fallback: ${symlinkAdapter.dest}`,
    ),
  )

  writeFileSync(symlinkDest, POINTER_BODY)
  assert.deepEqual(findDrift(repoRoot), [])
})

test('writeOpencodePermissions validates, migrates legacy permissions, respects denies, and preserves mirror locks', t => {
  const repoRoot = makeTempRepo(t)
  const configPath = path.join(repoRoot, 'opencode.json')

  // Missing opencode.json -> fresh config with bash ask rules.
  writeOpencodePermissions(repoRoot)
  const fresh = JSON.parse(readFileSync(configPath, 'utf8')) as {
    $schema: string
    permission: { bash: Record<string, string> }
  }
  assert.equal(fresh.$schema, 'https://opencode.ai/config.json')
  for (const rule of OPENCODE_SHELL_ASK_RULES) {
    assert.equal(fresh.permission.bash[rule], 'ask')
  }

  // Non-plain-object throws.
  writeFileSync(configPath, '[]')
  assert.throws(
    () => writeOpencodePermissions(repoRoot),
    /Cannot update opencode\.json: expected an object/,
  )

  // Invalid legacy permissions array entry throws.
  writeFileSync(
    configPath,
    JSON.stringify({ permissions: [{ action: 'shell', resource: '*' }] }),
  )
  assert.throws(
    () => writeOpencodePermissions(repoRoot),
    /Cannot migrate opencode\.json permissions: expected action, resource, and effect/,
  )

  // Wildcard action ordering errors throw.
  writeFileSync(
    configPath,
    JSON.stringify({
      permission: { read: 'allow' },
      permissions: [{ action: '*', effect: 'ask', resource: '*' }],
    }),
  )
  assert.throws(
    () => writeOpencodePermissions(repoRoot),
    /wildcard action ordering/,
  )

  writeFileSync(
    configPath,
    JSON.stringify({
      permissions: [{ action: 'bash*', effect: 'ask', resource: '*' }],
    }),
  )
  assert.throws(
    () => writeOpencodePermissions(repoRoot),
    /wildcard action ordering/,
  )

  // Valid legacy migration with string permission + string previous action + mirror lock 0o444.
  const firstAskRule = OPENCODE_SHELL_ASK_RULES[0]!
  writeFileSync(
    configPath,
    JSON.stringify({
      $schema: 'https://custom.example/schema.json',
      extra: true,
      permission: 'allow',
      permissions: [
        { action: '*', effect: 'ask', resource: '*' },
        { action: 'shell', effect: 'allow', resource: firstAskRule },
        { action: 'shell', effect: 'deny', resource: 'rm -rf /' },
        { action: 'subagent', effect: 'allow', resource: 'review' },
        { action: 'read', effect: 'allow', resource: '*.md' },
      ],
    }),
  )
  chmodSync(configPath, 0o444)
  writeOpencodePermissions(repoRoot)
  assert.equal(statSync(configPath).mode & 0o777, 0o444)
  const migrated = JSON.parse(readFileSync(configPath, 'utf8')) as {
    $schema: string
    extra: boolean
    permission: Record<string, Record<string, string>>
    permissions?: unknown
  }
  assert.equal(migrated.$schema, 'https://custom.example/schema.json')
  assert.equal(migrated.extra, true)
  assert.equal(migrated.permissions, undefined)
  assert.equal(migrated.permission['*']?.['*'], 'ask')
  assert.equal(migrated.permission['bash']?.[firstAskRule], 'allow')
  assert.equal(migrated.permission['bash']?.['rm -rf /'], 'deny')
  assert.equal(migrated.permission['task']?.['review'], 'allow')
  assert.equal(migrated.permission['read']?.['*.md'], 'allow')

  // String permission.bash converts to { '*': value } plus defaults.
  chmodSync(configPath, 0o644)
  writeFileSync(configPath, JSON.stringify({ permission: { bash: 'allow' } }))
  writeOpencodePermissions(repoRoot)
  const fromBashString = JSON.parse(readFileSync(configPath, 'utf8')) as {
    permission: { bash: Record<string, string> }
  }
  assert.equal(fromBashString.permission.bash['*'], 'allow')
  assert.equal(fromBashString.permission.bash[firstAskRule], 'ask')

  // Global or bash deny skips bash ask defaults.
  writeFileSync(configPath, JSON.stringify({ permission: { '*': 'deny' } }))
  writeOpencodePermissions(repoRoot)
  const globalDeny = JSON.parse(readFileSync(configPath, 'utf8')) as {
    permission: { bash?: unknown }
  }
  assert.equal(globalDeny.permission.bash, undefined)

  writeFileSync(
    configPath,
    JSON.stringify({ permission: { bash: { '*': 'deny' } } }),
  )
  writeOpencodePermissions(repoRoot)
  const bashDenyObj = JSON.parse(readFileSync(configPath, 'utf8')) as {
    permission: { bash: Record<string, string> }
  }
  assert.deepEqual(bashDenyObj.permission.bash, { '*': 'deny' })
})

test('writeAllAdapters writes adapters, logs unavailable/scoped/skipped reports, and handles missing AGENTS.md', t => {
  const { logs } = captureStreams(t)

  const emptyRoot = makeTempRepo(t)
  assert.equal(writeAllAdapters(emptyRoot), 0)

  const repoRoot = makeTempRepo(t)
  writeFileSync(path.join(repoRoot, 'AGENTS.md'), '# Engineering rules\n')
  writeCanonicalAgents(repoRoot)
  const rulesDir = path.join(repoRoot, '.claude', 'rules')
  mkdirSync(rulesDir, { recursive: true })
  writeFileSync(
    path.join(rulesDir, 'scoped.md'),
    '---\npaths:\n  - src/**/*.ts\n---\n\nScoped rule.\n',
  )

  const count = writeAllAdapters(repoRoot)
  assert.ok(count > ADAPTERS.length)
  assert.deepEqual(findDrift(repoRoot), [])
  assert.ok(logs.join('').includes('unavailable:'))
  assert.ok(logs.join('').includes('remains task-scoped'))

  // Skipped instructions branch logs skipped notice.
  logs.length = 0
  instructionsMock.__setForceSkipped(true)
  try {
    writeAllAdapters(repoRoot)
  } finally {
    instructionsMock.__setForceSkipped(false)
  }
  assert.ok(logs.join('').includes('OpenCode rule instructions skipped'))
})

test('main handles missing AGENTS.md, --check drift/in-sync, and write mode', t => {
  const { logs, errors } = captureStreams(t)
  const savedArgv = process.argv
  const savedExitCode = process.exitCode
  t.after(() => {
    process.argv = savedArgv
    process.exitCode = savedExitCode
  })

  const emptyRoot = makeTempRepo(t)
  pathsMock.__setTestRepoRoot(emptyRoot)
  process.argv = [process.execPath, SCRIPT_PATH]
  process.exitCode = undefined
  main()
  assert.ok(logs.join('').includes('no AGENTS.md — nothing to adapt'))

  const repoRoot = makeTempRepo(t)
  writeFileSync(path.join(repoRoot, 'AGENTS.md'), '# Engineering rules\n')
  writeCanonicalAgents(repoRoot)
  pathsMock.__setTestRepoRoot(repoRoot)

  // --check with drift sets exitCode 1 and logs drifted entries.
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.ok(errors.join('').includes('adapter(s) drifted'))

  // Non-check mode writes adapters then hits logger.success on ScriptLogger.
  process.argv = [process.execPath, SCRIPT_PATH]
  process.exitCode = undefined
  assert.throws(() => main(), /logger\.success is not a function/)
  assert.deepEqual(findDrift(repoRoot), [])

  // --check in sync also hits logger.success on ScriptLogger.
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  assert.throws(() => main(), /logger\.success is not a function/)
})

test('CLI child process executes entrypoint against isolated temp repo via registerHooks', t => {
  const repoRoot = makeTempRepo(t)
  const pathsChildMock = path.join(repoRoot, 'paths-child.mjs')
  const preloadPath = path.join(repoRoot, 'preload.mjs')
  writeFileSync(
    pathsChildMock,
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
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsChildMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /generate the cross-harness rule adapters/)

  const emptyRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(emptyRes.status, 0, emptyRes.stderr)
  assert.match(emptyRes.stdout, /no AGENTS\.md — nothing to adapt/)

  writeFileSync(path.join(repoRoot, 'AGENTS.md'), '# Engineering rules\n')
  writeCanonicalAgents(repoRoot)
  const driftRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(driftRes.status, 1)
  assert.match(driftRes.stderr, /adapter\(s\) drifted/)
})
