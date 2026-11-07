import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

function configRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readDockerConfig(
  root: string,
): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(
      await fs.readFile(path.join(root, 'config.json'), 'utf8'),
    )
    if (configRecord(value)) {
      return value
    }
  } catch (error) {
    if (configRecord(error) && error['code'] === 'ENOENT') {
      return {}
    }
  }
  throw new Error(
    'Cannot read Docker configuration for Local CI. Expected a JSON object; repair config.json before retrying.',
  )
}

async function copyDockerContexts(
  source: string,
  destination: string,
): Promise<void> {
  try {
    await fs.cp(
      path.join(source, 'contexts'),
      path.join(destination, 'contexts'),
      {
        recursive: true,
        filter: async sourcePath => {
          if ((await fs.lstat(sourcePath)).isSymbolicLink()) {
            throw new Error('Symbolic Docker context metadata is not supported')
          }
          return true
        },
      },
    )
  } catch (error) {
    if (!configRecord(error) || error['code'] !== 'ENOENT') {
      throw new Error(
        'Cannot isolate Docker contexts for Local CI. Check Docker configuration permissions and retry.',
      )
    }
  }
}

function dockerBuilderAlias(aliases: unknown): unknown {
  return configRecord(aliases) ? aliases['builder'] : undefined
}

function hasLocalDockerDriver(inspection: string): boolean {
  const drivers = inspection.match(/^Driver:.*$/gmu) ?? []
  return (
    drivers.length === 1 && /^Driver:[\t ]+docker[\t ]*$/u.test(drivers[0]!)
  )
}

export async function withLocalDockerBuilder<T>(
  action: (env: NodeJS.ProcessEnv) => Promise<T>,
  options: {
    env?: NodeJS.ProcessEnv | undefined
    inspect?:
      | ((args: string[], env: NodeJS.ProcessEnv) => Promise<string>)
      | undefined
  } = {},
): Promise<T> {
  const env = options.env ?? process.env
  const root = env['DOCKER_CONFIG'] || path.join(os.homedir(), '.docker')
  const settings = await readDockerConfig(root)
  const aliases = settings['aliases']
  const builder = dockerBuilderAlias(aliases)
  if (builder === undefined || builder === 'buildx') {
    return action(env)
  }
  if (typeof builder !== 'string') {
    throw new Error(
      'Invalid Docker builder alias for Local CI. Expected a plugin name; repair aliases.builder in Docker config.json.',
    )
  }
  const scratch = await fs.mkdtemp(
    path.join(os.tmpdir(), 'keel-local-ci-docker-'),
  )
  try {
    await fs.chmod(scratch, 0o700)
    const isolatedAliases = { ...(configRecord(aliases) ? aliases : {}) }
    delete isolatedAliases['builder']
    const extraPlugins = settings['cliPluginsExtraDirs']
    const isolated = {
      ...settings,
      aliases: isolatedAliases,
      cliPluginsExtraDirs: [
        ...(Array.isArray(extraPlugins)
          ? extraPlugins.filter(
              (entry): entry is string => typeof entry === 'string',
            )
          : []),
        path.join(root, 'cli-plugins'),
      ],
    }
    await copyDockerContexts(root, scratch)
    await fs.writeFile(
      path.join(scratch, 'config.json'),
      JSON.stringify(isolated),
      { mode: 0o600 },
    )
    const context =
      env['DOCKER_CONTEXT'] ||
      (typeof settings['currentContext'] === 'string'
        ? settings['currentContext']
        : 'default')
    const builderName = env['BUILDX_BUILDER'] || context
    const isolatedEnv = {
      ...env,
      AI_AGENT: '1',
      DOCKER_CONFIG: scratch,
      BUILDX_CONFIG: path.join(scratch, 'buildx'),
      BUILDX_BUILDER: builderName,
    }
    const inspect =
      options.inspect ??
      (async (args, childEnv) => {
        const result = await spawn('docker', args, {
          env: childEnv,
          stdioString: true,
          timeout: 10 * MILLISECONDS_PER_SECOND,
        })
        return result.stdout
      })
    let inspection: string
    try {
      inspection = await inspect(
        ['buildx', 'inspect', builderName],
        isolatedEnv,
      )
    } catch {
      throw new Error(
        'Cannot verify a local Docker builder for Local CI. Run docker buildx inspect for the current context and repair Docker before retrying.',
      )
    }
    if (!hasLocalDockerDriver(inspection)) {
      throw new Error(
        'Local CI requires the current context Docker builder. Expected driver docker; select a Docker context with a local builder and retry.',
      )
    }
    debugNs(
      'keel:local-ci',
      'Using isolated Docker builder configuration for Local CI.',
    )
    return await action(isolatedEnv)
  } finally {
    await safeDelete(scratch)
  }
}
