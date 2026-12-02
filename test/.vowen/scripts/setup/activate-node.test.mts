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
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  fnmActivationBlock,
  needsFnmActivation,
} from '../../../../.vowen/scripts/setup/activate-node.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/setup/activate-node.mts',
    import.meta.url,
  ),
)

interface ChildRunOptions {
  readonly args?: readonly string[] | undefined
  readonly homeDir: string
  readonly repoRoot: string
  readonly spawnMode: 'error' | 'fail-version' | 'ok' | 'throw'
}

function runActivateNodeChild(
  dir: string,
  options: ChildRunOptions,
): {
  readonly calls: Array<{ args: string[]; command: string; cwd?: string }>
  readonly status: number | null
  readonly stderr: string
  readonly stdout: string
} {
  const spawnLog = path.join(dir, 'spawn-calls.jsonl')
  const childProcessMock = path.join(dir, 'mock-child-process.mjs')
  const pathsMock = path.join(dir, 'mock-paths.mjs')
  const scriptOutputMock = path.join(dir, 'mock-script-output.mjs')
  const preload = path.join(dir, 'preload.mjs')

  const realScriptOutputUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../.vowen/scripts/process/script-output.mts',
        import.meta.url,
      ),
    ),
  ).href

  writeFileSync(
    scriptOutputMock,
    `import { getScriptLogger as realGetScriptLogger, scriptStdio } from ${JSON.stringify(realScriptOutputUrl)}
export { scriptStdio }
export function getScriptLogger(options) {
  const base = realGetScriptLogger(options)
  return {
    ...base,
    step(message) {
      base.log(message)
    },
    success(message) {
      base.log(message)
    },
  }
}
`,
  )

  writeFileSync(
    childProcessMock,
    `import { EventEmitter } from 'node:events'
import { appendFileSync } from 'node:fs'

export function spawn(command, args, opts) {
  appendFileSync(
    process.env.MOCK_SPAWN_LOG,
    JSON.stringify({ command, args, cwd: opts?.cwd }) + '\\n',
  )
  const mode = process.env.MOCK_SPAWN_MODE
  if (mode === 'throw') {
    throw new Error('spawn ENOENT')
  }
  const child = new EventEmitter()
  queueMicrotask(() => {
    if (mode === 'error') {
      child.emit('error', new Error('fnm not found'))
      return
    }
    if (mode === 'fail-version' && args[0] === '--version') {
      child.emit('close', 1)
      return
    }
    child.emit('close', 0)
  })
  return child
}
`,
  )

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(options.repoRoot)}\n`,
  )

  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/activate-node.mts')) {
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(childProcessMock).href)},
        }
      }
      if (specifier === '../paths.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(pathsMock).href)},
        }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(scriptOutputMock).href)},
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const result = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, ...(options.args ?? [])],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: options.homeDir,
        MOCK_SPAWN_LOG: spawnLog,
        MOCK_SPAWN_MODE: options.spawnMode,
        USERPROFILE: options.homeDir,
      },
    },
  )

  const calls = existsSync(spawnLog)
    ? readFileSync(spawnLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(
          line =>
            JSON.parse(line) as {
              args: string[]
              command: string
              cwd?: string
            },
        )
    : []

  return {
    calls,
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  }
}

describe('activate-node.mts', () => {
  it('renders fnm activation block and checks idempotency marker', () => {
    const block = fnmActivationBlock()
    assert.match(
      block,
      /command -v fnm >\/dev\/null 2>&1 && eval "\$\(fnm env --shell zsh\)"/u,
    )
    assert.equal(needsFnmActivation(''), true)
    assert.equal(
      needsFnmActivation('export PATH="$HOME/.local/bin:$PATH"\n'),
      true,
    )
    assert.equal(needsFnmActivation(block), false)
    assert.equal(needsFnmActivation('eval "$(fnm env --use-on-cd)"\n'), false)
  })

  it('answers --describe without modifying files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-activate-describe-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /activates the pinned Node/u)
  })

  it('fails with exit code 1 when fnm is unavailable via error, non-zero exit, or sync throw', t => {
    for (const spawnMode of ['throw', 'error', 'fail-version'] as const) {
      const dir = mkdtempSync(
        path.join(os.tmpdir(), `vowen-activate-${spawnMode}-`),
      )
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const homeDir = path.join(dir, 'home')
      const repoRoot = path.join(dir, 'repo')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(repoRoot, { recursive: true })

      const res = runActivateNodeChild(dir, { homeDir, repoRoot, spawnMode })
      assert.equal(res.status, 1)
      assert.match(res.stderr, /fnm is not on PATH/u)
      assert.equal(existsSync(path.join(homeDir, '.zshenv')), false)
    }
  })

  it('fails with exit code 1 when .node-version is missing or empty', t => {
    for (const content of [undefined, '   \n']) {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-activate-pin-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const homeDir = path.join(dir, 'home')
      const repoRoot = path.join(dir, 'repo')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(repoRoot, { recursive: true })
      if (content !== undefined) {
        writeFileSync(path.join(repoRoot, '.node-version'), content, 'utf8')
      }

      const res = runActivateNodeChild(dir, {
        homeDir,
        repoRoot,
        spawnMode: 'ok',
      })
      assert.equal(res.status, 1)
      assert.match(res.stderr, /no \.node-version pin found/u)
      assert.equal(res.calls.length, 1)
      assert.deepEqual(res.calls[0]?.args, ['--version'])
    }
  })

  it('installs and defaults pinned Node and appends ~/.zshenv idempotently', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-activate-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const homeDir = path.join(dir, 'home')
    const repoRoot = path.join(dir, 'repo')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(repoRoot, { recursive: true })
    writeFileSync(path.join(repoRoot, '.node-version'), '24.11.0\n', 'utf8')

    // First run: ~/.zshenv does not exist yet.
    const first = runActivateNodeChild(dir, {
      homeDir,
      repoRoot,
      spawnMode: 'ok',
    })
    assert.equal(first.status, 0, first.stderr)
    assert.deepEqual(
      first.calls.map(call => call.args),
      [['--version'], ['install', '24.11.0'], ['default', '24.11.0']],
    )
    assert.equal(first.calls[0]?.cwd, repoRoot)
    const zshenvPath = path.join(homeDir, '.zshenv')
    const createdContent = readFileSync(zshenvPath, 'utf8')
    assert.equal(createdContent, fnmActivationBlock())
    assert.match(first.stdout, /Added fnm activation/u)
    assert.match(first.stdout, /Open a new shell/u)

    // Second run: ~/.zshenv already sources fnm -> unchanged.
    const second = runActivateNodeChild(dir, {
      homeDir,
      repoRoot,
      spawnMode: 'ok',
    })
    assert.equal(second.status, 0, second.stderr)
    assert.equal(readFileSync(zshenvPath, 'utf8'), createdContent)
    assert.match(second.stdout, /already sources fnm — no change\./u)

    // Third run: ~/.zshenv exists with unrelated content -> preserves + appends.
    writeFileSync(zshenvPath, 'export CUSTOM_VAR=1\n', 'utf8')
    const third = runActivateNodeChild(dir, {
      homeDir,
      repoRoot,
      spawnMode: 'ok',
    })
    assert.equal(third.status, 0, third.stderr)
    assert.equal(
      readFileSync(zshenvPath, 'utf8'),
      `export CUSTOM_VAR=1\n${fnmActivationBlock()}`,
    )
  })
})
