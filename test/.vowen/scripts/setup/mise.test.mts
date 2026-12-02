import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  MISE_INSTALLER_PATH,
  MISE_SHIM_PATH,
} from '../../../../.vowen/scripts/paths.mts'
import {
  miseNodeLinkArgs,
  runMise,
} from '../../../../.vowen/scripts/setup/mise.mts'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/mise.mts', import.meta.url),
)

describe('mise.mts', () => {
  it('builds mise link arguments from the node executable directory', () => {
    assert.deepEqual(miseNodeLinkArgs('24.11.0', '/opt/node/bin/node'), [
      'link',
      '--force',
      'node@24.11.0',
      '/opt/node',
    ])
  })

  it('returns 1 when the mise installer fails or exits with null status', () => {
    for (const status of [1, null] as const) {
      const calls: Array<{ args: readonly string[]; command: string }> = []
      const code = runMise([], {
        runCommand: (command, args) => {
          calls.push({ args, command })
          return { status }
        },
      })
      assert.equal(code, 1)
      assert.deepEqual(calls, [
        { args: [MISE_INSTALLER_PATH], command: process.execPath },
      ])
    }
  })

  it('fails when .node-version is empty or does not match active node', t => {
    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    const calls: Array<{ args: readonly string[]; command: string }> = []
    const runCommand = (command: string, args: readonly string[]) => {
      calls.push({ args, command })
      return { status: 0 }
    }

    assert.equal(
      runMise([], {
        nodeVersion: '24.11.0',
        readNodeVersion: () => '',
        runCommand,
      }),
      1,
    )
    assert.match(stderrChunks.join(''), /wanted: an exact pin/u)

    stderrChunks.length = 0
    assert.equal(
      runMise(['--bootstrap'], {
        nodeVersion: '20.0.0',
        readNodeVersion: () => '24.11.0',
        runCommand,
      }),
      1,
    )
    assert.match(
      stderrChunks.join(''),
      /Saw: Node 20\.0\.0; wanted: 24\.11\.0/u,
    )
    assert.equal(calls.length, 2)
  })

  it('links the pinned Node runtime on empty args or --bootstrap and propagates status', () => {
    for (const expected of [
      { input: 0, output: 0 },
      { input: 2, output: 2 },
      { input: null, output: 1 },
    ] as const) {
      const calls: Array<{ args: readonly string[]; command: string }> = []
      const code = runMise(expected.input === 0 ? [] : ['--bootstrap'], {
        nodeExecutable: '/opt/fnm/node-v24/bin/node',
        nodeVersion: '24.11.0',
        readNodeVersion: () => '24.11.0',
        runCommand: (command, args) => {
          calls.push({ args, command })
          if (command === process.execPath) {
            return { status: 0 }
          }
          return { status: expected.input }
        },
      })
      assert.equal(code, expected.output)
      assert.deepEqual(calls, [
        { args: [MISE_INSTALLER_PATH], command: process.execPath },
        {
          args: ['link', '--force', 'node@24.11.0', '/opt/fnm/node-v24'],
          command: MISE_SHIM_PATH,
        },
      ])
    }
  })

  it('forwards non-bootstrap arguments to the mise shim and propagates status', () => {
    for (const expected of [
      { input: 0, output: 0 },
      { input: 3, output: 3 },
      { input: null, output: 1 },
    ] as const) {
      const calls: Array<{ args: readonly string[]; command: string }> = []
      const code = runMise(['exec', '--', 'echo', 'ok'], {
        runCommand: (command, args) => {
          calls.push({ args, command })
          if (command === process.execPath) {
            return { status: 0 }
          }
          return { status: expected.input }
        },
      })
      assert.equal(code, expected.output)
      assert.deepEqual(calls, [
        { args: [MISE_INSTALLER_PATH], command: process.execPath },
        { args: ['exec', '--', 'echo', 'ok'], command: MISE_SHIM_PATH },
      ])
    }
  })

  it('executes CLI entrypoint and runSystemCommand in isolated child processes', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /SRI-pinned vowen mise binary/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mise-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const repoRoot = path.join(dir, 'repo')
    mkdirSync(repoRoot, { recursive: true })
    const nodeVersionFile = path.join(repoRoot, '.node-version')
    writeFileSync(nodeVersionFile, `${process.versions.node}\n`, 'utf8')
    const shimPath = path.join(dir, 'bin', 'mise')
    const installerPath = path.join(dir, 'install-mise.mjs')

    const spawnLog = path.join(dir, 'spawn-log.jsonl')
    const childProcessMock = path.join(dir, 'mock-child-process.mjs')
    const pathsMock = path.join(dir, 'mock-paths.mjs')
    const platformMock = path.join(dir, 'mock-platform.mjs')
    const preload = path.join(dir, 'preload.mjs')

    writeFileSync(
      childProcessMock,
      `import { appendFileSync } from 'node:fs'
export function spawnSync(command, args, opts) {
  appendFileSync(
    process.env.MOCK_SPAWN_LOG,
    JSON.stringify({ args, command, cwd: opts?.cwd, shell: opts?.shell }) + '\\n',
  )
  return { status: 0 }
}
`,
    )
    writeFileSync(
      pathsMock,
      `export const MISE_INSTALLER_PATH = ${JSON.stringify(installerPath)}
export const MISE_SHIM_PATH = ${JSON.stringify(shimPath)}
export const NODE_VERSION_PATH = ${JSON.stringify(nodeVersionFile)}
export const REPO_ROOT = ${JSON.stringify(repoRoot)}
`,
    )
    writeFileSync(
      platformMock,
      `export function isWin32() {
  return process.env.MOCK_WIN32 === '1'
}
`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/mise.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childProcessMock).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(platformMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const bootstrapRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_SPAWN_LOG: spawnLog, MOCK_WIN32: '0' },
      },
    )
    assert.equal(bootstrapRun.status, 0, bootstrapRun.stderr)

    const winArgsRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--version'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_SPAWN_LOG: spawnLog, MOCK_WIN32: '1' },
      },
    )
    assert.equal(winArgsRun.status, 0, winArgsRun.stderr)

    assert.ok(existsSync(spawnLog))
    const calls = readFileSync(spawnLog, 'utf8')
      .trim()
      .split('\n')
      .map(
        line =>
          JSON.parse(line) as {
            args: string[]
            command: string
            cwd: string
            shell: boolean
          },
      )
    assert.equal(calls.length, 4)
    assert.deepEqual(calls[0], {
      args: [installerPath],
      command: process.execPath,
      cwd: repoRoot,
      shell: false,
    })
    assert.deepEqual(calls[1], {
      args: [
        'link',
        '--force',
        `node@${process.versions.node}`,
        path.dirname(path.dirname(process.execPath)),
      ],
      command: shimPath,
      cwd: repoRoot,
      shell: false,
    })
    assert.deepEqual(calls[2], {
      args: [installerPath],
      command: process.execPath,
      cwd: repoRoot,
      shell: false,
    })
    assert.deepEqual(calls[3], {
      args: ['--version'],
      command: shimPath,
      cwd: repoRoot,
      shell: true,
    })
  })
})
