import { mkdir, readFile, writeFile } from 'node:fs/promises'
import Module from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const packageRoot = path.join(__dirname, '..')
const npmDataPath = path.join(packageRoot, 'data', 'npm')
const npmBuiltinNamesJsonPath = path.join(npmDataPath, 'builtin-names.json')
const npmLegacyNamesJsonPath = path.join(npmDataPath, 'legacy-names.generated.json')

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})

type ExistenceStatus = 'exists' | 'confirmed_missing' | 'transient_error'

async function askConfirm(
  rl: ReturnType<typeof createInterface> | undefined,
  message: string,
  defaultValue: boolean,
): Promise<boolean> {
  if (!rl) {
    return true
  }
  const hint = defaultValue ? 'Y/n' : 'y/N'
  const answer = (await rl.question(`${message} (${hint}) `)).trim().toLowerCase()
  if (!answer) {
    return defaultValue
  }
  return answer === 'y' || answer === 'yes'
}

async function readJsonArray(filePath: string): Promise<string[]> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

async function writeJsonArray(filePath: string, values: string[]): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, `${JSON.stringify(values, null, 2)}\n`, 'utf8')
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined
  }
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 60_000)
  }
  const dateMs = Date.parse(headerValue)
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(dateMs - Date.now(), 0), 60_000)
  }
  return undefined
}

async function verifyPackageExists(
  name: string,
  pacotePackument: (spec: string) => Promise<unknown>,
): Promise<ExistenceStatus> {
  const url = `https://registry.npmjs.org/${encodeURIComponent(name)}`
  const maxAttempts = 8

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'application/vnd.npm.install-v1+json',
        },
        signal: AbortSignal.timeout(15_000),
      })

      if (response.status === 200) {
        return 'exists'
      }

      if (response.status === 404) {
        // Confirm 404 via vlt's public npm mirror and two staggered
        // pacote.packument checks (2s, then 4s) before treating a package as
        // genuinely removed.
        try {
          const mirrorResponse = await fetch(
            `https://registry.vlt.io/upstream/npm/${encodeURIComponent(name)}`,
            {
              headers: {
                accept: 'application/vnd.npm.install-v1+json',
              },
              signal: AbortSignal.timeout(15_000),
            },
          )
          if (mirrorResponse.status === 200) {
            return 'exists'
          }
        } catch {
          // Fall through to staggered pacote checks.
        }
        let confirmed404 = true
        for (const delayMs of [2_000, 4_000]) {
          await sleep(delayMs)
          try {
            await pacotePackument(name)
            return 'exists'
          } catch (err: unknown) {
            const statusCode =
              typeof err === 'object' && err !== null && 'statusCode' in err
                ? (err as { statusCode?: unknown }).statusCode
                : undefined
            const code =
              typeof err === 'object' && err !== null && 'code' in err
                ? (err as { code?: unknown }).code
                : undefined
            if (statusCode !== 404 && code !== 'E404') {
              confirmed404 = false
              break
            }
          }
        }
        if (confirmed404) {
          return 'confirmed_missing'
        }
        // A confirmation check failed for a non-404 reason; fall through to retry.
      }

      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
      const backoffMs =
        retryAfterMs ?? Math.min(500 * 2 ** attempt, 30_000) + Math.floor(Math.random() * 250)
      await sleep(backoffMs)
    } catch {
      const backoffMs = Math.min(500 * 2 ** attempt, 30_000) + Math.floor(Math.random() * 250)
      await sleep(backoffMs)
    }
  }

  return 'transient_error'
}

export async function updateNpmData(): Promise<void> {
  const autoYes = process.argv.includes('--yes') || process.argv.includes('-y')
  const interactive = !autoYes && Boolean(process.stdin.isTTY)
  const rl = interactive
    ? createInterface({ input: process.stdin, output: process.stdout })
    : undefined

  try {
    if (await askConfirm(rl, 'Update builtin package names?', true)) {
      const previousBuiltinNames = await readJsonArray(npmBuiltinNamesJsonPath)
      const builtinNames = Array.from(
        new Set<string>([
          ...previousBuiltinNames,
          ...Module.builtinModules.filter(name => !name.startsWith('node:')),
        ]),
      ).sort(naturalCollator.compare)
      await writeJsonArray(npmBuiltinNamesJsonPath, builtinNames)
      console.log(`Wrote ${builtinNames.length} builtin names to ${npmBuiltinNamesJsonPath}`)
    }

    if (!(await askConfirm(rl, 'Update npm legacy package names data?', false))) {
      return
    }

    const previousLegacyNames = new Set(await readJsonArray(npmLegacyNamesJsonPath))

    const [
      { default: validateNpmPackageName },
      { default: pacote },
      { default: allThePackageNamesData },
      { default: allThePackageNamesV1Data },
    ] = await Promise.all([
      import('validate-npm-package-name'),
      import('pacote'),
      import('all-the-package-names/names.json', { with: { type: 'json' } }),
      import('all-the-package-names-v1.3905.0/names.json', {
        with: { type: 'json' },
      }),
    ])

    const allThePackageNames = Array.from(
      new Set<string>([...allThePackageNamesData, ...allThePackageNamesV1Data]),
    )
    const rawLegacyNames = allThePackageNames
      .filter(name => !validateNpmPackageName(name).validForNewPackages)
      .sort(naturalCollator.compare)

    const legacyNames: string[] = []
    const confirmedMissing: string[] = []
    const uncertainNames: string[] = []
    let cursor = 0

    async function worker(): Promise<void> {
      while (cursor < rawLegacyNames.length) {
        const name = rawLegacyNames[cursor++]!
        const status = await verifyPackageExists(name, spec => pacote.packument(spec))
        if (status === 'exists') {
          legacyNames.push(name)
        } else if (status === 'confirmed_missing') {
          confirmedMissing.push(name)
        } else {
          uncertainNames.push(name)
          // Never drop a previously known legacy package on transient flakiness.
          if (previousLegacyNames.has(name)) {
            legacyNames.push(name)
          }
        }
      }
    }

    await Promise.all(Array.from({ length: 6 }, () => worker()))
    legacyNames.sort(naturalCollator.compare)
    await writeJsonArray(npmLegacyNamesJsonPath, legacyNames)

    const nextLegacySet = new Set(legacyNames)
    const added = legacyNames.filter(name => !previousLegacyNames.has(name))
    const removed = Array.from(previousLegacyNames).filter(name => !nextLegacySet.has(name))

    console.log(`Wrote ${legacyNames.length} legacy names to ${npmLegacyNamesJsonPath}`)
    console.log(
      `Summary: checked=${rawLegacyNames.length}, added=${added.length}, removed=${removed.length}, confirmed_missing=${confirmedMissing.length}, uncertain=${uncertainNames.length}`,
    )
    if (added.length > 0) {
      console.log('Added:', added)
    }
    if (removed.length > 0) {
      console.log('Removed:', removed)
    }
    if (uncertainNames.length > 0) {
      console.warn('Uncertain (transient errors):', uncertainNames)
    }
  } finally {
    rl?.close()
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  if (process.argv.includes('--check')) {
    const legacyNames = await readJsonArray(npmLegacyNamesJsonPath)
    if (legacyNames.length === 0) {
      throw new Error(`Expected non-empty JSON array in ${npmLegacyNamesJsonPath}`)
    }
    console.log(`legacy-names.generated.json: ${legacyNames.length} entries verified.`)
  } else {
    await updateNpmData()
  }
}
