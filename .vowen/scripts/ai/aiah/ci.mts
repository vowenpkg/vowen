import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import process from 'node:process'
import crypto from 'node:crypto'
import { getEnvValue } from '../../paths/runtime.mts'
import { isPlainObject } from '../../objects/plain-object.mts'
import { spawn } from '../../process/child-process.mts'
import { loadVowenConfig, REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

export const AIAH_IMAGE_MANIFEST = '.vowen/scripts/ai/aiah/image.generated.json'

export type AiahImageBinding = {
  schemaVersion: 1
  status: 'available' | 'unavailable'
  model: 'gemma4'
  revision: string
  inputHash: string
  image?: string | undefined
}

export function validateAiahImage(image: string): string {
  // Only the public vowen image at an immutable OCI digest is executable.
  if (
    !/^ghcr\.io\/example-org\/vowen\/public\/prebake\/base\/aiah@sha256:[a-f0-9]{64}$/u.test(
      image,
    )
  ) {
    throw new Error(
      'Aiah CI requires the public vowen image at a SHA256 digest.',
    )
  }
  return image
}

export function parseAiahImageBinding(value: unknown): AiahImageBinding {
  if (!isPlainObject(value)) {
    throw new Error(
      'Aiah CI image binding must be an object at schema version 1.',
    )
  }
  // Pin the model revision and input snapshot to fixed-length hexadecimal hashes.
  if (
    value['schemaVersion'] !== 1 ||
    value['model'] !== 'gemma4' ||
    typeof value['revision'] !== 'string' ||
    !/^[a-f0-9]{40}$/u.test(value['revision']) ||
    typeof value['inputHash'] !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(value['inputHash'])
  ) {
    throw new Error('Aiah CI image binding metadata is invalid.')
  }
  if (value['status'] === 'available') {
    if (typeof value['image'] !== 'string') {
      throw new Error('Available Aiah CI image binding must include an image.')
    }
    validateAiahImage(value['image'])
    return {
      schemaVersion: 1,
      status: 'available',
      model: 'gemma4',
      revision: value['revision'],
      inputHash: value['inputHash'],
      image: value['image'],
    }
  }
  if (value['status'] === 'unavailable' && !('image' in value)) {
    return {
      schemaVersion: 1,
      status: 'unavailable',
      model: 'gemma4',
      revision: value['revision'],
      inputHash: value['inputHash'],
    }
  }
  throw new Error('Aiah CI image binding status or image is invalid.')
}

export function resolveAiahImage(
  binding: AiahImageBinding,
  options?: { declaredImage?: string | undefined } | undefined,
): string {
  const opts = { __proto__: null, ...options } as typeof options
  const declaredImage = opts?.declaredImage
  if (binding.status === 'unavailable') {
    throw new Error(
      'Aiah CI image is unavailable. Update the image binding before running CI setup.',
    )
  }
  const image = validateAiahImage(binding.image ?? '')
  if (declaredImage !== undefined && declaredImage !== image) {
    throw new Error(
      'AIAH_PREBAKED_IMAGE does not match the bound Aiah CI image.',
    )
  }
  return image
}

export function resolveAiahSetupImage(
  binding: AiahImageBinding,
  options?:
    | {
        allowUnavailable?: boolean | undefined
        declaredImage?: string | undefined
      }
    | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as typeof options
  if (
    binding.status === 'unavailable' &&
    opts?.allowUnavailable === true &&
    opts.declaredImage === undefined
  ) {
    return undefined
  }
  return resolveAiahImage(binding, { declaredImage: opts?.declaredImage })
}

export function readAiahImageBinding(): AiahImageBinding {
  return parseAiahImageBinding(
    JSON.parse(
      readFileSync(path.join(REPO_ROOT, AIAH_IMAGE_MANIFEST), 'utf8'),
    ) as unknown,
  )
}

export function readAiahImage(): string {
  const manifest = readAiahImageBinding()
  return resolveAiahImage(manifest, {
    declaredImage: getEnvValue('AIAH_PREBAKED_IMAGE'),
  })
}

export function aiahContainerArguments(
  image: string,
  seccomp: string,
): string[] {
  validateAiahImage(image)
  if (!path.isAbsolute(seccomp)) {
    throw new Error('Aiah sandbox profile must have an absolute path.')
  }
  return [
    'run',
    '--rm',
    '--network',
    'none',
    '--security-opt',
    'seccomp=' + seccomp,
    '--shm-size',
    '2g',
  ]
}

export function assertAiahCiRunner(): number {
  const ai = loadVowenConfig()?.value['ai']
  if (!isPlainObject(ai) || ai['localAssist'] !== true) {
    throw new Error(
      'Aiah CI requires ai.localAssist: true in the member configuration.',
    )
  }
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    os.availableParallelism() < 4 ||
    os.totalmem() < 15_000 * 1024 ** 2
  ) {
    throw new Error(
      'Aiah CI needs Linux x64, four CPUs and 15000 MiB RAM. Use depot-ubuntu-24.04-4 or a larger eligible runner.',
    )
  }
  const uid = process.getuid?.()
  if (!uid) {
    throw new Error('Aiah CI needs a non-root Linux runner user.')
  }
  return uid
}

