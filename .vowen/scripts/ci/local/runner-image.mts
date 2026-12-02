import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { normalizePath } from '../../paths/normalize.mts'
import { spawn } from '../../process/child-process.mts'

type RunnerImageCommand = (
  args: string[],
  options: { env: NodeJS.ProcessEnv; stdio: 'inherit' | 'ignore' },
) => Promise<{ code: number | null }>

function runnerImageSources(dockerfile: string): string[] {
  const sources: string[] = []
  const lines = dockerfile.split(/\r?\n/u)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const fields = line.trim().split(/\s+/u)
    if (fields[0]?.toUpperCase() !== 'COPY') {
      continue
    }
    const copyPath = fields[1]
    if (
      fields.length !== 3 ||
      !copyPath ||
      !/^[a-zA-Z0-9_./-]+$/u.test(copyPath) ||
      !/^\/[a-zA-Z0-9_./-]+$/u.test(fields[2] ?? '') ||
      copyPath.startsWith('-') ||
      path.isAbsolute(copyPath) ||
      normalizePath(copyPath).split('/').includes('..')
    ) {
      throw new Error(
        'Local CI build input is unsupported. Where: local-ci.Dockerfile COPY. Saw: nonliteral source. Fix: declare one repository-relative file per COPY.',
      )
    }
    sources.push(copyPath)
  }
  return [...new Set(sources)].toSorted()
}

async function readRunnerImageInput(root: string, source: string) {
  const file = path.join(root, source)
  const real = await fs.realpath(file)
  const relative = normalizePath(path.relative(root, real))
  if (
    relative === '..' ||
    relative.startsWith('../') ||
    path.isAbsolute(relative) ||
    !(await fs.stat(real)).isFile()
  ) {
    throw new Error(
      'Local CI build input is invalid. Where: Dockerfile COPY source. Saw: outside-repository path or non-file. Fix: use a regular repository file.',
    )
  }
  return { __proto__: null, source, bytes: await fs.readFile(real) }
}

export async function prepareLocalCiRunnerImage(
  root: string,
  env: NodeJS.ProcessEnv,
  options: { command?: RunnerImageCommand | undefined } = {},
): Promise<NodeJS.ProcessEnv> {
  const dockerfile = path.join(root, '.github/local-ci.Dockerfile')
  if (
    env['LOCAL_CI_RUNNER_IMAGE']?.trim() ||
    existsSync(path.join(root, '.github/local-ci/Dockerfile')) ||
    !existsSync(dockerfile)
  ) {
    return env
  }
  const text = await fs.readFile(dockerfile, 'utf8')
  const sources = runnerImageSources(text)
  if (!sources.length) {
    return env
  }
  const canonicalRoot = await fs.realpath(root)
  const inputs = await Promise.all(
    sources.map(source => readRunnerImageInput(canonicalRoot, source)),
  )
  const hash = crypto.createHash('sha256').update(text)
  for (const input of inputs) {
    hash.update('\0').update(input.source).update('\0').update(input.bytes)
  }
  const image = `local-ci-runner:${hash.digest('hex').slice(0, 24)}`
  const command: RunnerImageCommand =
    options.command ??
    (async (args, settings) =>
      spawn('docker', args, {
        ...settings,
        throws: false,
      }))
  const inspection = await command(['image', 'inspect', image], {
    env,
    stdio: 'ignore',
  })
  if (inspection.code !== 0) {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'vowen-ci-image-'))
    try {
      const context = path.join(scratch, 'context')
      const controlFile = path.join(scratch, 'Dockerfile')
      await fs.mkdir(context)
      await fs.writeFile(controlFile, text)
      for (const input of inputs) {
        const target = path.join(context, input.source)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, input.bytes)
      }
      const result = await command(
        ['build', '-t', image, '-f', controlFile, context],
        { env, stdio: 'inherit' },
      )
      if (result.code !== 0) {
        throw new Error(
          'Local CI runner build failed. Where: prepared Docker context. Saw: unsuccessful docker build. Fix: resolve the Docker build error and retry ci:local.',
        )
      }
    } finally {
      await fs.rm(scratch, {
        force: true,
        maxRetries: 3,
        recursive: true,
        retryDelay: 200,
      })
    }
  }
  const environment = { ...env, LOCAL_CI_RUNNER_IMAGE: image }
  Object.setPrototypeOf(environment, null)
  return environment
}
