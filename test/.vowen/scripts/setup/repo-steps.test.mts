import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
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

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/repo-steps.mts', import.meta.url),
)

function createPreloadForRepoRoot(dir: string, repoRoot: string): string {
  const pathsMock = path.join(dir, 'mock-paths.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(repoRoot)}\n`,
    'utf8',
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/repo-steps.mts') && specifier === '../paths.mts') {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(pathsMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    'utf8',
  )
  return preload
}

describe('repo-steps.mts', () => {
  it('supports --describe without executing steps', () => {
    const res = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /discoverRepoSetup/u)
  })

  it('returns 0 when scripts/repo/setup does not exist', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-steps-empty-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoRoot = path.join(dir, 'repo')
    mkdirSync(repoRoot, { recursive: true })
    const preload = createPreloadForRepoRoot(dir, repoRoot)

    const res = spawnSync(process.execPath, ['--import', preload, scriptPath], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout, '')
  })

  it('runs discovered .mts steps in sorted order and exits 0 when all succeed', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-steps-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoRoot = path.join(dir, 'repo')
    const setupDir = path.join(repoRoot, 'scripts', 'repo', 'setup')
    mkdirSync(setupDir, { recursive: true })
    const orderLog = path.join(dir, 'order.txt')

    writeFileSync(
      path.join(setupDir, '02-second.mts'),
      `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(orderLog)}, 'second\\n')\n`,
      'utf8',
    )
    writeFileSync(
      path.join(setupDir, '01-first.mts'),
      `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(orderLog)}, 'first\\n')\n`,
      'utf8',
    )
    writeFileSync(path.join(setupDir, 'ignored.txt'), 'not a step', 'utf8')

    const preload = createPreloadForRepoRoot(dir, repoRoot)
    const res = spawnSync(process.execPath, ['--import', preload, scriptPath], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(readFileSync(orderLog, 'utf8'), 'first\nsecond\n')
  })

  it('logs each non-zero or signal step failure and exits 1', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-steps-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoRoot = path.join(dir, 'repo')
    const setupDir = path.join(repoRoot, 'scripts', 'repo', 'setup')
    mkdirSync(setupDir, { recursive: true })

    writeFileSync(
      path.join(setupDir, '01-exit-two.mts'),
      'process.exit(2)\n',
      'utf8',
    )
    writeFileSync(
      path.join(setupDir, '02-signal.mts'),
      "process.kill(process.pid, 'SIGKILL')\n",
      'utf8',
    )
    writeFileSync(
      path.join(setupDir, '03-after.mts'),
      "process.stdout.write('ran-after\\n')\n",
      'utf8',
    )

    const preload = createPreloadForRepoRoot(dir, repoRoot)
    const res = spawnSync(process.execPath, ['--import', preload, scriptPath], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 1)
    assert.match(res.stdout, /ran-after/u)
    assert.match(
      res.stderr,
      /\[setup:repo-steps\] 01-exit-two\.mts exited 2\./u,
    )
    assert.match(
      res.stderr,
      /\[setup:repo-steps\] 02-signal\.mts exited signal\./u,
    )
  })
})