export async function setupAiahCi(): Promise<void> {
  const image = resolveAiahSetupImage(readAiahImageBinding(), {
    allowUnavailable: getEnvValue('AIAH_CI_SETUP_OPTIONAL') === 'true',
    declaredImage: getEnvValue('AIAH_PREBAKED_IMAGE'),
  })
  if (image === undefined) {
    const output = getEnvValue('GITHUB_OUTPUT')
    if (!output) {
      throw new Error(
        'Optional Aiah CI setup requires the GitHub runner output file.',
      )
    }
    appendFileSync(output, 'ready=false\n')
    process.stdout.write(
      '::warning::AIAH image binding is unavailable; continuing without version-assistance inference.\n',
    )
    return
  }
  const uid = assertAiahCiRunner()
  const runnerTemp = getEnvValue('RUNNER_TEMP')
  const output = getEnvValue('GITHUB_OUTPUT')
  const envFile = getEnvValue('GITHUB_ENV')
  const pathFile = getEnvValue('GITHUB_PATH')
  if (!runnerTemp || !output || !envFile || !pathFile) {
    throw new Error(
      'Aiah CI setup requires the GitHub runner output, environment, PATH and temporary-directory files.',
    )
  }
  const directory = path.join(runnerTemp, 'vowen-aiah')
  mkdirSync(directory, { recursive: true })
  const seccomp = path.join(directory, 'seccomp.json')
  const name = 'aiah-setup-' + crypto.randomUUID()
  await spawn('docker', ['pull', image], { timeout: 300_000, stdio: 'inherit' })
  try {
    await spawn('docker', ['create', '--name', name, image, 'true'], {
      timeout: 30_000,
    })
    await spawn('docker', ['cp', name + ':/opt/aiah/seccomp.json', seccomp], {
      timeout: 30_000,
    })
  } finally {
    await spawn('docker', ['rm', '--force', name], {
      throws: false,
      timeout: 30_000,
    })
  }
  const probeName = 'aiah-probe-' + crypto.randomUUID()
  try {
    await spawn(
      'docker',
      [
        ...aiahContainerArguments(image, seccomp),
        '--name',
        probeName,
        '--user',
        String(uid) + ':10001',
        '--mount',
        'type=bind,source=/tmp,target=/tmp,readonly',
        image,
        'node',
        '/opt/aiah/aiah-probe.mts',
        'offline',
      ],
      { timeout: 90_000, stdio: 'inherit' },
    )
  } finally {
    await spawn('docker', ['rm', '--force', probeName], {
      throws: false,
      timeout: 30_000,
    })
  }
  const launcher = path.join(REPO_ROOT, '.vowen/scripts/ai/aiah/ci.mts')
  const shim = path.join(directory, 'aiah')
  writeFileSync(shim, '#!/bin/sh\nexec node "$AIAH_CI_LAUNCHER" exec "$@"\n')
  chmodSync(shim, 0o755)
  appendFileSync(
    envFile,
    'AIAH_PREBAKED_IMAGE=' +
      image +
      '\nAIAH_CI_SECCOMP=' +
      seccomp +
      '\nAIAH_CI_LAUNCHER=' +
      launcher +
      '\n',
  )
  appendFileSync(pathFile, directory + '\n')
  appendFileSync(output, 'ready=true\nimage=' + image + '\n')
}

export async function runAiahCi(args: readonly string[]): Promise<number> {
  const image = readAiahImage()
  const seccomp = getEnvValue('AIAH_CI_SECCOMP') ?? ''
  const mounts = [
    ...new Set(
      [REPO_ROOT, getEnvValue('RUNNER_TEMP'), '/tmp'].filter(
        (value): value is string => Boolean(value),
      ),
    ),
  ]
  const dockerArgs = aiahContainerArguments(image, seccomp)
  const uid = process.getuid?.()
  if (!uid) {
    throw new Error(
      'Aiah CI input access requires a non-root Linux runner user.',
    )
  }
  const name = 'aiah-task-' + crypto.randomUUID()
  dockerArgs.push(
    '--interactive',
    '--name',
    name,
    '--user',
    String(uid) + ':10001',
  )
  for (let index = 0, { length } = mounts; index < length; index += 1) {
    const directory = mounts[index]!
    if (!path.isAbsolute(directory) || directory.includes(',')) {
      throw new Error('Aiah CI input mount is invalid: ' + directory)
    }
    dockerArgs.push(
      '--mount',
      'type=bind,source=' + directory + ',target=' + directory + ',readonly',
    )
  }
  dockerArgs.push('--workdir', REPO_ROOT, image, 'aiah', ...args)
  try {
    const result = await spawn('docker', dockerArgs, {
      timeout: 180_000,
      throws: false,
      stdio: 'inherit',
    })
    return result.code ?? 1
  } finally {
    await spawn('docker', ['rm', '--force', name], {
      throws: false,
      timeout: 30_000,
    })
  }
}

export async function main(args: string[]): Promise<number> {
  if (args[0] === 'setup') {
    await setupAiahCi()
    return 0
  }
  if (args[0] === 'exec') {
    return await runAiahCi(args.slice(1))
  }
  throw new Error('Usage: ai:aiah:ci <setup|exec> [aiah arguments]')
}

const SCRIPT_META: ScriptMeta = {
  commandBoundary: 'exec',
  describe:
    'provisions the public initialized Gemma image and invokes its offline aiah CLI',
  help: 'Usage: pnpm run ai:aiah:ci setup\n       pnpm run ai:aiah:ci exec <aiah arguments>',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), SCRIPT_META)
}
