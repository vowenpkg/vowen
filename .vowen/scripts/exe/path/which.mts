import path from 'node:path'
import whichModule from 'which'

export interface WhichOptions {
  all?: boolean | undefined
  nothrow?: boolean | undefined
  path?: string | undefined
  pathExt?: string | undefined
}

export interface WhichLocalBinOptions extends WhichOptions {
  cwd?: string | undefined
}

function isPath(value: string): boolean {
  return (
    value === '.' ||
    value === '..' ||
    path.isAbsolute(value) ||
    /^[a-z]:[\\/]/iu.test(value) ||
    value.startsWith('\\\\') ||
    (/[\\/]/u.test(value) && !/^@[^/]+\/[^/]+$/u.test(value))
  )
}

export function whichSync(
  binName: string,
  options?: WhichOptions | undefined,
): string | string[] | null {
  if (isPath(binName)) {
    return binName
  }
  try {
    return whichModule.sync(binName, {
      nothrow: true,
      ...options,
    }) as string | string[] | null
  } catch {
    return null
  }
}

export async function which(
  binName: string,
  options?: WhichOptions | undefined,
): Promise<string | string[] | null> {
  if (isPath(binName)) {
    return binName
  }
  try {
    return (await whichModule(binName, {
      nothrow: true,
      ...options,
    })) as string | string[] | null
  } catch {
    return null
  }
}

export function whichLocalBin(
  binName: string,
  options?: WhichLocalBinOptions | undefined,
): string | undefined {
  const localBin =
    options?.path ??
    path.join(options?.cwd ?? process.cwd(), 'node_modules', '.bin')
  const local = whichSync(binName, { path: localBin })
  if (typeof local === 'string') {
    return local
  }
  const found = whichSync(binName)
  return typeof found === 'string' ? found : undefined
}
