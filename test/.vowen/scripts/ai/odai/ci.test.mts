import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface CiMockState {
  availableParallelism?: (() => number) | undefined
  getuid?: (() => number) | null | undefined
  loadVowenConfig?:
    | (() => { value: Record<string, unknown> } | undefined)
    | undefined
  manifestJson?: string | undefined
  platform?: string | undefined
  arch?: string | undefined
  spawn?:
    | ((
        command: string,
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => Promise<{ code: number | null }>)
    | undefined
  stdoutWrite?: ((chunk: string) => boolean) | undefined
  totalmem?: (() => number) | undefined
}

const MOCK_KEY = Symbol.for('vowen.odai.ci.test.mocks')
const mockState: CiMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ODAI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai/odai')
const TARGET_PATH = path.join(ODAI_DIR, 'ci.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/paths.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/process/child-process.mts'),
).href
const MOCK_QUERY = '?odai-ci-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `node:fs${MOCK_QUERY}`,
    `
import * as realFs from 'node:fs'
export * from 'node:fs'
const state = globalThis[Symbol.for('vowen.odai.ci.test.mocks')]
export function readFileSync(filePath, options) {
  if (
    state.manifestJson !== undefined &&
    String(filePath).endsWith('image.generated.json')
  ) {
    return state.manifestJson
  }
  return realFs.readFileSync(filePath, options)
}
`,
  ],
  [
    `node:os${MOCK_QUERY}`,
    `
import realOs from 'node:os'
const state = globalThis[Symbol.for('vowen.odai.ci.test.mocks')]
const proxyOs = new Proxy(realOs, {
  get(target, prop, receiver) {
    if (prop === 'availableParallelism' && state.availableParallelism) {
      return state.availableParallelism
    }
    if (prop === 'totalmem' && state.totalmem) {
      return state.totalmem
    }
    const value = Reflect.get(target, prop, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
export default proxyOs
`,
  ],
  [
    `node:process${MOCK_QUERY}`,
    `
import realProcess from 'node:process'
const state = globalThis[Symbol.for('vowen.odai.ci.test.mocks')]
const proxyProcess = new Proxy(realProcess, {
  get(target, prop, receiver) {
    if (prop === 'platform' && state.platform !== undefined) {
      return state.platform
    }
    if (prop === 'arch' && state.arch !== undefined) {
      return state.arch
    }
    if (prop === 'getuid') {
      if (state.getuid === null) {
        return undefined
      }
      if (typeof state.getuid === 'function') {
        return state.getuid
      }
    }
    if (prop === 'stdout' && state.stdoutWrite) {
      return { write: state.stdoutWrite }
    }
    const value = Reflect.get(target, prop, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
export default proxyProcess
`,
  ],
  [
    `${PATHS_URL}${MOCK_QUERY}`,
    `
import * as realPaths from '${PATHS_URL}'
const state = globalThis[Symbol.for('vowen.odai.ci.test.mocks')]
export const REPO_ROOT = realPaths.REPO_ROOT
export function loadVowenConfig(repoRoot) {
  if (state.loadVowenConfig) {
    return state.loadVowenConfig(repoRoot)
  }
  return realPaths.loadVowenConfig(repoRoot)
}
`,
  ],
  [
    `${CHILD_PROCESS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.odai.ci.test.mocks')]
export async function spawn(command, args, options) {
  if (state.spawn) {
    return state.spawn(command, args, options)
  }
  return { code: 0 }
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (
        specifier === 'node:fs' ||
        specifier === 'node:os' ||
        specifier === 'node:process'
      ) {
        return { shortCircuit: true, url: `${specifier}${MOCK_QUERY}` }
      }
      const resolved = nextResolve(specifier, context)
      if (WRAPPERS.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPERS.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const {
  ODAI_IMAGE_MANIFEST,
  assertOdaiCiRunner,
  main,
  odaiContainerArguments,
  parseOdaiImageBinding,
  readOdaiImage,
  readOdaiImageBinding,
  resolveOdaiImage,
  resolveOdaiSetupImage,
  runOdaiCi,
  setupOdaiCi,
  validateOdaiImage,
} = await import('../../../../../.vowen/scripts/ai/odai/ci.mts')
const { REPO_ROOT } = await import('../../../../../.vowen/scripts/paths.mts')

const VALID_REVISION = 'a'.repeat(40)
const VALID_HASH = 'b'.repeat(64)
const VALID_DIGEST = 'c'.repeat(64)
const VALID_IMAGE = `ghcr.io/example-org/vowen/public/prebake/base/odai@sha256:${VALID_DIGEST}`

const ENV_KEYS = [
  'ODAI_PREBAKED_IMAGE',
  'ODAI_CI_SETUP_OPTIONAL',
  'GITHUB_OUTPUT',
  'GITHUB_ENV',
  'GITHUB_PATH',
  'RUNNER_TEMP',
  'ODAI_CI_SECCOMP',
] as const

function withEnvCleanup(t: { after: (fn: () => void) => void }) {
  const snapshot = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) {
    snapshot.set(
      key,
      Object.hasOwn(process.env, key) ? process.env[key] : undefined,
    )
    delete process.env[key]
  }
  t.after(() => {
    for (const key of ENV_KEYS) {
      const prev = snapshot.get(key)
      if (prev === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prev
      }
    }
  })
}

describe('odai/ci', () => {
  beforeEach(() => {
    mockState.availableParallelism = undefined
    mockState.getuid = undefined
    mockState.loadVowenConfig = undefined
    mockState.manifestJson = undefined
    mockState.platform = undefined
    mockState.arch = undefined
    mockState.spawn = undefined
    mockState.stdoutWrite = undefined
    mockState.totalmem = undefined
  })

  it('validates immutable public OCI digest image references', () => {
    assert.equal(validateOdaiImage(VALID_IMAGE), VALID_IMAGE)
    assert.throws(
      () => validateOdaiImage('ghcr.io/example-org/vowen/other:latest'),
      /requires the public vowen image at a SHA256 digest/u,
    )
  })

  it('parses available and unavailable image bindings and rejects invalid metadata', () => {
    assert.throws(
      () => parseOdaiImageBinding(null),
      /must be an object at schema version 1/u,
    )
    assert.throws(
      () =>
        parseOdaiImageBinding({
          schemaVersion: 2,
          model: 'gemma4',
          revision: VALID_REVISION,
          inputHash: VALID_HASH,
        }),
      /metadata is invalid/u,
    )
    assert.throws(
      () =>
        parseOdaiImageBinding({
          schemaVersion: 1,
          model: 'gemma4',
          revision: 'short',
          inputHash: VALID_HASH,
        }),
      /metadata is invalid/u,
    )
    assert.throws(
      () =>
        parseOdaiImageBinding({
          schemaVersion: 1,
          model: 'gemma4',
          revision: VALID_REVISION,
          inputHash: VALID_HASH,
          status: 'available',
        }),
      /must include an image/u,
    )
    assert.throws(
      () =>
        parseOdaiImageBinding({
          schemaVersion: 1,
          model: 'gemma4',
          revision: VALID_REVISION,
          inputHash: VALID_HASH,
          status: 'unavailable',
          image: VALID_IMAGE,
        }),
      /status or image is invalid/u,
    )

    assert.deepEqual(
      parseOdaiImageBinding({
        schemaVersion: 1,
        model: 'gemma4',
        revision: VALID_REVISION,
        inputHash: VALID_HASH,
        status: 'available',
        image: VALID_IMAGE,
      }),
      {
        schemaVersion: 1,
        status: 'available',
        model: 'gemma4',
        revision: VALID_REVISION,
        inputHash: VALID_HASH,
        image: VALID_IMAGE,
      },
    )

    assert.deepEqual(
      parseOdaiImageBinding({
        schemaVersion: 1,
        model: 'gemma4',
        revision: VALID_REVISION,
        inputHash: VALID_HASH,
        status: 'unavailable',
      }),
      {
        schemaVersion: 1,
        status: 'unavailable',
        model: 'gemma4',
        revision: VALID_REVISION,
        inputHash: VALID_HASH,
      },
    )
  })

  it('resolves images and setup images with optional unavailable handling', t => {
    withEnvCleanup(t)
    const available = {
      schemaVersion: 1 as const,
      status: 'available' as const,
      model: 'gemma4' as const,
      revision: VALID_REVISION,
      inputHash: VALID_HASH,
      image: VALID_IMAGE,
    }
    const unavailable = {
      schemaVersion: 1 as const,
      status: 'unavailable' as const,
      model: 'gemma4' as const,
      revision: VALID_REVISION,
      inputHash: VALID_HASH,
    }

    assert.equal(resolveOdaiImage(available), VALID_IMAGE)
    assert.equal(
      resolveOdaiImage(available, { declaredImage: VALID_IMAGE }),
      VALID_IMAGE,
    )
    assert.throws(
      () => resolveOdaiImage(unavailable),
      /Odai CI image is unavailable/u,
    )
    assert.throws(
      () =>
        resolveOdaiImage(available, {
          declaredImage: `ghcr.io/example-org/vowen/public/prebake/base/odai@sha256:${'d'.repeat(64)}`,
        }),
      /ODAI_PREBAKED_IMAGE does not match/u,
    )

    assert.equal(
      resolveOdaiSetupImage(unavailable, { allowUnavailable: true }),
      undefined,
    )
    assert.throws(
      () =>
        resolveOdaiSetupImage(unavailable, {
          allowUnavailable: true,
          declaredImage: VALID_IMAGE,
        }),
      /Odai CI image is unavailable/u,
    )
    assert.equal(resolveOdaiSetupImage(available), VALID_IMAGE)

    mockState.manifestJson = JSON.stringify(available)
    assert.deepEqual(readOdaiImageBinding(), available)
    process.env['ODAI_PREBAKED_IMAGE'] = VALID_IMAGE
    assert.equal(readOdaiImage(), VALID_IMAGE)
  })

  it('builds docker container arguments and enforces an absolute seccomp path', () => {
    assert.throws(
      () => odaiContainerArguments(VALID_IMAGE, 'relative/seccomp.json'),
      /must have an absolute path/u,
    )
    assert.deepEqual(odaiContainerArguments(VALID_IMAGE, '/opt/seccomp.json'), [
      'run',
      '--rm',
      '--network',
      'none',
      '--security-opt',
      'seccomp=/opt/seccomp.json',
      '--shm-size',
      '2g',
    ])
  })

  it('validates runner configuration, OS, architecture, capacity, and non-root UID', () => {
    mockState.loadVowenConfig = () => undefined
    assert.throws(() => assertOdaiCiRunner(), /requires ai\.localAssist: true/u)

    mockState.loadVowenConfig = () => ({ value: { ai: { localAssist: true } } })
    mockState.platform = 'darwin'
    mockState.arch = 'x64'
    mockState.availableParallelism = () => 4
    mockState.totalmem = () => 16_000 * 1024 ** 2
    assert.throws(() => assertOdaiCiRunner(), /needs Linux x64/u)

    mockState.platform = 'linux'
    mockState.arch = 'arm64'
    assert.throws(() => assertOdaiCiRunner(), /needs Linux x64/u)

    mockState.arch = 'x64'
    mockState.availableParallelism = () => 2
    assert.throws(() => assertOdaiCiRunner(), /needs Linux x64/u)

    mockState.availableParallelism = () => 4
    mockState.totalmem = () => 14_000 * 1024 ** 2
    assert.throws(() => assertOdaiCiRunner(), /needs Linux x64/u)

    mockState.totalmem = () => 16_000 * 1024 ** 2
    mockState.getuid = () => 0
    assert.throws(
      () => assertOdaiCiRunner(),
      /needs a non-root Linux runner user/u,
    )

    mockState.getuid = null
    assert.throws(
      () => assertOdaiCiRunner(),
      /needs a non-root Linux runner user/u,
    )

    mockState.getuid = () => 1001
    assert.equal(assertOdaiCiRunner(), 1001)
  })

  it('handles optional unavailable setup and required GitHub runner env vars', async t => {
    withEnvCleanup(t)
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-ci-opt-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.manifestJson = JSON.stringify({
      schemaVersion: 1,
      status: 'unavailable',
      model: 'gemma4',
      revision: VALID_REVISION,
      inputHash: VALID_HASH,
    })
    process.env['ODAI_CI_SETUP_OPTIONAL'] = 'true'

    await assert.rejects(
      () => setupOdaiCi(),
      /requires the GitHub runner output file/u,
    )

    const outputPath = path.join(dir, 'github-output')
    const stdoutChunks: string[] = []
    mockState.stdoutWrite = chunk => {
      stdoutChunks.push(chunk)
      return true
    }
    process.env['GITHUB_OUTPUT'] = outputPath
    await setupOdaiCi()
    assert.equal(readFileSync(outputPath, 'utf8'), 'ready=false\n')
    assert.match(stdoutChunks.join(''), /::warning::ODAI image binding/u)
  })

  it('provisions seccomp, runs probe, writes shim, and records GitHub runner files', async t => {
    withEnvCleanup(t)
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-ci-setup-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.manifestJson = JSON.stringify({
      schemaVersion: 1,
      status: 'available',
      model: 'gemma4',
      revision: VALID_REVISION,
      inputHash: VALID_HASH,
      image: VALID_IMAGE,
    })
    mockState.loadVowenConfig = () => ({ value: { ai: { localAssist: true } } })
    mockState.platform = 'linux'
    mockState.arch = 'x64'
    mockState.availableParallelism = () => 4
    mockState.totalmem = () => 16_000 * 1024 ** 2
    mockState.getuid = () => 1001

    await assert.rejects(
      () => setupOdaiCi(),
      /requires the GitHub runner output, environment, PATH and temporary-directory/u,
    )

    const runnerTemp = path.join(dir, 'runner-temp')
    const githubOutput = path.join(dir, 'github-output')
    const githubEnv = path.join(dir, 'github-env')
    const githubPath = path.join(dir, 'github-path')
    mkdirSync(runnerTemp, { recursive: true })
    process.env['RUNNER_TEMP'] = runnerTemp
    process.env['GITHUB_OUTPUT'] = githubOutput
    process.env['GITHUB_ENV'] = githubEnv
    process.env['GITHUB_PATH'] = githubPath

    const calls: SpawnCall[] = []
    mockState.spawn = async (command, args, options) => {
      calls.push({ command, args, options })
      return { code: 0 }
    }

    assert.equal(await main(['setup']), 0)
    assert.equal(calls.length, 6)
    assert.deepEqual(calls[0]?.args, ['pull', VALID_IMAGE])
    assert.equal(calls[1]?.args[0], 'create')
    assert.equal(calls[2]?.args[0], 'cp')
    assert.equal(calls[3]?.args[0], 'rm')
    assert.equal(calls[4]?.args[0], 'run')
    assert.ok(calls[4]?.args.includes('1001:10001'))
    assert.ok(calls[4]?.args.includes('/opt/odai/odai-probe.mts'))
    assert.equal(calls[5]?.args[0], 'rm')

    const odaiDir = path.join(runnerTemp, 'vowen-odai')
    const shimPath = path.join(odaiDir, 'odai')
    assert.match(
      readFileSync(shimPath, 'utf8'),
      /exec node "\$ODAI_CI_LAUNCHER" exec "\$@"/u,
    )
    assert.equal(statSync(shimPath).mode & 0o755, 0o755)
    assert.equal(
      readFileSync(githubEnv, 'utf8'),
      `ODAI_PREBAKED_IMAGE=${VALID_IMAGE}\nODAI_CI_SECCOMP=${path.join(odaiDir, 'seccomp.json')}\nODAI_CI_LAUNCHER=${path.join(REPO_ROOT, ODAI_IMAGE_MANIFEST.replace('/image.generated.json', '/ci.mts'))}\n`,
    )
    assert.equal(readFileSync(githubPath, 'utf8'), `${odaiDir}\n`)
    assert.equal(
      readFileSync(githubOutput, 'utf8'),
      `ready=true\nimage=${VALID_IMAGE}\n`,
    )
  })

  it('executes containerized odai commands, validates mounts/uid, and cleans up container', async t => {
    withEnvCleanup(t)
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-ci-exec-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.manifestJson = JSON.stringify({
      schemaVersion: 1,
      status: 'available',
      model: 'gemma4',
      revision: VALID_REVISION,
      inputHash: VALID_HASH,
      image: VALID_IMAGE,
    })

    const seccompPath = path.join(dir, 'seccomp.json')
    process.env['ODAI_CI_SECCOMP'] = seccompPath

    mockState.getuid = 0 as unknown as () => number
    mockState.getuid = () => 0
    await assert.rejects(
      () => runOdaiCi(['diagnose']),
      /requires a non-root Linux runner user/u,
    )

    mockState.getuid = () => 1001
    process.env['RUNNER_TEMP'] = 'relative/mount'
    await assert.rejects(
      () => runOdaiCi(['diagnose']),
      /Odai CI input mount is invalid/u,
    )

    process.env['RUNNER_TEMP'] = path.join(dir, 'bad,mount')
    await assert.rejects(
      () => runOdaiCi(['diagnose']),
      /Odai CI input mount is invalid/u,
    )

    process.env['RUNNER_TEMP'] = dir
    const calls: SpawnCall[] = []
    mockState.spawn = async (command, args, options) => {
      calls.push({ command, args, options })
      return { code: args[0] === 'run' ? 2 : 0 }
    }

    assert.equal(await main(['exec', 'diagnose', '--json']), 2)
    assert.equal(calls.length, 2)
    assert.equal(calls[0]?.args[0], 'run')
    assert.ok(calls[0]?.args.includes('--interactive'))
    assert.ok(
      calls[0]?.args.includes(`type=bind,source=${dir},target=${dir},readonly`),
    )
    assert.deepEqual(calls[0]?.args.slice(-3), ['odai', 'diagnose', '--json'])
    assert.equal(calls[1]?.args[0], 'rm')

    mockState.spawn = async () => ({ code: null })
    assert.equal(await runOdaiCi(['cache']), 1)

    delete process.env['ODAI_CI_SECCOMP']
    await assert.rejects(
      () => runOdaiCi(['cache']),
      /must have an absolute path/u,
    )

    await assert.rejects(
      () => main(['bad-subcommand']),
      /Usage: ai:odai:ci <setup\|exec>/u,
    )
  })

  it('executes the CLI entrypoint in a subprocess via registerHooks preload', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-ci-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const preloadPath = path.join(dir, 'preload.mjs')
    const seccompPath = path.join(dir, 'seccomp.json')
    writeFileSync(seccompPath, '{}')

    writeFileSync(
      preloadPath,
      `import * as realFs from 'node:fs'
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TARGET_URL)}
const childProcessUrl = ${JSON.stringify(CHILD_PROCESS_URL)}
const fsMockUrl = 'vowen-mock://odai-ci/fs'
const cpMockUrl = 'vowen-mock://odai-ci/cp'
const fsSource = \`
import * as realFs from 'node:fs'
export * from 'node:fs'
export function readFileSync(filePath, options) {
  if (String(filePath).endsWith('image.generated.json')) {
    return JSON.stringify({
      schemaVersion: 1,
      status: 'available',
      model: 'gemma4',
      revision: ${JSON.stringify(VALID_REVISION)},
      inputHash: ${JSON.stringify(VALID_HASH)},
      image: ${JSON.stringify(VALID_IMAGE)},
    })
  }
  return realFs.readFileSync(filePath, options)
}
\`
const cpSource = \`
export async function spawn() {
  return { code: 0 }
}
\`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: fsMockUrl }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === childProcessUrl) {
        return { format: 'module', shortCircuit: true, url: cpMockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === fsMockUrl) {
      return { format: 'module', shortCircuit: true, source: fsSource }
    }
    if (url === cpMockUrl) {
      return { format: 'module', shortCircuit: true, source: cpSource }
    }
    return nextLoad(url, context)
  },
})
`,
    )

    const describeRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, TARGET_PATH, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    assert.match(
      describeRes.stdout,
      /provisions the public initialized Gemma image/u,
    )

    const execRes = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(preloadPath).href,
        TARGET_PATH,
        'exec',
        'diagnose',
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          ODAI_CI_SECCOMP: seccompPath,
          RUNNER_TEMP: dir,
        },
      },
    )
    assert.equal(execRes.status, 0, execRes.stderr)
  })
})
