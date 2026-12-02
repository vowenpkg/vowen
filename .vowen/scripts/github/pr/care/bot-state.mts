import crypto from 'node:crypto'
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const STATE_DIR = path.join(
  process.env['XDG_CACHE_HOME'] || path.join(os.homedir(), '.cache'),
  'vowen',
  'pr-care',
)

function statePath(key: string): string {
  const digest = crypto.createHash('sha256').update(key).digest('hex')
  return path.join(STATE_DIR, `${encodeURIComponent(key)}-${digest}.json`)
}

export async function readBotState(key: string): Promise<Buffer | undefined> {
  try {
    return await readFile(statePath(key))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export async function writeBotState(key: string, value: string): Promise<void> {
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 })
  const target = statePath(key)
  const temporary = `${target}.${crypto.randomUUID()}.tmp`
  await writeFile(temporary, value, { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, target)
}

export async function removeBotState(key: string): Promise<void> {
  await rm(statePath(key), { force: true })
}

export async function clearBotState(prefix: string): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(STATE_DIR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw error
  }
  const encodedPrefix = encodeURIComponent(prefix)
  await Promise.all(
    entries
      .filter(
        entry =>
          entry.startsWith(`${encodedPrefix}`) && entry.endsWith('.json'),
      )
      .map(entry => rm(path.join(STATE_DIR, entry), { force: true })),
  )
}

export async function acquireBotRequestLock(
  identity: string,
): Promise<() => Promise<void>> {
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 })
  const digest = crypto.createHash('sha256').update(identity).digest('hex')
  const lockPath = path.join(STATE_DIR, `${digest}.lock`)
  try {
    const lock = await open(lockPath, 'wx', 0o600)
    return async () => {
      await lock.close()
      await rm(lockPath, { force: true })
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
  }
  try {
    const details = await stat(lockPath)
    if (Date.now() - details.mtimeMs > 10 * 60 * 1000) {
      await rm(lockPath, { force: true })
      const lock = await open(lockPath, 'wx', 0o600)
      return async () => {
        await lock.close()
        await rm(lockPath, { force: true })
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  throw new Error('Bot request is already in progress.')
}
